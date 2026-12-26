// The local API (round 3): frames, a change stream and drawing for the Claude Code terminal pane.
// docs/protocol.md "Round 3: local API" is the contract.
//   GET  /api/local/live?project=<name>                                    SSE: focus, frame, status
//   GET  /api/local/sessions/<id>/pages/<pageId>/frame?w=&h=&format=png|rgba&live=0|1
//   GET  /api/local/sessions/<id>/pages/<pageId>/strokes                  { strokes }: the page's stored strokes
//   GET  /api/local/img/<sessionId>/<refs|gens|snapshots>/<file>?long=<px>  a picture, scaled, PNG
//   POST /api/local/sessions/<id>/ops { clientId, msgs }                    { applied, skipped, rev }
// Guard on every route: loopback address, a local Host, the header X-LivePad-Local: 1 and no Origin
// (a web page cannot send that header cross-origin without a preflight, which is refused too).
// No token: any local process on this computer can read the token file anyway.
import { shownInk } from "../../../shared/src/layers.js";
import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import type { ClientMessage, Stroke } from "../../../shared/src/protocol.js";
import { parseClientMessage } from "../../../shared/src/validate.js";
import { defaultFrameCache, fitPage, frameSide, renderFrame, type FrameCache } from "../render/frame.js";
import type { Session } from "../session/session.js";
import { strings } from "../strings.js";
import { inside, json, readBody, sendBytes, text, type RouteCtx } from "./http.js";
import type { SessionStore } from "../session/store.js";
import { LiveFeed } from "./live-feed.js";
import { LiveInk } from "./live-ink.js";

export const LOCAL_HEADER = "x-livepad-local";
export const SSE_KEEPALIVE_MS = 25000;
export const OPS_MAX_MSGS = 1000;
export const OPS_MAX_BYTES = 8 * 1024 * 1024;
export const IMG_DEFAULT_LONG = 512;
const CLIENT_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
/** Messages that only make sense on a socket. */
const SOCKET_ONLY = new Set<ClientMessage["type"]>(["hello", "session.import", "ping"]);

export interface LocalDeps {
  feed: LiveFeed;
  ink: LiveInk;
  /** Apply one validated message exactly as a joined `web` socket client with this clientId would (Hub.applyAs). */
  apply(s: Session, clientId: string, msg: ClientMessage): void;
  frames?: FrameCache;
}

function loopback(req: IncomingMessage): boolean {
  const a = req.socket.remoteAddress ?? "";
  return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
}

/** True when the request may use the local API. */
export function localAllowed(req: IncomingMessage): boolean {
  const host = req.headers.host ?? "";
  return loopback(req) && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host) && req.headers[LOCAL_HEADER] === "1" && req.headers.origin === undefined;
}

/** Small LRU of finished bodies, so a pane asking again for an unchanged frame costs nothing. */
class BodyCache {
  private m = new Map<string, Buffer>();
  constructor(private max: number) {}
  get(k: string): Buffer | undefined {
    const v = this.m.get(k);
    if (v) {
      this.m.delete(k);
      this.m.set(k, v);
    }
    return v;
  }
  put(k: string, v: Buffer): void {
    this.m.set(k, v);
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value!);
  }
}

