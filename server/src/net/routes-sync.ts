// Round 5: trash, copies, placed pictures and sync (docs/protocol.md, "Round 5").
//   POST   /api/sessions/<id>/images            (image bytes) { image, width, height }
//   POST   /api/sessions/<id>/duplicate         SessionSummary of the copy
//   POST   /api/sessions/<id>/restore           out of the trash; SessionSummary
//   GET    /api/trash                           TrashItem[], newest first
//   GET    /api/trash/<id>/thumb.jpg            its picture
//   DELETE /api/trash/<id>                      gone for good
//   GET    /api/sync/sessions                   SyncList
//   GET    /api/sync/sessions/<id>              SyncSession
//   POST   /api/sync/sessions/<id>  SyncPush    SyncPushResult; 409 another computer, 410 deleted
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import type { SessionState, SyncList, SyncPush, SyncPushResult, SyncSession } from "../../../shared/src/protocol.js";
import { findOption } from "../../../shared/src/reduce.js";
import { pageLayers } from "../../../shared/src/layers.js";
import { IMPORT_SESSION_ID } from "../../../shared/src/protocol.js";
import { parseSyncPush } from "../../../shared/src/validate.js";
import { ensureThumb, thumbPath } from "../render/export.js";
import { openPicture } from "../render/open.js";
import { insideSession } from "../session/inside.js";
import type { Session } from "../session/session.js";
import { importedPage } from "../session/store.js";
import { strings } from "../strings.js";
import { json, readBody, sendFile, text, type RouteCtx } from "./http.js";

const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const MAX_PUSH_BYTES = 64 * 1024 * 1024;
export const PLACED_LONG_SIDE = 2048;

/**
 * Store a picture for a page, long side at most 2048. Named by what it is, so a repeated upload gives the
 * same path and writes nothing. A photo stays a JPEG: as a PNG it would be ten times the download.
 */
export async function storePicture(s: Session, bytes: Buffer): Promise<{ image: string; width: number; height: number }> {
  const img = await openPicture(bytes);
  const k = Math.min(1, PLACED_LONG_SIDE / Math.max(img.width, img.height));
  const width = Math.max(1, Math.round(img.width * k));
  const height = Math.max(1, Math.round(img.height * k));
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const image = `refs/im_${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}.${jpeg ? "jpg" : "png"}`;
  const file = join(s.dir, image);
  if (!existsSync(file)) {
    const c = createCanvas(width, height);
    c.getContext("2d").drawImage(img, 0, 0, width, height);
    mkdirSync(join(s.dir, "refs"), { recursive: true });
    writeFileSync(`${file}.tmp`, jpeg ? await c.encode("jpeg", 92) : await c.encode("png"));
    renameSync(`${file}.tmp`, file);
  }
  return { image, width, height };
}

/** The state a copy elsewhere needs: the rounds only as far as a picked option is in them, and every page's layers. */
export function syncState(s: Session): SessionState {
  const picked = new Set(s.state.pages.map((p) => p.underlay?.optionId).filter((x) => !!x));
  const rounds = s.state.rounds.map((r) => ({ ...r, options: r.options.filter((o) => picked.has(o.id)) })).filter((r) => r.options.length > 0);
  const out: SessionState = { ...s.state, rounds, intents: [], layers: s.state.pages.flatMap((p) => pageLayers(s.state, p.id)) };
  delete out.gpuEtaMs;
  return out;
}

/** The files that state points at and that are there. */
export function syncFiles(s: Session): SyncSession["files"] {
  const paths = new Set<string>();
  for (const p of s.state.pages) {
    if (p.refImage) paths.add(p.refImage);
    const u = p.underlay && (p.underlay.image ?? findOption(s.state, p.underlay.optionId)?.image);
    if (u) paths.add(u);
  }
  for (const i of s.state.images ?? []) paths.add(i.image);
  const out: SyncSession["files"] = [];
  for (const path of paths) {
    const file = insideSession(s.dir, path);
    if (file && existsSync(file)) out.push({ path, bytes: statSync(file).size });
  }
  return out;
}

type PushAnswer = { code: 200; body: SyncPushResult } | { code: 404 | 409 | 410; body: unknown };

