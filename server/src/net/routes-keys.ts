// Round 8 (K): user-supplied API keys over HTTP.
//   GET    /api/keys              status per key (loopback: full status; paired phone on LAN: set-or-not only)
//   PUT    /api/keys/<name>       { key } -> tests against provider; saves if not refused; rebuilds providers
//   POST   /api/keys/<name>/test  {} or { key } -> tests saved or candidate key
//   DELETE /api/keys/<name>       removes key from <name>.env; rebuilds providers
// Never logs, returns or broadcasts a whole key.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { KeysStatusResponse } from "../../../shared/src/protocol.js";
import type { KeyChecker } from "../keys/check.js";
import {
  allKeysLocal,
  allKeysRemote,
  clearKeyCheck,
  isKeyName,
  keyStatusLocal,
  readKey,
  removeKey,
  validateKeyInput,
  writeKey,
  writeKeyCheck,
} from "../keys/store.js";
import { strings } from "../strings.js";
import { json, readJsonObject, text, type RouteCtx } from "./http.js";
import { isLocalNetwork, isLoopbackAddress, sameOrigin } from "./pairing.js";

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/**
 * True only when the request comes from this computer with an allowed loopback Host and matching
 * (or absent) Origin. Refuses DNS rebinding (non-loopback Host), cross-origin browser pages, and
 * non-loopback network clients.
 */
