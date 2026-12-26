// Round 8 (Z2): Unpair all devices. A lost phone's key is worth nothing from that moment, and what is open on the
// computer itself goes on with the new one.
import { chmodSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createApp, stubProviders, type App } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import { tempDir } from "../tmp.js";

let app: App;
let port: number;
let config: string;
let dir: string;
const log: string[] = [];
/** how another device names this computer; from here a test cannot have another address */
const ELSEWHERE = { host: "192.168.1.20:7777" };

const start = async () => {
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: join(dir, "data"), LIVEPAD_CONFIG_DIR: config, LIVEPAD_PORT: "0", LIVEPAD_HOST: "127.0.0.1", LIVEPAD_CAFFEINATE: "0" });
  app = createApp(cfg, stubProviders(cfg), (m) => log.push(m));
  port = await app.listen();
};
beforeEach(async () => {
  dir = tempDir("livepad-un-");
  config = join(dir, "config");
  log.length = 0;
  await start();
});
afterEach(async () => {
  chmodSync(config, 0o700);
  await app.close();
});

const url = (p: string) => `http://127.0.0.1:${port}${p}`;
const unpair = (token: string, headers: Record<string, string> = {}, method = "POST") => fetch(url("/api/unpair"), { method, headers: { authorization: `Bearer ${token}`, ...headers } });
const status = async (token: string) => (await fetch(url("/api/sessions"), { headers: { authorization: `Bearer ${token}` } })).status;

async function client(role: "web" | "phone", headers: Record<string, string> = {}, path = "/ws") {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}?token=${app.token}`, { headers });
  const got: { type?: string; token?: string }[] = [];
  let closed = false;
  ws.on("message", (d) => got.push(JSON.parse(String(d))));
  ws.on("close", () => (closed = true));
  ws.on("error", () => {});
  await new Promise<void>((ok) => ws.once("open", () => ok()));
  if (path === "/ws") ws.send(JSON.stringify({ v: 1, type: "hello", role, clientId: `${role}-1`, clientMono: 1 }));
  await until(() => got.length > 0);
  return { ws, got, closed: () => closed };
}
async function until(fn: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20));
}
/** What a socket with this key gets: open, or the refusal's number. */
const knock = (token: string, path = "/ws") =>
  new Promise<string>((ok) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}?token=${token}`);
    ws.on("open", () => (ws.close(), ok("open")));
    ws.on("unexpected-response", (_q, r) => ok(String(r.statusCode)));
    ws.on("error", () => {});
  });

describe("Unpair all devices", () => {
  it("gives the page that asked a new key, in a file only its owner reads, and refuses the old one everywhere", async () => {
    const old = app.token;
    const r = await unpair(old);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const { token } = (await r.json()) as { token: string };
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(token === old).toBe(false);
    expect(app.token === token).toBe(true);
    expect(readFileSync(join(config, "token"), "utf8") === `${token}\n`).toBe(true);
    if (process.platform !== "win32") expect(statSync(join(config, "token")).mode & 0o777).toBe(0o600);
    expect(readdirSync(config).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect([await status(old), await status(token)]).toEqual([401, 200]);
    expect((await fetch(url(`/img/x/refs/a.png?token=${old}`))).status).toBe(401);
    expect((await fetch(url(`/api/keys?token=${old}`))).status).toBe(401);
    expect((await fetch(url(`/api/pair?token=${old}`))).status).toBe(401);
    expect((await unpair(old)).status).toBe(401);
    expect([await knock(old), await knock(old, "/ws/mic-test"), await knock(token)]).toEqual(["401", "401", "open"]);
    expect((await (await fetch(url("/pair"))).text()).includes(token)).toBe(true);
    expect(log.some((l) => l.includes(old) || l.includes(token))).toBe(false);
  });

  it("ends the connections of other devices at once, and tells the computer's own pages the new key", async () => {
    const page = await client("web", { origin: url("") });
    const phone = await client("phone", ELSEWHERE);
    const cabled = await client("phone"); // a phone that comes in over a cable is still a phone
    const browser = await client("web", { ...ELSEWHERE, origin: "http://192.168.1.20:7777" });
    const test = await client("web", ELSEWHERE, "/ws/mic-test");
    const { token } = (await (await unpair(app.token)).json()) as { token: string };
    await until(() => phone.closed() && cabled.closed() && browser.closed() && test.closed());
    expect([phone.closed(), cabled.closed(), browser.closed(), test.closed()]).toEqual([true, true, true, true]);
    expect(page.closed()).toBe(false);
    expect(page.got.filter((m) => m.type === "token").map((m) => m.token === token)).toEqual([true]);
    for (const c of [phone, cabled, browser]) expect(c.got.some((m) => m.type === "token")).toBe(false);
    page.ws.close();
  });

  it("a code a lost phone read just before pairs nothing afterwards", async () => {
    const { code, secret } = app.pairCodes.current();
    await unpair(app.token);
    for (const c of [code, secret]) {
      const r = await fetch(url("/api/pair"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: c }) });
      expect(r.status).toBe(403);
    }
  });

  it("is for the computer itself only", async () => {
    const old = app.token;
    expect((await unpair("wrong")).status).toBe(401);
    expect((await unpair(old, { origin: "https://elsewhere.example" })).status).toBe(403);
    expect((await unpair(old, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await unpair(old, {}, "GET")).status).toBe(405);
    const lan = await new Promise<string>((ok) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/unpair?token=${old}`, { headers: ELSEWHERE });
      ws.on("unexpected-response", (_q, r) => ok(String(r.statusCode)));
      ws.on("error", () => ok("error"));
    });
    expect(lan).not.toBe("200");
    expect(app.token === old).toBe(true);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("keeps the old key, and says it did not work, when the file cannot be written", async () => {
    const old = app.token;
    chmodSync(config, 0o500);
    expect((await unpair(old)).status).toBe(500);
    expect(await status(old)).toBe(200);
  });

  it("holds after a restart, and an AI connected on the computer stays connected", async () => {
    const old = app.token;
    const ac = new AbortController();
    const ai = await fetch(url("/api/claude/events"), { signal: ac.signal });
    const { token } = (await (await unpair(old)).json()) as { token: string };
    expect(app.mcp.presence.connected).toBe(true);
    ac.abort();
    void ai.body?.cancel().catch(() => {});
    await app.close();
    await start();
    expect(app.token === token).toBe(true);
    expect([await status(old), await status(token)]).toEqual([401, 200]);
  });
});