/** Take in what a client did while apart. */
export function applyPush(id: string, push: SyncPush, ctx: Pick<RouteCtx, "store" | "hub" | "log">): PushAnswer {
  const { store, hub } = ctx;
  if (push.computerId !== hub.computer.id) return { code: 409, body: { computerId: hub.computer.id } };
  let s = store.get(id);
  if (!s) {
    const gone = store.deleted().find((x) => x.id === id);
    if (gone && !push.ops.some((o) => o.t > gone.t)) {
      // deleted after these were made: they go with it, so a restore has them
      store.trashedSession(id)?.applySync(push.ops, push.clientId, false);
      return { code: 410, body: gone };
    }
    s = store.restore(id);
    if (!s) {
      if (!push.create) return { code: 404, body: { error: strings.notFound } };
      s = store.importTarget(push.create);
    }
  }
  // sent again, or cut off half way: adds only what is not there. baseRev 0: the client never had an answer
  const first = push.baseRev === 0 && !hub.joined(id);
  if (push.create) s.importContent(push.create.pages.map(importedPage), push.create.strokes, first ? push.create.currentPageId : s.state.currentPageId, push.clientId, push.create.segments, !hub.joined(id));
  const n = s.applySync(push.ops, push.clientId, hub.joined(id));
  ctx.log(`sync ${push.clientId} -> ${id}: ${push.create ? "new, " : ""}${n} of ${push.ops.length} changes new, rev ${push.baseRev} -> ${s.state.rev}`);
  return { code: 200, body: { rev: s.state.rev, state: syncState(s) } };
}

export async function syncRoutes(req: IncomingMessage, res: ServerResponse, url: URL, ctx: RouteCtx): Promise<boolean> {
  const path = url.pathname;
  const { store, hub } = ctx;
  const m = /^\/api\/sessions\/([a-z0-9_]+)\/(images|duplicate|restore)$/.exec(path);
  const trash = /^\/api\/trash(?:\/([a-z0-9_]+)(\/thumb\.jpg)?)?$/.exec(path);
  const sync = /^\/api\/sync\/sessions(?:\/([a-z0-9_]+))?$/.exec(path);
  if (!(m && req.method === "POST") && !trash && !sync) return false;
  if (!ctx.authed(req, url)) return text(res, 401, strings.forbidden), true;

  if (m) {
    const id = m[1]!;
    if (m[2] === "restore") {
      const back = store.restore(id);
      if (!back) return text(res, 404, strings.notFound), true;
      ctx.log(`session ${id} out of the trash`);
      return json(res, 200, store.summary(back)), true;
    }
    const s = store.get(id);
    if (!s) return text(res, 404, strings.notFound), true;
    if (m[2] === "duplicate") return json(res, 200, store.summary(store.duplicate(id, strings.copyOf)!)), true;
    const bytes = await readBody(req, MAX_IMAGE_BYTES);
    const stored = await storePicture(s, bytes).catch(() => undefined);
    if (!stored) return text(res, 400, strings.badRequest), true;
    return json(res, 200, stored), true;
  }

  if (trash) {
    const id = trash[1];
    if (!id && req.method === "GET") return json(res, 200, store.trashed()), true;
    if (id && trash[2] && req.method === "GET") {
      const s = store.trashedSession(id);
      const file = s && (await ensureThumb(s, thumbPath(s, s.state.currentPageId)));
      if (!file) return text(res, 404, strings.notFound), true;
      return sendFile(res, file), true;
    }
    if (id && !trash[2] && req.method === "DELETE") {
      if (!store.forget(id)) return text(res, 404, strings.notFound), true;
      ctx.log(`session ${id} deleted for good`);
      return json(res, 200, { ok: true }), true;
    }
    return text(res, 405, strings.badRequest), true;
  }

  const id = sync![1];
  if (!id) {
    if (req.method !== "GET") return text(res, 405, strings.badRequest), true;
    return json(res, 200, { computerId: hub.computer.id, computerName: hub.computer.name, sessions: store.summaries(), deleted: store.deleted() } satisfies SyncList), true;
  }
  if (req.method === "GET") {
    const s = store.get(id);
    if (!s) return text(res, 404, strings.notFound), true;
    return json(res, 200, { state: syncState(s), files: syncFiles(s) } satisfies SyncSession), true;
  }
  if (req.method !== "POST") return text(res, 405, strings.badRequest), true;
  let raw: unknown;
  try {
    raw = JSON.parse((await readBody(req, MAX_PUSH_BYTES)).toString("utf8"));
  } catch {
    return text(res, 400, strings.badRequest), true;
  }
  const push = parseSyncPush(raw);
  if (!push.ok || (push.value.create && (push.value.create.id !== id || !IMPORT_SESSION_ID.test(id)))) {
    return json(res, 400, { error: push.ok ? "create.id is not the id in the path" : push.error }), true;
  }
  const a = applyPush(id, push.value, ctx);
  return json(res, a.code, a.body), true;
}