export function localKeyAccess(req: IncomingMessage): boolean {
  const from = req.socket.remoteAddress ?? "";
  if (!isLoopbackAddress(from)) return false;
  const host = req.headers.host ?? "";
  if (!LOOPBACK_HOST.test(host)) return false;
  const secFetch = req.headers["sec-fetch-site"];
  if (typeof secFetch === "string" && secFetch.toLowerCase() === "cross-site") return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  if (!/^https?:\/\//i.test(origin)) return false;
  return origin.replace(/^https?:\/\//i, "").toLowerCase() === host.toLowerCase();
}

export interface KeysRouteDeps {
  checkKey: KeyChecker;
  reloadProviders(): Promise<void>;
  picturesAvailable(): boolean;
  speechAvailable(): boolean;
  now?: () => number;
}

export function keysRoutes(deps: KeysRouteDeps) {
  const now = deps.now ?? Date.now;

  return async function routes(req: IncomingMessage, res: ServerResponse, url: URL, ctx: RouteCtx): Promise<boolean> {
    const path = url.pathname;
    if (path !== "/api/keys" && !path.startsWith("/api/keys/")) return false;

    res.setHeader("cache-control", "no-store");
    const from = req.socket.remoteAddress ?? "";
    const isLocal = isLoopbackAddress(from);

    if (path === "/api/keys") {
      if (req.method !== "GET") {
        if (!localKeyAccess(req)) return text(res, 403, strings.forbidden), true;
        if (!ctx.authed(req, url)) return text(res, 401, strings.forbidden), true;
        return text(res, 405, strings.badRequest), true;
      }
      if (isLocal) {
        if (!localKeyAccess(req)) return text(res, 403, strings.forbidden), true;
        if (!ctx.authed(req, url)) return text(res, 401, strings.forbidden), true;
        const body: KeysStatusResponse = {
          local: true,
          keys: allKeysLocal(ctx.cfg.configDir),
          picturesAvailable: deps.picturesAvailable(),
          speechAvailable: deps.speechAvailable(),
        };
        return json(res, 200, body), true;
      }
      // Paired phone on the local network: set-or-not only, never last4 or check details.
      if (!isLocalNetwork(from) || !sameOrigin(req.headers.host, req.headers.origin)) {
        return text(res, 403, strings.forbidden), true;
      }
      if (!ctx.authed(req, url)) return text(res, 401, strings.forbidden), true;
      const body: KeysStatusResponse = {
        local: false,
        keys: allKeysRemote(ctx.cfg.configDir),
        picturesAvailable: deps.picturesAvailable(),
        speechAvailable: deps.speechAvailable(),
      };
      return json(res, 200, body), true;
    }

    // All key mutations and tests are strictly loopback-only from this computer.
    if (!localKeyAccess(req)) return text(res, 403, strings.forbidden), true;
    if (!ctx.authed(req, url)) return text(res, 401, strings.forbidden), true;

    const testMatch = /^\/api\/keys\/([a-z]+)\/test$/.exec(path);
    if (testMatch) {
      const name = testMatch[1]!;
      if (!isKeyName(name)) return text(res, 404, strings.notFound), true;
      if (req.method !== "POST") return text(res, 405, strings.badRequest), true;
      const body = await readJsonObject(req, 4096);
      if (body === undefined) return json(res, 400, { error: "bad_request" }), true;
      if ("key" in body) {
        const v = validateKeyInput(body.key);
        if (!v.ok) return json(res, 400, { error: "bad_request" }), true;
        const result = await deps.checkKey(name, v.key);
        ctx.log(`keys: ${name} candidate tested (${result})`);
        return json(res, 200, { result, checkedAt: now() }), true;
      }
      const stored = readKey(ctx.cfg.configDir, name);
      if (!stored) return json(res, 404, { error: "not_set" }), true;
      const result = await deps.checkKey(name, stored);
      const checkedAt = now();
      writeKeyCheck(ctx.cfg.configDir, name, stored, result, checkedAt);
      ctx.log(`keys: ${name} tested (${result})`);
      return (
        json(res, 200, {
          result,
          checkedAt,
          key: keyStatusLocal(ctx.cfg.configDir, name),
          picturesAvailable: deps.picturesAvailable(),
          speechAvailable: deps.speechAvailable(),
        }),
        true
      );
    }

    const keyMatch = /^\/api\/keys\/([a-z]+)$/.exec(path);
    if (keyMatch) {
      const name = keyMatch[1]!;
      if (!isKeyName(name)) return text(res, 404, strings.notFound), true;

      if (req.method === "PUT") {
        const body = await readJsonObject(req, 4096);
        if (!body) return json(res, 400, { error: "bad_request" }), true;
        const v = validateKeyInput(body.key);
        if (!v.ok) return json(res, 400, { error: "bad_request" }), true;

        const result = await deps.checkKey(name, v.key);
        const checkedAt = now();
        if (result === "refused") {
          ctx.log(`keys: ${name} refused (not saved)`);
          return (
            json(res, 422, {
              saved: false,
              result,
              key: keyStatusLocal(ctx.cfg.configDir, name),
              picturesAvailable: deps.picturesAvailable(),
              speechAvailable: deps.speechAvailable(),
            }),
            true
          );
        }

        const storedCheck = result === "unreachable" ? "unchecked" : result;
        writeKey(ctx.cfg.configDir, name, v.key);
        writeKeyCheck(ctx.cfg.configDir, name, v.key, storedCheck, checkedAt);
        await deps.reloadProviders();
        ctx.log(`keys: ${name} saved (${storedCheck})`);
        return (
          json(res, 200, {
            saved: true,
            result,
            key: keyStatusLocal(ctx.cfg.configDir, name),
            picturesAvailable: deps.picturesAvailable(),
            speechAvailable: deps.speechAvailable(),
          }),
          true
        );
      }

      if (req.method === "DELETE") {
        removeKey(ctx.cfg.configDir, name);
        clearKeyCheck(ctx.cfg.configDir, name);
        await deps.reloadProviders();
        ctx.log(`keys: ${name} removed`);
        return (
          json(res, 200, {
            removed: true,
            key: keyStatusLocal(ctx.cfg.configDir, name),
            picturesAvailable: deps.picturesAvailable(),
            speechAvailable: deps.speechAvailable(),
          }),
          true
        );
      }

      return text(res, 405, strings.badRequest), true;
    }

    return text(res, 404, strings.notFound), true;
  };
}
