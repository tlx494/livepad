// Round 5 (C): pairing over HTTP.
//   GET  /pair      on the computer: the page with the QR code and the six digits.
//                   in a browser elsewhere on the local network: six digits to type, which pair that browser.
//   GET  /api/pair  what the panel in the app shows (needs the key)
//   POST /api/pair  { code, deviceName } -> { token, computerId, computerName }
//   POST /api/unpair  -> { token }: a new key, on this computer only; every other device has to pair again (round 8)
// Never logged: a code, a key.
import type { IncomingMessage, ServerResponse } from "node:http";
import { strings } from "../strings.js";
import { json, readJsonObject, text, type RouteCtx } from "./http.js";
import { isLocalNetwork, isLoopbackAddress, lanIp, localName, pairQr, sameOrigin, type PairKey } from "./pairing.js";
import { enterPage, pairPage } from "./pair-pages.js";
import { isCode, type PairCodes } from "./pair-code.js";
import { localKeyAccess } from "./routes-keys.js";

export interface PairDeps {
  key: PairKey;
  codes: PairCodes;
  port(): number;
  /** the key is a new one: end what other devices have open */
  unpaired(): void;
  /** the page or the panel with the code is being shown */
  opened?(): void;
}

export async function pairRoutes(req: IncomingMessage, res: ServerResponse, url: URL, ctx: RouteCtx, d: PairDeps): Promise<boolean> {
  if (url.pathname === "/api/unpair") return unpair(req, res, url, ctx, d);
  if (url.pathname !== "/pair" && url.pathname !== "/api/pair") return false;
  const from = req.socket.remoteAddress ?? "";
  res.setHeader("cache-control", "no-store");
  // sameOrigin also refuses a web page that points its own name at this computer (DNS rebinding)
  if (!isLocalNetwork(from) || !sameOrigin(req.headers.host, req.headers.origin)) {
    text(res, 403, strings.pairLocalOnly);
    return true;
  }

  const address = `${lanIp()}:${d.port()}`;
  const qr = () => pairQr(address, `${localName()}:${d.port()}`, d.codes.current().secret, ctx.hub.computer);

  if (url.pathname === "/pair") {
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (isLoopbackAddress(from)) d.opened?.();
    res.end(isLoopbackAddress(from) ? pairPage({ qr: await qr(), code: d.codes.current().code, address, token: d.key.value }) : enterPage(ctx.hub.computer.name));
    return true;
  }

  if (req.method === "GET") {
    if (!ctx.authed(req, url)) {
      text(res, 401, strings.forbidden);
      return true;
    }
    d.opened?.();
    const { code, waitMs } = d.codes.current();
    const phones = ctx.hub.joinedSessions().reduce((n, s) => n + ctx.hub.roleCounts(s.id).phone, 0);
    json(res, 200, { qr: await qr(), code, waitS: Math.ceil(waitMs / 1000), address, phones });
    return true;
  }

  if (req.method === "POST") {
    const body = await readJsonObject(req, 4096);
    const code = typeof body?.code === "string" ? body.code : "";
    // no code at all = not a guess, so it costs none of the tries
    if (!isCode(code)) {
      json(res, 400, { error: "bad_request" });
      return true;
    }
    const r = d.codes.try(code);
    if (r.ok) {
      const name = typeof body?.deviceName === "string" ? body.deviceName.replace(/[^\p{L}\p{N} ._'()-]/gu, "").slice(0, 60) : "";
      ctx.log(`paired with a code: ${name || "a device"}`);
      json(res, 200, { token: d.key.value, computerId: ctx.hub.computer.id, computerName: ctx.hub.computer.name });
    } else if (r.error === "wait") {
      const waitS = Math.ceil(r.waitMs / 1000);
      ctx.log(`pairing: too many wrong codes, none taken for ${waitS} s`);
      res.setHeader("retry-after", String(waitS));
      json(res, 429, { error: "wait", waitS });
    } else json(res, 403, { error: r.error });
    return true;
  }

  text(res, 405, strings.badRequest);
  return true;
}

/** Unpair all devices: the same callers as for the provider keys, so the computer itself and no other. */
async function unpair(req: IncomingMessage, res: ServerResponse, url: URL, ctx: RouteCtx, d: PairDeps): Promise<true> {
  res.setHeader("cache-control", "no-store");
  if (!localKeyAccess(req)) return text(res, 403, strings.forbidden), true;
  if (!ctx.authed(req, url)) return text(res, 401, strings.forbidden), true;
  if (req.method !== "POST") return text(res, 405, strings.badRequest), true;
  const token = d.key.renew();
  // a lost phone could have asked for the code a moment ago
  d.codes.drop();
  d.unpaired();
  ctx.log("all devices unpaired");
  return json(res, 200, { token }), true;
}