export function localRoutes(deps: LocalDeps) {
  const frames = deps.frames ?? defaultFrameCache;
  const bodies = new BodyCache(16);
  const imgs = new BodyCache(32);

  return async function routes(req: IncomingMessage, res: ServerResponse, url: URL, ctx: RouteCtx): Promise<boolean> {
    const path = url.pathname;
    if (!path.startsWith("/api/local/")) return false;
    if (!localAllowed(req)) return text(res, 403, strings.forbidden), true;

    if (path === "/api/local/live" && req.method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.write(": connected\n\n");
      const project = url.searchParams.get("project")?.trim() || undefined;
      const unsub = deps.feed.subscribe(project, (event: string, data: unknown) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      });
      const keep = setInterval(() => res.write(": ping\n\n"), SSE_KEEPALIVE_MS);
      keep.unref?.();
      const end = () => {
        clearInterval(keep);
        unsub();
      };
      req.on("close", end);
      res.on("close", end);
      return true;
    }

    const frame = /^\/api\/local\/sessions\/([a-z0-9_]+)\/pages\/([a-z0-9_]+)\/frame$/.exec(path);
    if (frame && (req.method === "GET" || req.method === "HEAD")) {
      const s = ctx.store.get(frame[1]!);
      const pageId = frame[2]!;
      if (!s || !s.state.pages.some((p) => p.id === pageId)) return text(res, 404, strings.notFound), true;
      const w = frameSide(url.searchParams.get("w"));
      const h = frameSide(url.searchParams.get("h"));
      const format = url.searchParams.get("format") ?? "png";
      const liveRaw = url.searchParams.get("live") ?? "1";
      if (!w || !h || (format !== "png" && format !== "rgba") || (liveRaw !== "0" && liveRaw !== "1")) return text(res, 400, strings.badRequest), true;
      const live = liveRaw === "1" ? deps.ink.visible(s.id, pageId) : [];
      const pageRev = s.pageRev(pageId);
      const key = `${s.id}|${pageId}|${s.state.rev}|${w}x${h}|${format}|${live.map((x) => `${x.id}:${x.points.length}`).join(",")}`;
      let body = bodies.get(key);
      if (!body) {
        body = (await renderFrame({ state: s.state, dir: s.dir, pageId, w, h, format, live, pageRev }, frames)).body;
        bodies.put(key, body);
      }
      const fit = fitPage(s.state.pages.find((p) => p.id === pageId)!.aspect, w, h);
      res.setHeader("x-livepad-rev", String(s.state.rev));
      // where the page sits in the frame (x,y,w,h in frame pixels): the pane maps its pointer with it
      res.setHeader("x-livepad-page", `${fit.x},${fit.y},${fit.w},${fit.h}`);
      sendBytes(res, format === "png" ? "image/png" : "application/octet-stream", body);
      return true;
    }

    const strokes = /^\/api\/local\/sessions\/([a-z0-9_]+)\/pages\/([a-z0-9_]+)\/strokes$/.exec(path);
    if (strokes && req.method === "GET") {
      const s = ctx.store.get(strokes[1]!);
      const pageId = strokes[2]!;
      if (!s || !s.state.pages.some((p) => p.id === pageId)) return text(res, 404, strings.notFound), true;
      res.setHeader("x-livepad-rev", String(s.state.rev));
      return json(res, 200, { strokes: visible(s, pageId) }), true;
    }

    const img = /^\/api\/local\/img\/([a-z0-9_]+)\/(.+)$/.exec(path);
    if (img && (req.method === "GET" || req.method === "HEAD")) {
      const s = ctx.store.get(img[1]!);
      let rel: string;
      try {
        rel = img[2]!.split("/").map(decodeURIComponent).join("/");
      } catch {
        return text(res, 400, strings.badRequest), true;
      }
      const file = s && /^(refs|gens|snapshots)\//.test(rel) ? inside(s.dir, rel) : undefined;
      if (!file || !existsSync(file)) return text(res, 404, strings.notFound), true;
      const long = frameSide(url.searchParams.get("long")) ?? IMG_DEFAULT_LONG;
      const key = `${file}|${long}`;
      let body = imgs.get(key);
      if (!body) {
        const pic = await loadImage(file);
        const k = Math.min(1, long / Math.max(pic.width, pic.height));
        const c = createCanvas(Math.max(1, Math.round(pic.width * k)), Math.max(1, Math.round(pic.height * k)));
        c.getContext("2d").drawImage(pic, 0, 0, c.width, c.height);
        body = await c.encode("png");
        imgs.put(key, body);
      }
      sendBytes(res, "image/png", body, "private, max-age=31536000, immutable");
      return true;
    }

    const ops = /^\/api\/local\/sessions\/([a-z0-9_]+)\/ops$/.exec(path);
    if (ops && req.method === "POST") {
      const s = ctx.store.get(ops[1]!);
      if (!s) return text(res, 404, strings.notFound), true;
      let body: unknown;
      try {
        body = JSON.parse((await readBody(req, OPS_MAX_BYTES)).toString("utf8"));
      } catch {
        return text(res, 400, strings.badRequest), true;
      }
      const b = body as { clientId?: unknown; msgs?: unknown };
      if (typeof b !== "object" || b === null || typeof b.clientId !== "string" || !CLIENT_ID.test(b.clientId) || !Array.isArray(b.msgs) || b.msgs.length > OPS_MAX_MSGS) {
        return text(res, 400, strings.badRequest), true;
      }
      let applied = 0;
      let skipped = 0;
      for (const raw of b.msgs) {
        const r = parseClientMessage(raw);
        if (!r.ok || SOCKET_ONLY.has(r.value.type)) {
          skipped++;
          continue;
        }
        try {
          deps.apply(s, b.clientId, r.value);
          applied++;
        } catch (e) {
          skipped++;
          ctx.log(`local op error: ${(e as Error).message}`);
        }
      }
      if (skipped) ctx.log(`local ops ${s.id}: ${applied} applied, ${skipped} skipped`);
      return json(res, 200, { applied, skipped, rev: s.state.rev }), true;
    }

    return text(res, 404, strings.notFound), true;
  };
}

/** What the local API needs from the hub (net/hub.ts: hooks, applyAs, roleCounts). */
export interface LocalHub {
  hooks: {
    message?(s: Session, clientId: string, msg: ClientMessage): void;
    clients?(s: Session): void;
  };
  applyAs(s: Session, clientId: string, msg: ClientMessage): void;
  roleCounts(sessionId: string): { phone: number; web: number };
}

/** The page's ink that shows (round 5: not what is switched off in Layers), in drawing order. */
function visible(s: Session, pageId: string): Stroke[] {
  const { old, fresh } = shownInk(s.state, pageId);
  const ids = new Set([...old, ...fresh].map((x) => x.id));
  return s.state.strokes.filter((x) => ids.has(x.id));
}

/**
 * Everything app.ts needs for the local API: the live ink store and the change feed wired to the hub's
 * hooks, and the route function. `close()` stops the feed's timers.
 */
export function localApi(hub: LocalHub, store: SessionStore, speechAvailable: () => boolean) {
  const ink = new LiveInk();
  const feed = new LiveFeed({ store, ink, clients: (id) => hub.roleCounts(id), speechAvailable });
  const joined = new Map<string, number>();
  hub.hooks = {
    message(s, clientId, msg) {
      feed.activity(s.id);
      if (msg.type === "stroke.progress") ink.progress(s.id, msg, clientId);
      else if (msg.type === "stroke.add") ink.finish(s.id, msg.stroke.id);
    },
    clients(s) {
      const n = hub.roleCounts(s.id);
      const total = n.phone + n.web;
      // a client opening the session counts as activity; one leaving does not
      if (total > (joined.get(s.id) ?? 0)) feed.activity(s.id);
      joined.set(s.id, total);
      feed.clientsChanged(s.id);
    },
  };
  const routes = localRoutes({ feed, ink, apply: (s, clientId, msg) => hub.applyAs(s, clientId, msg) });
  return {
    routes,
    ink,
    feed,
    close() {
      hub.hooks = {};
      feed.close();
      ink.close();
    },
  };
}
