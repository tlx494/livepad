// Session gallery, history and export routes (protocol v1.1, HTTP table).
//   GET    /api/sessions                                   SessionSummary[], newest first
//   POST   /api/sessions { title?, project?, aspect? }     { id }
//   PATCH  /api/sessions/<id> { title?, project? }         SessionSummary (joined clients get a session.update op)
//   DELETE /api/sessions/<id>?baseRev=&computerId=         { ok: true, nextId? }; moves to data/.trash/<id>; joined clients
//                                                          get session.closed. 412: changed after baseRev; 409: another computer
//   GET    /api/sessions/<id>/rounds?pageId=&limit=&before=  { rounds: Round[] } newest first, ready options only
//   GET    /api/sessions/<id>/pages/<pageId>/thumb.jpg     the page as drawn, 320 px long side
//   GET    /api/sessions/<id>/pages/<pageId>/export.png?layers=all|ink|image&long=<px>
//   GET    /api/usage/speech  hours and AUD of Deepgram speech, credit left, days it lasts
//   GET    /api/settings, PUT /api/settings (partial ServerSettings, clamped)
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Round } from "../../../shared/src/protocol.js";
import { ensureThumb, exportLayers, exportLong, renderPageImage, thumbPath } from "../render/export.js";
import type { Session } from "../session/session.js";
import { speechUsage } from "../speech/usage.js";
import { strings } from "../strings.js";
import { json, readJsonObject, sendBytes, sendFile, text, type RouteCtx } from "./http.js";

export const ROUNDS_DEFAULT_LIMIT = 50;
export const ROUNDS_MAX_LIMIT = 200;

/** Every round of a page with only its ready options, newest first (rounds with none left out). */
export function pageRounds(s: Session, pageId: string, limit = ROUNDS_DEFAULT_LIMIT, before?: number): Round[] {
  const out: Round[] = [];
  for (const r of s.state.rounds) {
    if (r.pageId !== pageId) continue;
    if (before !== undefined && !(r.t < before)) continue;
    const options = r.options.filter((o) => o.status === "ready");
    if (options.length) out.push({ ...r, options });
  }
  out.sort((a, b) => b.t - a.t);
  return out.slice(0, Math.max(1, Math.min(ROUNDS_MAX_LIMIT, limit)));
}

function num(raw: string | null): number | undefined {
  if (raw === null || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

export async function sessionRoutes(req: IncomingMessage, res: ServerResponse, url: URL, ctx: RouteCtx): Promise<boolean> {
  const path = url.pathname;
  const { store } = ctx;

  if (path === "/api/settings") {
    if (!ctx.authed(req, url)) return text(res, 401, strings.forbidden), true;
    if (req.method === "GET") return json(res, 200, ctx.settings.get()), true;
    if (req.method === "PUT") {
      const body = await readJsonObject(req);
      if (!body) return text(res, 400, strings.badRequest), true;
      return json(res, 200, ctx.settings.set(body)), true;
    }
    return text(res, 405, strings.badRequest), true;
  }

  if (path === "/api/usage/speech" && req.method === "GET") {
    if (!ctx.authed(req, url)) return text(res, 401, strings.forbidden), true;
    return json(res, 200, speechUsage(ctx.cfg).summary()), true;
  }

  if (path === "/api/sessions") {
    if (!ctx.authed(req, url)) return text(res, 401, strings.forbidden), true;
    if (req.method === "GET") return json(res, 200, store.summaries()), true;
    if (req.method === "POST") {
      const b = (await readJsonObject(req)) ?? {};
      const opts: { title?: string; project?: string; aspect?: number } = {};
      if (typeof b.title === "string") opts.title = b.title;
      if (typeof b.project === "string" && b.project) opts.project = b.project;
      if (typeof b.aspect === "number" && b.aspect > 0) opts.aspect = b.aspect;
      const s = store.create(opts);
      return json(res, 200, { id: s.id }), true;
    }
    return false;
  }

  const one = /^\/api\/sessions\/([a-z0-9_]+)$/.exec(path);
  if (one && (req.method === "PATCH" || req.method === "DELETE")) {
    if (!ctx.authed(req, url)) return text(res, 401, strings.forbidden), true;
    const id = one[1]!;
    const s = store.get(id);
    if (!s) return text(res, 404, strings.notFound), true;
    if (req.method === "DELETE") {
      // round 5: a phone passing on a delete made while apart must not take newer work with it
      const home = url.searchParams.get("computerId");
      if (home !== null && home !== ctx.hub.computer.id) return json(res, 409, { computerId: ctx.hub.computer.id }), true;
      const baseRev = num(url.searchParams.get("baseRev"));
      if (baseRev !== undefined && s.contentRev > baseRev) return json(res, 412, { rev: s.state.rev }), true;
      let nextId: string | undefined;
      if (ctx.hub.joined(id)) {
        nextId = (store.list().find((x) => x.id !== id) ?? store.create({})).id;
        ctx.hub.closeSession(id, nextId);
      }
      store.trash(id);
      ctx.log(`session ${id} moved to trash`);
      return json(res, 200, nextId ? { ok: true, nextId } : { ok: true }), true;
    }
    const b = await readJsonObject(req);
    if (!b) return text(res, 400, strings.badRequest), true;
    const msg: { v: 1; type: "session.update"; title?: string; project?: string; autoTitle?: boolean } = { v: 1, type: "session.update" };
    if (typeof b.title === "string") msg.title = b.title;
    if (typeof b.project === "string") msg.project = b.project;
    if (typeof b.autoTitle === "boolean") msg.autoTitle = b.autoTitle;
    s.handle(msg, "http");
    return json(res, 200, store.summary(s)), true;
  }

  const rounds = /^\/api\/sessions\/([a-z0-9_]+)\/rounds$/.exec(path);
  if (rounds && req.method === "GET") {
    if (!ctx.authed(req, url)) return text(res, 401, strings.forbidden), true;
    const s = store.get(rounds[1]!);
    if (!s) return text(res, 404, strings.notFound), true;
    const pageId = url.searchParams.get("pageId") || s.state.currentPageId;
    const list = pageRounds(s, pageId, num(url.searchParams.get("limit")) ?? ROUNDS_DEFAULT_LIMIT, num(url.searchParams.get("before")));
    return json(res, 200, { rounds: list }), true;
  }

  const pageImg = /^\/api\/sessions\/([a-z0-9_]+)\/pages\/([a-z0-9_]+)\/(thumb\.jpg|export\.png)$/.exec(path);
  if (pageImg && (req.method === "GET" || req.method === "HEAD")) {
    if (!ctx.authed(req, url)) return text(res, 401, strings.forbidden), true;
    const s = store.get(pageImg[1]!);
    const page = s?.state.pages.find((p) => p.id === pageImg[2]);
    if (!s || !page) return text(res, 404, strings.notFound), true;
    if (pageImg[3] === "thumb.jpg") {
      const file = await ensureThumb(s, thumbPath(s, page.id));
      if (!file) return text(res, 404, strings.notFound), true;
      return sendFile(res, file), true;
    }
    const layers = exportLayers(url.searchParams.get("layers"));
    if (!layers) return text(res, 400, strings.badRequest), true;
    const png = await renderPageImage(s, page, layers, exportLong(url.searchParams.get("long")));
    res.setHeader("content-disposition", `inline; filename="${s.id}-${page.id}-${layers}.png"`);
    return sendBytes(res, "image/png", png), true;
  }

  return false;
}
