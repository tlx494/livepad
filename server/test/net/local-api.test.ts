// Round 3 (S): the local API over a real listening server on port 7791 (LIVEPAD_PORT in the brief).
import { request } from "node:http";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { ServerMessage } from "../../../shared/src/protocol.js";
import { createApp, stubProviders, type App } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import { localAllowed } from "../../src/net/routes-local.js";
import { line } from "../helpers.js";
import { tempDir } from "../tmp.js";

const PORT = Number(process.env.LIVEPAD_TEST_PORT ?? 7791);
let app: App;
let base: string;

beforeAll(async () => {
  const dir = tempDir("livepad-local-");
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: join(dir, "data"), LIVEPAD_CONFIG_DIR: join(dir, "config"), LIVEPAD_PORT: String(PORT), LIVEPAD_HOST: "0.0.0.0", LIVEPAD_WEB_DIST: join(dir, "web"), LIVEPAD_CAFFEINATE: "0" });
  cfg.stubDelayMs = 20;
  app = createApp(cfg, stubProviders(cfg), () => {});
  await app.listen();
  base = `http://127.0.0.1:${PORT}`;
});
afterAll(async () => app.close());

const L = { "x-livepad-local": "1" };

/** A raw request so Host and Origin can be set freely (fetch forbids both). */
function raw(opts: { host?: string; path: string; headers?: Record<string, string>; method?: string; body?: string; addr?: string }) {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }>((ok, fail) => {
    const req = request({ host: opts.addr ?? "127.0.0.1", port: PORT, path: opts.path, method: opts.method ?? "GET", headers: { host: opts.host ?? `127.0.0.1:${PORT}`, ...opts.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", fail);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

class WsClient {
  ws: WebSocket;
  msgs: ServerMessage[] = [];
  constructor() {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?token=${app.token}`);
    this.ws.on("message", (d) => this.msgs.push(JSON.parse(String(d))));
  }
  open() {
    return new Promise<void>((ok, fail) => {
      this.ws.once("open", () => ok());
      this.ws.once("error", fail);
    });
  }
  send(o: object) {
    this.ws.send(JSON.stringify({ v: 1, ...o }));
  }
  async waitFor(pred: (m: ServerMessage) => boolean, ms = 3000): Promise<ServerMessage> {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const m = this.msgs.find(pred);
      if (m) return m;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("timeout; got " + this.msgs.map((m) => m.type).join(","));
  }
}

/** Reads an SSE stream into events. */
class Sse {
  events: { event: string; data: unknown; at: number }[] = [];
  private ctrl = new AbortController();
  async open(path: string) {
    const res = await fetch(base + path, { headers: L, signal: this.ctrl.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    void (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const ev = /^event: (.+)$/m.exec(block)?.[1];
            const data = /^data: (.+)$/m.exec(block)?.[1];
            if (ev && data) this.events.push({ event: ev, data: JSON.parse(data), at: Date.now() });
          }
        }
      } catch {
        // aborted
      }
    })();
  }
  of<T>(name: string): T[] {
    return this.events.filter((e) => e.event === name).map((e) => e.data as T);
  }
  async waitFor<T>(name: string, pred: (d: T) => boolean = () => true, ms = 3000): Promise<T> {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const hit = this.of<T>(name).find(pred);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`timeout waiting for ${name}; got ${this.events.map((e) => e.event).join(",")}`);
  }
  close() {
    this.ctrl.abort();
  }
}

function lanAddress(): string | undefined {
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) return a.address;
  return undefined;
}

describe("local API guard", () => {
  it("answers each route with the guard satisfied", async () => {
    const s = app.store.create({ title: "Guard", project: "guard" });
    const pg = s.state.currentPageId;
    expect((await raw({ path: `/api/local/sessions/${s.id}/pages/${pg}/frame?w=64&h=48`, headers: L })).status).toBe(200);
    expect((await raw({ path: `/api/local/sessions/${s.id}/ops`, method: "POST", headers: { ...L, "content-type": "application/json" }, body: JSON.stringify({ clientId: "pane_1", msgs: [] }) })).status).toBe(200);
    const sse = new Sse();
    await sse.open("/api/local/live?project=guard");
    await sse.waitFor("focus");
    sse.close();
  });

  it("refuses a foreign Host, a missing header, an Origin and a preflight with 403", async () => {
    const s = app.store.create({});
    const path = `/api/local/sessions/${s.id}/pages/${s.state.currentPageId}/frame?w=64&h=48`;
    expect((await raw({ path, headers: L, host: "evil.example:7791" })).status).toBe(403);
    expect((await raw({ path, headers: L, host: "192.168.1.5:7791" })).status).toBe(403);
    expect((await raw({ path })).status).toBe(403);
    expect((await raw({ path, headers: { "x-livepad-local": "yes" } })).status).toBe(403);
    expect((await raw({ path, headers: { ...L, origin: "http://localhost:5173" } })).status).toBe(403);
    expect((await raw({ path, headers: { ...L, origin: "https://evil.example" } })).status).toBe(403);
    expect((await raw({ path: "/api/local/live", method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-headers": "x-livepad-local" } })).status).toBe(403);
    expect((await raw({ path, headers: { ...L, host: "localhost" } })).status).toBe(200);
    expect((await raw({ path, headers: { ...L, host: `localhost:${PORT}` } })).status).toBe(200);
  });

  it("refuses a request from a non-loopback address with 403", async () => {
    const lan = lanAddress();
    if (!lan) return; // no network interface besides loopback on this machine
    const s = app.store.create({});
    const r = await raw({ addr: lan, path: `/api/local/sessions/${s.id}/pages/${s.state.currentPageId}/frame?w=64&h=48`, headers: L, host: `127.0.0.1:${PORT}` });
    expect(r.status).toBe(403);
  });

  it("localAllowed checks address, host, header and origin together", () => {
    const req = (addr: string, headers: Record<string, string>) => ({ socket: { remoteAddress: addr }, headers }) as unknown as Parameters<typeof localAllowed>[0];
    expect(localAllowed(req("127.0.0.1", { host: "127.0.0.1:7777", "x-livepad-local": "1" }))).toBe(true);
    expect(localAllowed(req("::1", { host: "[::1]:7777", "x-livepad-local": "1" }))).toBe(true);
    expect(localAllowed(req("192.168.1.9", { host: "127.0.0.1:7777", "x-livepad-local": "1" }))).toBe(false);
  });
});

describe("frame route", () => {
  it("serves PNG and RGBA at the asked size with the rev and the page box, 400 on bad input, 404 unknown", async () => {
    const s = app.store.create({ aspect: 0.75 });
    const pg = s.state.currentPageId;
    const png = await raw({ path: `/api/local/sessions/${s.id}/pages/${pg}/frame?w=300&h=200&format=png&live=0`, headers: L });
    expect(png.status).toBe(200);
    expect(png.headers["content-type"]).toBe("image/png");
    expect(png.headers["x-livepad-rev"]).toBe(String(s.state.rev));
    expect(png.headers["x-livepad-page"]).toBe("75,0,150,200");
    const img = await loadImage(png.body);
    expect([img.width, img.height]).toEqual([300, 200]);
    const rgba = await raw({ path: `/api/local/sessions/${s.id}/pages/${pg}/frame?w=160&h=200&format=rgba`, headers: L });
    expect(rgba.headers["content-type"]).toBe("application/octet-stream");
    expect(rgba.body.length).toBe(160 * 200 * 4);
    expect((await raw({ path: `/api/local/sessions/${s.id}/pages/${pg}/frame?w=abc&h=200`, headers: L })).status).toBe(400);
    expect((await raw({ path: `/api/local/sessions/${s.id}/pages/${pg}/frame?w=100&h=100&format=jpeg`, headers: L })).status).toBe(400);
    expect((await raw({ path: `/api/local/sessions/${s.id}/pages/pg_nope/frame?w=100&h=100`, headers: L })).status).toBe(404);
    expect((await raw({ path: `/api/local/sessions/ses_nope/pages/${pg}/frame?w=100&h=100`, headers: L })).status).toBe(404);
  });

  it("serves an option picture scaled to its long side and refuses paths outside the session", async () => {
    const s = app.store.create({});
    const c = createCanvas(800, 400);
    c.getContext("2d").fillRect(0, 0, 800, 400);
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(s.dir, "gens"), { recursive: true });
    writeFileSync(join(s.dir, "gens", "a.png"), await c.encode("png"));
    const r = await raw({ path: `/api/local/img/${s.id}/gens/a.png?long=200`, headers: L });
    expect(r.status).toBe(200);
    const img = await loadImage(r.body);
    expect([img.width, img.height]).toEqual([200, 100]);
    expect((await raw({ path: `/api/local/img/${s.id}/gens/..%2F..%2Fsession.json`, headers: L })).status).toBe(404);
    expect((await raw({ path: `/api/local/img/${s.id}/events.jsonl`, headers: L })).status).toBe(404);
  });
});

describe("strokes route", () => {
  it("lists a page's stored strokes in order, not other pages' and not erased ones; 404 unknown", async () => {
    const s = app.store.create({});
    const pg = s.state.currentPageId;
    s.handle({ v: 1, type: "page.add", page: { id: "pg_other", aspect: 1 } }, "web_1");
    const post = (msgs: unknown[]) => fetch(`${base}/api/local/sessions/${s.id}/ops`, { method: "POST", headers: { ...L, "content-type": "application/json" }, body: JSON.stringify({ clientId: "pane_s", msgs }) });
    await post([
      { v: 1, type: "stroke.add", stroke: line(0, 0, 50, 50, 0, 5, { id: "st_1", pageId: pg }) },
      { v: 1, type: "stroke.add", stroke: line(10, 0, 60, 50, 0, 5, { id: "st_2", pageId: pg }) },
      { v: 1, type: "stroke.add", stroke: line(0, 0, 50, 50, 0, 5, { id: "st_x", pageId: "pg_other" }) },
      { v: 1, type: "stroke.erase", ids: ["st_1"] },
    ]);
    const r = await raw({ path: `/api/local/sessions/${s.id}/pages/${pg}/strokes`, headers: L });
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toContain("application/json");
    expect(r.headers["x-livepad-rev"]).toBe(String(s.state.rev));
    const body = JSON.parse(r.body.toString("utf8")) as { strokes: { id: string; points: unknown[] }[] };
    expect(body.strokes.map((x) => x.id)).toEqual(["st_2"]);
    expect(body.strokes[0]!.points.length).toBeGreaterThan(1);
    expect((await raw({ path: `/api/local/sessions/${s.id}/pages/pg_nope/strokes`, headers: L })).status).toBe(404);
    expect((await raw({ path: `/api/local/sessions/ses_nope/pages/${pg}/strokes`, headers: L })).status).toBe(404);
    expect((await raw({ path: `/api/local/sessions/${s.id}/pages/${pg}/strokes` })).status).toBe(403);
  });
});

describe("ops route", () => {
  it("a stroke posted over HTTP reaches a socket client as an op; undo with the same clientId removes it; invalid messages are skipped and counted", async () => {
    const s = app.store.create({ title: "Ops" });
    const pg = s.state.currentPageId;
    const ws = new WsClient();
    await ws.open();
    ws.send({ type: "hello", sessionId: s.id, role: "phone", clientId: "phone_1", clientMono: 1 });
    await ws.waitFor((m) => m.type === "state");
    const stroke = line(100, 100, 600, 400, 0, 50, { id: "st_http1", pageId: pg });
    const post = (msgs: unknown[]) =>
      fetch(`${base}/api/local/sessions/${s.id}/ops`, { method: "POST", headers: { ...L, "content-type": "application/json" }, body: JSON.stringify({ clientId: "pane_1", msgs }) }).then(async (r) => ({ status: r.status, body: (await r.json()) as { applied: number; skipped: number; rev: number } }));
    const r1 = await post([{ v: 1, type: "stroke.add", stroke }, { v: 1, type: "stroke.add", stroke: { id: "bad" } }, { v: 1, type: "nonsense" }, { v: 1, type: "hello", role: "web", clientId: "x", clientMono: 1 }]);
    expect(r1.status).toBe(200);
    expect(r1.body).toMatchObject({ applied: 1, skipped: 3 });
    expect(r1.body.rev).toBe(s.state.rev);
    const op = await ws.waitFor((m) => m.type === "op" && m.op.type === "stroke.add");
    expect(op).toMatchObject({ by: "pane_1", op: { stroke: { id: "st_http1" } } });
    await post([{ v: 1, type: "undo", clientId: "pane_1" }]);
    expect(s.state.strokes.some((x) => x.id === "st_http1")).toBe(false);
    const erase = await ws.waitFor((m) => m.type === "op" && m.op.type === "stroke.erase");
    expect(erase).toMatchObject({ by: "pane_1", op: { ids: ["st_http1"] } });
    ws.ws.close();
  });

  it("undo from a different clientId leaves the pane's stroke alone", async () => {
    const s = app.store.create({});
    const pg = s.state.currentPageId;
    const body = (clientId: string, msgs: unknown[]) => ({ method: "POST", headers: { ...L, "content-type": "application/json" }, body: JSON.stringify({ clientId, msgs }) });
    await fetch(`${base}/api/local/sessions/${s.id}/ops`, body("pane_a", [{ v: 1, type: "stroke.add", stroke: line(0, 0, 50, 50, 0, 5, { id: "st_a", pageId: pg }) }]));
    await fetch(`${base}/api/local/sessions/${s.id}/ops`, body("pane_b", [{ v: 1, type: "undo", clientId: "pane_b" }]));
    expect(s.state.strokes.map((x) => x.id)).toEqual(["st_a"]);
  });

  it("stroke.progress over HTTP is relayed to socket clients and drawn in live frames until its stroke.add", async () => {
    const s = app.store.create({ aspect: 1 });
    const pg = s.state.currentPageId;
    const ws = new WsClient();
    await ws.open();
    ws.send({ type: "hello", sessionId: s.id, role: "web", clientId: "web_9", clientMono: 1 });
    await ws.waitFor((m) => m.type === "state");
    const pts = [0, 1, 2, 3, 4].map((i) => ({ x: 100 + i * 200, y: 500, p: 1, t: i }));
    const prog = { v: 1, type: "stroke.progress", id: "st_live", pageId: pg, tool: "pen", color: "#ff0000", width: 20, points: pts };
    const send = (msgs: unknown[]) => fetch(`${base}/api/local/sessions/${s.id}/ops`, { method: "POST", headers: { ...L, "content-type": "application/json" }, body: JSON.stringify({ clientId: "pane_p", msgs }) });
    await send([prog]);
    await ws.waitFor((m) => m.type === "stroke.progress" && m.by === "pane_p");
    const at = (b: Buffer) => [...b.subarray((50 * 100 + 50) * 4, (50 * 100 + 50) * 4 + 4)];
    const live = await raw({ path: `/api/local/sessions/${s.id}/pages/${pg}/frame?w=100&h=100&format=rgba&live=1`, headers: L });
    const still = await raw({ path: `/api/local/sessions/${s.id}/pages/${pg}/frame?w=100&h=100&format=rgba&live=0`, headers: L });
    expect(at(live.body)).toEqual([255, 0, 0, 255]);
    expect(at(still.body)).toEqual([255, 255, 255, 255]);
    await send([{ v: 1, type: "stroke.add", stroke: { id: "st_live", pageId: pg, tool: "pen", color: "#0000ff", width: 20, points: pts } }]);
    const after = await raw({ path: `/api/local/sessions/${s.id}/pages/${pg}/frame?w=100&h=100&format=rgba&live=1`, headers: L });
    expect(at(after.body)).toEqual([0, 0, 255, 255]);
    ws.ws.close();
  });
});

describe("live feed over SSE", () => {
  it("focus and status on connect; a socket stroke gives a higher rev; progress gives live frames, at most 30 a second", async () => {
    const s = app.store.create({ title: "Feed", project: "feedproj" });
    const pg = s.state.currentPageId;
    const sse = new Sse();
    await sse.open("/api/local/live?project=feedproj");
    const focus = await sse.waitFor<{ sessionId: string; pageId: string }>("focus");
    expect(focus).toMatchObject({ sessionId: s.id, pageId: pg, title: "Feed", project: "feedproj" });
    await sse.waitFor("status");
    const first = await sse.waitFor<{ rev: number }>("frame");
    const ws = new WsClient();
    await ws.open();
    ws.send({ type: "hello", sessionId: s.id, role: "phone", clientId: "phone_f", clientMono: 1 });
    await ws.waitFor((m) => m.type === "state");
    const st = await sse.waitFor<{ clients: { phone: number; web: number } }>("status", (d) => d.clients.phone === 1);
    expect(st.clients).toEqual({ phone: 1, web: 0 });
    ws.send({ type: "stroke.add", stroke: line(10, 10, 500, 500, 0, 9, { id: "st_ws1", pageId: pg }) });
    const next = await sse.waitFor<{ rev: number; live: boolean }>("frame", (d) => d.rev > first.rev);
    expect(next.live).toBe(false);
    // 60 progress messages in one second from two clients (20 a second each is the socket rate limit)
    const before = sse.events.length;
    const t0 = Date.now();
    const http = (i: number) =>
      fetch(`${base}/api/local/sessions/${s.id}/ops`, { method: "POST", headers: { ...L, "content-type": "application/json" }, body: JSON.stringify({ clientId: `pane_${i % 3}`, msgs: [{ v: 1, type: "stroke.progress", id: `st_burst${i % 3}`, pageId: pg, tool: "pen", color: "#111111", width: 3, points: [{ x: i, y: i, p: 0.5, t: i }] }] }) });
    for (let i = 0; i < 60; i++) {
      await http(i);
      await new Promise((r) => setTimeout(r, Math.max(0, t0 + ((i + 1) * 1000) / 60 - Date.now())));
    }
    await new Promise((r) => setTimeout(r, 80));
    const elapsed = (Date.now() - t0) / 1000;
    const frames = sse.events.slice(before).filter((e) => e.event === "frame");
    expect(frames.every((f) => (f.data as { live: boolean }).live)).toBe(true);
    expect(frames.length).toBeGreaterThan(10);
    expect(frames.length / elapsed).toBeLessThanOrEqual(30);
    sse.close();
    ws.ws.close();
  });

  it("focus moves to another project's session only when the project has none of its own", async () => {
    const own = app.store.create({ title: "Own", project: "projA" });
    const other = app.store.create({ title: "Other", project: "projB" });
    const sa = new Sse();
    const sn = new Sse();
    await sa.open("/api/local/live?project=projA");
    await sn.open("/api/local/live?project=projNone");
    await sa.waitFor("focus", (f: { sessionId: string }) => f.sessionId === own.id);
    const ws = new WsClient();
    await ws.open();
    ws.send({ type: "hello", sessionId: other.id, role: "phone", clientId: "phone_x", clientMono: 1 });
    await ws.waitFor((m) => m.type === "state");
    await sn.waitFor("focus", (f: { sessionId: string }) => f.sessionId === other.id);
    await new Promise((r) => setTimeout(r, 50));
    expect(sa.of<{ sessionId: string }>("focus").every((f) => f.sessionId === own.id)).toBe(true);
    sa.close();
    sn.close();
    ws.ws.close();
  });
});
