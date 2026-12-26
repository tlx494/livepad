import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { KeyCheckResult, KeyName, KeysStatusResponse, ServerMessage } from "../../../shared/src/protocol.js";
import { encodeAudioFrame } from "../../../shared/src/audio.js";
import { createApp, type App } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import { keysRoutes, localKeyAccess } from "../../src/net/routes-keys.js";
import type { RouteCtx } from "../../src/net/http.js";
import { line } from "../helpers.js";
import { tempDir } from "../tmp.js";

function fakeReq(opts: { remoteAddress: string; host?: string; origin?: string; secFetchSite?: string; method?: string; url?: string; token?: string }): IncomingMessage {
  const headers: Record<string, string> = {};
  if (opts.host !== undefined) headers.host = opts.host;
  if (opts.origin !== undefined) headers.origin = opts.origin;
  if (opts.secFetchSite !== undefined) headers["sec-fetch-site"] = opts.secFetchSite;
  if (opts.token !== undefined) headers.authorization = `Bearer ${opts.token}`;
  const ee = new EventEmitter();
  return Object.assign(ee, {
    method: opts.method ?? "GET",
    url: opts.url ?? "/api/keys",
    headers,
    socket: { remoteAddress: opts.remoteAddress },
  }) as unknown as IncomingMessage;
}

function fakeRes() {
  let status = 0;
  const headers: Record<string, string> = {};
  let body = "";
  const res = {
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = String(v);
    },
    writeHead(code: number, h?: Record<string, string>) {
      status = code;
      if (h) for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = String(v);
    },
    end(chunk?: string | Buffer) {
      if (chunk) body += String(chunk);
    },
  } as unknown as ServerResponse;
  return { res, status: () => status, headers: () => headers, body: () => body };
}

describe("keys access guards", () => {
  it("allows only loopback with local Host and matching or absent Origin", () => {
    expect(localKeyAccess(fakeReq({ remoteAddress: "127.0.0.1", host: "127.0.0.1:7801" }))).toBe(true);
    expect(localKeyAccess(fakeReq({ remoteAddress: "::1", host: "localhost:7801", origin: "http://localhost:7801" }))).toBe(true);
    expect(localKeyAccess(fakeReq({ remoteAddress: "::ffff:127.0.0.1", host: "[::1]:7801", origin: "http://[::1]:7801" }))).toBe(true);
    // DNS rebinding & cross-origin pages refused
    expect(localKeyAccess(fakeReq({ remoteAddress: "127.0.0.1", host: "evil.example:7801" }))).toBe(false);
    expect(localKeyAccess(fakeReq({ remoteAddress: "127.0.0.1", host: "127.0.0.1:7801", origin: "https://evil.example" }))).toBe(false);
    expect(localKeyAccess(fakeReq({ remoteAddress: "127.0.0.1", host: "127.0.0.1:7801", origin: "http://127.0.0.1:9999" }))).toBe(false);
    expect(localKeyAccess(fakeReq({ remoteAddress: "127.0.0.1", host: "127.0.0.1:7801", origin: "null" }))).toBe(false);
    expect(localKeyAccess(fakeReq({ remoteAddress: "127.0.0.1", host: "127.0.0.1:7801", secFetchSite: "cross-site" }))).toBe(false);
    // Remote LAN phone refused for local-only operations
    expect(localKeyAccess(fakeReq({ remoteAddress: "192.168.1.42", host: "192.168.1.2:7801" }))).toBe(false);
  });

  it("paired phone on LAN can read set-or-not only, and cannot set, test or remove", async () => {
    const dir = tempDir("lp-keys-lan-");
    const cfgDir = join(dir, "config");
    mkdirSync(cfgDir, { recursive: true });
    writeFileSync(join(cfgDir, "runpod.env"), "RUNPOD_API_KEY=rpa_secret_lan_test_4321\n", { mode: 0o600 });
    const cfg = defaultConfig({ LIVEPAD_CONFIG_DIR: cfgDir, LIVEPAD_DATA_DIR: join(dir, "data") });
    const route = keysRoutes({
      checkKey: async () => "works",
      reloadProviders: async () => {},
      picturesAvailable: () => false,
      speechAvailable: () => false,
      now: () => 1000,
    });
    const ctx = {
      cfg,
      authed: (req: IncomingMessage) => req.headers.authorization === "Bearer tok",
      log: () => {},
    } as unknown as RouteCtx;

    // Phone GET: sees set-or-not only
    const g = fakeRes();
    const handled = await route(fakeReq({ remoteAddress: "192.168.1.50", host: "192.168.1.10:7801", token: "tok" }), g.res, new URL("http://x/api/keys"), ctx);
    expect(handled).toBe(true);
    expect(g.status()).toBe(200);
    expect(g.headers()["cache-control"]).toBe("no-store");
    const body = JSON.parse(g.body()) as KeysStatusResponse;
    expect(body).toEqual({
      local: false,
      keys: { runpod: { set: true }, anthropic: { set: false }, deepgram: { set: false } },
      picturesAvailable: false,
      speechAvailable: false,
    });
    expect(g.body()).not.toContain("4321");
    expect(g.body()).not.toContain("rpa_secret");

    // Phone PUT / POST test / DELETE -> 403
    for (const [method, path] of [
      ["PUT", "/api/keys/runpod"],
      ["POST", "/api/keys/runpod/test"],
      ["DELETE", "/api/keys/runpod"],
    ] as const) {
      const r = fakeRes();
      await route(fakeReq({ remoteAddress: "192.168.1.50", host: "192.168.1.10:7801", method, url: path, token: "tok" }), r.res, new URL(`http://x${path}`), ctx);
      expect(r.status()).toBe(403);
    }
  });
});

