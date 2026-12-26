// Round 7 routes. docs/protocol.md "Round 7" is the contract.
//   POST /api/local/show { project, title, pictures: [{ path, title? }] }   put a set up and tell the phone
//   GET  /api/local/show/<setId>                                            the set, and what the phone did
//   POST /api/local/review/say { id, state, text?, picture? }               the AI's answer under a picture
//   POST /api/reviews/<setId>/phone { how }   (token)                       the phone says what it did
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute } from "node:path";
import { json, readJsonObject, text, type RouteCtx } from "../net/http.js";
import { localAllowed } from "../net/routes-local.js";
import { strings } from "../strings.js";
import type { Deliverer } from "./deliver.js";
import { AI_STATES, SAY_MAX, say } from "./say.js";
import { PHONE_HOW, type PhoneHow, type ReviewSets } from "./sets.js";
import { BadPicture, MAX_PICTURES, showSet, type PictureIn } from "./show.js";
import type { FeedbackWatcher } from "./watcher.js";

export interface ReviewDeps {
  sets: ReviewSets;
  deliverer: Deliverer;
  watcher: FeedbackWatcher;
}

function picturesIn(v: unknown): PictureIn[] | undefined {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_PICTURES) return undefined;
  const out: PictureIn[] = [];
  for (const x of v as unknown[]) {
    const p = x as { path?: unknown; title?: unknown } | null;
    if (typeof p?.path !== "string" || !isAbsolute(p.path) || (p.title !== undefined && typeof p.title !== "string")) return undefined;
    out.push({ path: p.path, ...(p.title ? { title: p.title } : {}) });
  }
  return out;
}

export function reviewRoutes(deps: ReviewDeps) {
  const stream = deps.watcher.streamPath;
  async function sayIt(b: Record<string, unknown> | undefined, res: ServerResponse, ctx: RouteCtx): Promise<void> {
    const words = typeof b?.text === "string" ? b.text.trim() : "";
    const state = AI_STATES.find((x) => x === b?.state);
    const pictures = b?.picture === undefined ? [] : picturesIn([b.picture]);
    if (typeof b?.id !== "string" || !state || !pictures || words.length > SAY_MAX) return text(res, 400, strings.badRequest);
    try {
      const said = await say(ctx.store, deps.sets, b.id, words, state, pictures[0]);
      if (!said) return text(res, 404, strings.notFound);
      ctx.log(`review ${b.id}: AI ${state}${said.added ? `, picture ${said.added.review!.n} added` : ""}`);
      const phone = said.added ? await deps.deliverer.show(said.set) : undefined;
      return json(res, 200, { set: said.set, said: said.pages.map((p) => `${said.set.id}.${p.review!.n}`), ...(phone ? { added: `${said.set.id}.${said.added!.review!.n}`, phone } : {}) });
    } catch (e) {
      if (e instanceof BadPicture) return text(res, 400, e.message);
      throw e;
    }
  }

  return async function routes(req: IncomingMessage, res: ServerResponse, url: URL, ctx: RouteCtx): Promise<boolean> {
    const path = url.pathname;
    const phone = /^\/api\/reviews\/([a-z0-9_]+)\/phone$/.exec(path);
    if (phone && req.method === "POST") {
      if (!ctx.authed(req, url)) return text(res, 401, strings.forbidden), true;
      const how = (await readJsonObject(req))?.how as PhoneHow;
      if (!PHONE_HOW.includes(how)) return text(res, 400, strings.badRequest), true;
      if (!deps.sets.get(phone[1]!)) return text(res, 404, strings.notFound), true;
      if (deps.deliverer.answered(phone[1]!, how)) {
        const now = Date.now();
        deps.watcher.tell({ v: 1, event: "phone", setId: phone[1], how, t: now, at: new Date(now).toISOString() });
        ctx.log(`review ${phone[1]}: phone ${how}`);
      }
      return json(res, 200, { ok: true }), true;
    }
    if (path === "/api/local/review/say" && req.method === "POST") {
      if (!localAllowed(req)) return text(res, 403, strings.forbidden), true;
      await sayIt(await readJsonObject(req), res, ctx);
      return true;
    }
    if (path !== "/api/local/show" && !path.startsWith("/api/local/show/")) return false;
    if (!localAllowed(req)) return text(res, 403, strings.forbidden), true;

    if (path === "/api/local/show" && req.method === "POST") {
      const b = await readJsonObject(req);
      const project = typeof b?.project === "string" ? b.project.trim() : "";
      const title = typeof b?.title === "string" ? b.title.trim() : "";
      const pictures = picturesIn(b?.pictures);
      if (!project || !title || !pictures) return text(res, 400, strings.badRequest), true;
      try {
        const { set } = await showSet(ctx.store, deps.sets, project, title, pictures);
        ctx.log(`review ${set.id}: ${set.pictures.length} pictures in ${set.sessionId}`);
        const phoneDid = await deps.deliverer.show(set);
        ctx.log(`review ${set.id}: phone ${phoneDid.how}${phoneDid.via ? ` (${phoneDid.via})` : ""}`);
        return json(res, 200, { set, phone: phoneDid, stream }), true;
      } catch (e) {
        if (e instanceof BadPicture) return text(res, 400, e.message), true;
        throw e;
      }
    }
    const one = /^\/api\/local\/show\/([a-z0-9_]+)$/.exec(path);
    const set = one && deps.sets.get(one[1]!);
    if (set && req.method === "GET") return json(res, 200, { set, stream }), true;
    return text(res, 404, strings.notFound), true;
  };
}
