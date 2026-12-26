// Round 2 (P): routes for pages a client drew before it was paired.
//   PUT /api/sessions/<id>/pages/<pageId>/ref   (image bytes) gives an existing page its picture: the client
//   imported the page with `session.import` and uploads the picture it was drawn over afterwards.
//   ?kind=capture: the overlay's picture of what is under it, stored as refs/cap_*.png, so the overlay knows
//   it may take a fresh one on the next Send. A picture he added himself (refs/ref_*.png) is never replaced by Send.
// Answers { page } and broadcasts `ref.pushed` with the page, so every client's reducer replaces it by id.
import { mkdirSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { Page } from "../../../shared/src/protocol.js";
import { newId } from "../ids.js";
import { normalizeImage } from "../live/actions.js";
import type { Session } from "../session/session.js";
import { strings } from "../strings.js";
import { json, readBody, text, type RouteCtx } from "./http.js";

/** Store the picture under refs/ and record the page with it as `ref.pushed`. The page keeps its aspect. */
export async function setPageReference(s: Session, pageId: string, bytes: Buffer, kind: "ref" | "cap" = "ref"): Promise<Page | undefined> {
  const page = s.state.pages.find((p) => p.id === pageId);
  if (!page) return undefined;
  const { png } = await normalizeImage(bytes);
  const refId = newId(kind);
  mkdirSync(join(s.dir, "refs"), { recursive: true });
  writeFileSync(join(s.dir, "refs", `${refId}.png`), png);
  const next: Page = { ...page, refImage: `refs/${refId}.png` };
  s.record({ v: 1, type: "ref.pushed", page: next });
  return next;
}

export async function importRoutes(req: IncomingMessage, res: ServerResponse, url: URL, ctx: RouteCtx): Promise<boolean> {
  const m = /^\/api\/sessions\/([a-z0-9_]+)\/pages\/([a-z0-9_]+)\/ref$/.exec(url.pathname);
  if (!m || req.method !== "PUT") return false;
  if (!ctx.authed(req, url)) {
    text(res, 401, strings.forbidden);
    return true;
  }
  const s = ctx.store.get(m[1]!);
  if (!s) {
    text(res, 404, strings.notFound);
    return true;
  }
  const page = await setPageReference(s, m[2]!, await readBody(req, 32 * 1024 * 1024), url.searchParams.get("kind") === "capture" ? "cap" : "ref");
  if (!page) text(res, 404, strings.notFound);
  else json(res, 200, { page });
  return true;
}
