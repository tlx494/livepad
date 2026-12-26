// Small HTTP helpers shared by app.ts and the route files (net/routes-*.ts).
import { createReadStream, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, normalize, resolve, sep } from "node:path";
import type { Config } from "../config.js";
import type { SessionStore } from "../session/store.js";
import type { ServerSettingsStore } from "../settings.js";
import { strings } from "../strings.js";
import type { Hub } from "./hub.js";

/** What a route file gets: `if (await xRoutes(req, res, url, ctx)) return;` in app.ts route(). */
export interface RouteCtx {
  cfg: Config;
  store: SessionStore;
  settings: ServerSettingsStore;
  hub: Hub;
  /** token check (query `token` or `Authorization: Bearer`) */
  authed(req: IncomingMessage, url: URL): boolean;
  log(m: string): void;
}

export const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".ico": "image/x-icon",
  ".wav": "audio/wav",
};

/** The address asked for, or nothing when it is not one. A stranger can send any bytes here, before any key is looked at. */
export function requestUrl(req: IncomingMessage): URL | undefined {
  try {
    return new URL(req.url ?? "/", "http://x");
  } catch {
    return undefined;
  }
}

/**
 * On every answer: no other site may frame it, read it into its own page or learn its address (which can hold the
 * key), and the browser takes the type as sent.
 */
export function safeHeaders(res: ServerResponse): void {
  res.setHeader("content-security-policy", "frame-ancestors 'none'");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader("cross-origin-resource-policy", "same-origin");
}

/** The client's page runs its own scripts and nothing else; blob: is the microphone's worklet (web/src/ui/mic.ts). */
const PAGE_POLICY = "script-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

export function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    let n = 0;
    req.on("data", (c: Buffer) => {
      n += c.length;
      if (n > limit) {
        fail(new Error("body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => ok(Buffer.concat(chunks)));
    req.on("error", fail);
  });
}

/** JSON body as an object; undefined when it is not a JSON object. */
export async function readJsonObject(req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown> | undefined> {
  try {
    const v: unknown = JSON.parse((await readBody(req, limit)).toString("utf8") || "{}");
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export function json(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

export function text(res: ServerResponse, code: number, body: string): void {
  res.writeHead(code, { "content-type": "text/plain; charset=utf-8" });
  res.end(body);
}

export function sendFile(res: ServerResponse, path: string, cache = "no-cache"): void {
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return text(res, 404, strings.notFound);
  const type = TYPES[extname(path)] ?? "application/octet-stream";
  res.writeHead(200, { "content-type": type, "cache-control": cache, ...(type.startsWith("text/html") ? { "content-security-policy": PAGE_POLICY } : {}) });
  // gone or unreadable since: this answer ends, the server does not
  createReadStream(path).on("error", () => res.destroy()).pipe(res);
}

export function sendBytes(res: ServerResponse, type: string, body: Buffer, cache = "no-cache"): void {
  res.writeHead(200, { "content-type": type, "content-length": body.length, "cache-control": cache });
  res.end(body);
}

/** Resolve rel under base, refusing anything that escapes it. */
export function inside(base: string, rel: string): string | undefined {
  const p = resolve(base, normalize(rel));
  return p.startsWith(resolve(base) + sep) ? p : undefined;
}