describe("keys HTTP API and live reload", () => {
  let app: App;
  let base: string;
  let cfgDir: string;
  const logs: string[] = [];
  const nextResult = new Map<KeyName, KeyCheckResult>();

  beforeAll(async () => {
    const dir = tempDir("lp-keys-api-");
    cfgDir = join(dir, "config");
    const cfg = defaultConfig({
      LIVEPAD_DATA_DIR: join(dir, "data"),
      LIVEPAD_CONFIG_DIR: cfgDir,
      LIVEPAD_PORT: "0",
      LIVEPAD_HOST: "127.0.0.1",
      LIVEPAD_STT: "deepgram",
      LIVEPAD_STT_BIN: join(dir, "no-such-binary"),
      LIVEPAD_CAFFEINATE: "0",
    });
    app = createApp(cfg, undefined, (m) => logs.push(m), undefined, {
      checkKey: async (name) => nextResult.get(name) ?? "works",
    });
    base = `http://127.0.0.1:${await app.listen()}`;
  });
  afterAll(async () => app.close());

  const authHeaders = () => ({ authorization: `Bearer ${app.token}`, "content-type": "application/json" });

  it("refuses unauthenticated requests and cross-origin or DNS-rebound requests", async () => {
    expect((await fetch(`${base}/api/keys`)).status).toBe(401);
    expect((await fetch(`${base}/api/keys`, { headers: { ...authHeaders(), origin: "https://evil.example" } })).status).toBe(403);
    expect((await fetch(`${base}/api/keys/runpod`, { method: "PUT", headers: { ...authHeaders(), origin: "https://evil.example" }, body: JSON.stringify({ key: "rpa_x_123456" }) })).status).toBe(403);
    expect((await fetch(`${base}/api/keys/runpod`, { method: "DELETE", headers: { ...authHeaders(), origin: "null" } })).status).toBe(403);
  });

  it("refused key is not saved and never logged", async () => {
    nextResult.set("runpod", "refused");
    const secret = "rpa_refused_secret_key_7777";
    const r = await fetch(`${base}/api/keys/runpod`, { method: "PUT", headers: authHeaders(), body: JSON.stringify({ key: secret }) });
    expect(r.status).toBe(422);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const bodyText = await r.text();
    expect(bodyText).not.toContain(secret);
    const body = JSON.parse(bodyText) as { saved: boolean; result: string; key: { set: boolean } };
    expect(body).toMatchObject({ saved: false, result: "refused", key: { set: false } });
    expect(existsSync(join(cfgDir, "runpod.env"))).toBe(false);
    expect(logs.join("\n")).not.toContain(secret);
  });

  it("unreachable provider saves the key atomically with mode 600, preserves other lines, and marks it unchecked", async () => {
    mkdirSync(cfgDir, { recursive: true });
    writeFileSync(join(cfgDir, "runpod.env"), "# keep this comment\nEXTRA=1\n", { mode: 0o600 });
    nextResult.set("runpod", "unreachable");
    const secret = "rpa_unreachable_key_8888";
    const r = await fetch(`${base}/api/keys/runpod`, { method: "PUT", headers: authHeaders(), body: JSON.stringify({ key: secret }) });
    expect(r.status).toBe(200);
    const txt = await r.text();
    expect(txt).not.toContain(secret);
    const body = JSON.parse(txt) as { saved: boolean; result: string; key: { set: boolean; last4: string; check: string } };
    expect(body).toMatchObject({ saved: true, result: "unreachable", key: { set: true, last4: "8888", check: "unchecked" } });
    expect(statSync(join(cfgDir, "runpod.env")).mode & 0o777).toBe(0o600);
    const envContent = readFileSync(join(cfgDir, "runpod.env"), "utf8");
    expect(envContent).toContain("# keep this comment\nEXTRA=1\n");
    expect(envContent).toContain(`RUNPOD_API_KEY=${secret}\n`);
    expect(logs.join("\n")).not.toContain(secret);
  });

  it("saving and removing keys live-reloads providers, ends active mic runs cleanly, and broadcasts picturesAvailable and speechAvailable", async () => {
    const ws = new WebSocket(`${base.replace("http", "ws")}/ws?token=${app.token}`);
    const msgs: ServerMessage[] = [];
    ws.on("message", (d) => msgs.push(JSON.parse(String(d))));
    await new Promise<void>((ok, fail) => {
      ws.once("open", () => ok());
      ws.once("error", fail);
    });
    const waitState = async (pred: (s: Extract<ServerMessage, { type: "state" }>) => boolean) => {
      const t0 = Date.now();
      while (Date.now() - t0 < 3000) {
        const hit = [...msgs].reverse().find((m): m is Extract<ServerMessage, { type: "state" }> => m.type === "state" && pred(m));
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error("timeout waiting for state; got " + JSON.stringify(msgs.filter((m) => m.type === "state").map((m) => ({ pic: (m as Extract<ServerMessage, { type: "state" }>).state.picturesAvailable, sp: (m as Extract<ServerMessage, { type: "state" }>).state.speechAvailable }))));
    };

    ws.send(JSON.stringify({ v: 1, type: "hello", role: "web", clientId: "web-keys", clientMono: 1 }));
    const initial = await waitState((m) => m.state.picturesAvailable === false);
    expect(initial.state.picturesAvailable).toBe(false);
    expect(initial.state.speechAvailable).toBe(false);

    // Save anthropic key (runpod was already saved above) -> picturesAvailable flips to true (absent on wire)!
    nextResult.set("anthropic", "works");
    const antSecret = "sk-ant-live-reload-4444";
    const rAnt = await fetch(`${base}/api/keys/anthropic`, { method: "PUT", headers: authHeaders(), body: JSON.stringify({ key: antSecret }) });
    expect(rAnt.status).toBe(200);
    const antBody = (await rAnt.json()) as { saved: boolean; picturesAvailable: boolean };
    expect(antBody.saved).toBe(true);
    expect(antBody.picturesAvailable).toBe(true);
    const afterPics = await waitState((m) => m.state.picturesAvailable !== false);
    expect(afterPics.state.picturesAvailable).toBeUndefined();

    // Save deepgram key -> speechAvailable flips to true (absent on wire)!
    nextResult.set("deepgram", "works");
    const dgSecret = "dg_live_reload_5555";
    const rDg = await fetch(`${base}/api/keys/deepgram`, { method: "PUT", headers: authHeaders(), body: JSON.stringify({ key: dgSecret }) });
    expect(rDg.status).toBe(200);
    const afterSpeech = await waitState((m) => m.state.speechAvailable !== false);
    expect(afterSpeech.state.speechAvailable).toBeUndefined();

    // Start a mic frame and a stroke, then delete runpod & deepgram -> ends cleanly and broadcasts updated state
    const frame = encodeAudioFrame(Date.now(), 1, new Int16Array(160));
    ws.send(frame);
    const s = app.store.get(initial.state.id)!;
    s.handle({ v: 1, type: "stroke.add", stroke: line(50, 50, 300, 300, Date.now() - 200, Date.now(), { id: "st_k1", pageId: initial.state.currentPageId }) }, "web-keys");
    await new Promise((r) => setTimeout(r, 30));

    // POST /api/keys/runpod/test updates check from unchecked -> works
    nextResult.set("runpod", "works");
    const rTest = await fetch(`${base}/api/keys/runpod/test`, { method: "POST", headers: authHeaders(), body: "{}" });
    expect(rTest.status).toBe(200);
    expect(await rTest.json()).toMatchObject({ result: "works", key: { set: true, last4: "8888", check: "works" } });

    // Remove runpod -> picturesAvailable becomes false
    const rDelRp = await fetch(`${base}/api/keys/runpod`, { method: "DELETE", headers: authHeaders() });
    expect(rDelRp.status).toBe(200);
    expect(await rDelRp.json()).toMatchObject({ removed: true, picturesAvailable: false, key: { set: false, last4: null, check: null } });
    // EXTRA=1 preserved in runpod.env!
    expect(readFileSync(join(cfgDir, "runpod.env"), "utf8")).toContain("EXTRA=1");
    await waitState((m) => m.state.picturesAvailable === false && m.state.speechAvailable !== false);

    // Remove deepgram -> active mic run ends cleanly and speechAvailable becomes false
    const rDelDg = await fetch(`${base}/api/keys/deepgram`, { method: "DELETE", headers: authHeaders() });
    expect(rDelDg.status).toBe(200);
    expect(await rDelDg.json()).toMatchObject({ removed: true, speechAvailable: false });
    await waitState((m) => m.state.speechAvailable === false);

    // Confirm no secret leaked anywhere in WS messages or logs
    const allWs = JSON.stringify(msgs);
    const allLogs = logs.join("\n");
    for (const s_ of [antSecret, dgSecret, "rpa_unreachable_key_8888"]) {
      expect(allWs).not.toContain(s_);
      expect(allLogs).not.toContain(s_);
    }
    ws.close();
  });

  it("cancels an in-flight generation round cleanly when a key is removed", async () => {
    const dir = tempDir("lp-keys-inflight-");
    const cDir = join(dir, "config");
    mkdirSync(cDir, { recursive: true });
    writeFileSync(join(cDir, "runpod.env"), "RUNPOD_API_KEY=rpa_inflight_1111\n", { mode: 0o600 });
    writeFileSync(join(cDir, "anthropic.env"), "ANTHROPIC_API_KEY=sk-ant-inflight-2222\n", { mode: 0o600 });
    let aborted = false;
    let genStarted!: () => void;
    const inFlight = new Promise<void>((ok) => (genStarted = ok));
    const slowGen = {
      name: "runpod-public",
      generate(req: { prompts: string[]; signal?: AbortSignal }) {
        genStarted();
        return req.prompts.map(
          () =>
            new Promise<never>((_ok, fail) => {
              req.signal?.addEventListener("abort", () => {
                aborted = true;
                fail(Object.assign(new Error("aborted"), { name: "AbortError" }));
              });
            }),
        );
      },
      refine: () => Promise.reject(new Error("unused")),
      inpaint: () => Promise.reject(new Error("unused")),
    };
    const stubDir = {
      name: "haiku",
      direct: async (input: { n: number }) => ({ prompts: Array.from({ length: input.n }, (_, i) => `p${i}`), costAud: 0 }),
    };
    const cfg = defaultConfig({ LIVEPAD_DATA_DIR: join(dir, "data"), LIVEPAD_CONFIG_DIR: cDir, LIVEPAD_PORT: "0", LIVEPAD_HOST: "127.0.0.1", LIVEPAD_STT: "none", LIVEPAD_CAFFEINATE: "0" });
    const app2 = createApp(cfg, { director: stubDir, imageGen: slowGen, stt: { name: "none", start: () => ({ write: () => {}, end: async () => {} }) } }, () => {}, undefined, {
      checkKey: async () => "works",
    });
    const url2 = `http://127.0.0.1:${await app2.listen()}`;
    try {
      const s = app2.store.create({ title: "Running" });
      app2.engine.attach(s);
      s.handle({ v: 1, type: "stroke.add", stroke: line(40, 40, 400, 400, Date.now() - 400, Date.now(), { id: "st_inf", pageId: s.state.currentPageId }) }, "c");
      const started = app2.engine.runner.start(s);
      await inFlight;
      const del = await fetch(`${url2}/api/keys/runpod`, { method: "DELETE", headers: { authorization: `Bearer ${app2.token}` } });
      expect(del.status).toBe(200);
      const r = await started;
      await r?.done;
      expect(aborted).toBe(true);
      expect(app2.engine.runner.available).toBe(false);
    } finally {
      await app2.close();
    }
  });
});
