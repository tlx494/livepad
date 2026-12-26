// Round 8 (Z1): what a stranger on the network, a web page in the browser and a broken client can do. The server
// has to answer all of them with a refusal and still be there afterwards.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createApp, stubProviders, type App } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import { renderPageImage } from "../../src/render/export.js";
import { line } from "../helpers.js";
import { tempDir } from "../tmp.js";

let app: App;
let port: number;
let dir: string;
const crashes: unknown[] = [];
const seen = (e: unknown) => void crashes.push(e);

beforeAll(async () => {
  dir = tempDir("livepad-h-");
  mkdirSync(join(dir, "web"), { recursive: true });
  writeFileSync(join(dir, "web", "index.html"), "<!doctype html><title>LivePad</title>");
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: join(dir, "data"), LIVEPAD_CONFIG_DIR: join(dir, "config"), LIVEPAD_PORT: "0", LIVEPAD_HOST: "127.0.0.1", LIVEPAD_WEB_DIST: join(dir, "web"), LIVEPAD_CAFFEINATE: "0" });
  cfg.scheduler = { minIntervalMs: 100, penIdleMs: 50, maxWaitMs: 2000, lassoWaitMs: 100, speechHoldMs: 100, trivialPoints: 2 };
  cfg.stubDelayMs = 10;
  app = createApp(cfg, stubProviders(cfg), () => {});
  port = await app.listen();
  process.on("uncaughtException", seen);
});
afterAll(async () => {
  process.off("uncaughtException", seen);
  await app.close();
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = (p: string) => `http://127.0.0.1:${port}${p}`;

/** Bytes as they are, for what fetch refuses to send. */
function raw(text: string): Promise<string> {
  return new Promise((ok) => {
    let got = "";
    const s = connect(port, "127.0.0.1", () => s.write(text));
    s.on("data", (d) => (got += String(d)));
    s.on("error", () => ok(got));
    s.on("close", () => ok(got));
    setTimeout(() => s.destroy(), 800);
  });
}
const get = (path: string, headers: Record<string, string> = {}) =>
  raw(`GET ${path} HTTP/1.1\r\n${Object.entries({ Host: `127.0.0.1:${port}`, ...headers }).map(([k, v]) => `${k}: ${v}\r\n`).join("")}Connection: close\r\n\r\n`);
const upgrade = (path: string) => raw(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
async function still(): Promise<void> {
  await wait(50);
  expect(crashes.map(String)).toEqual([]);
  expect((await fetch(url("/healthz"))).status).toBe(200);
}
async function socket(): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${app.token}`);
  ws.on("error", () => {});
  await new Promise<void>((ok) => ws.once("open", () => ok()));
  return ws;
}

describe("a device without the key", () => {
  it.each(["//[", "http://[/ws", "http://[/ws/mic-test"])("cannot stop the server with the address %s", async (path) => {
    expect(await upgrade(path)).toMatch(/^HTTP\/1\.1 40[01]/);
    expect(await get(path)).toMatch(/^HTTP\/1\.1 400/);
    await still();
  });

  it("gets a refusal for an address that cannot be decoded", async () => {
    expect(await get("/%zz")).toMatch(/^HTTP\/1\.1 (400|404)/);
    await still();
  });

  it("that hangs up in the middle of a refusal does no harm", async () => {
    for (let i = 0; i < 20; i++) {
      const s = connect(port, "127.0.0.1", () => {
        s.write("GET /ws?token=no HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
        s.resetAndDestroy();
      });
      s.on("error", () => {});
    }
    await wait(100);
    await still();
  });
});

describe("a web page in the browser", () => {
  const page = { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "image" };

  it("cannot open Claude's events or /mcp with a plain picture tag, which carries no Origin", async () => {
    expect(await get("/api/claude/events", page)).toMatch(/^HTTP\/1\.1 403/);
    expect(await get("/mcp", page)).toMatch(/^HTTP\/1\.1 403/);
    expect(await get("/mcp", { ...page, "Sec-Fetch-Site": "same-site" })).toMatch(/^HTTP\/1\.1 403/);
  });

  it("is not told whose computer this is when it comes by a name of its own", async () => {
    const own = await get("/healthz");
    expect(own).toContain("computerName");
    expect(await get("/healthz", { Host: "192.168.1.20:7777" })).toContain("computerName");
    expect(await get("/healthz", { Host: "studio.local:7777" })).toContain("computerName");
    const rebound = await get("/healthz", { Host: "evil.example:7777" });
    expect(rebound).toContain('"ok":true');
    expect(rebound).not.toMatch(/computerName|computerId/);
  });

  it("cannot put LivePad in a frame, and answers are not guessed at or passed on", async () => {
    for (const p of ["/", "/pair", "/healthz", "/api/sessions"]) {
      const h = (await fetch(url(p))).headers;
      expect(h.get("content-security-policy"), p).toContain("frame-ancestors 'none'");
      expect(h.get("x-content-type-options"), p).toBe("nosniff");
      expect(h.get("referrer-policy"), p).toBe("no-referrer");
      expect(h.get("cross-origin-resource-policy"), p).toBe("same-origin");
    }
    expect((await fetch(url("/"))).headers.get("content-security-policy")).toContain("script-src 'self'");
  });
});

describe("a paired client that is broken", () => {
  it("cannot stop the server with a bad frame or a message that is too long", async () => {
    const a = await socket();
    (a as unknown as { _socket: { write(b: Buffer): void } })._socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff]));
    await wait(100);
    const b = await socket();
    b.send("x".repeat(9 * 1024 * 1024));
    await wait(400);
    a.terminate();
    b.terminate();
    await still();
  });

  it("gets 404 for a folder asked for as a picture", async () => {
    const s = app.store.create({ title: "Folder" });
    mkdirSync(join(s.dir, "refs", "inner"), { recursive: true });
    const r = await fetch(url(`/img/${s.id}/refs/inner?token=${app.token}`)).catch(() => undefined);
    expect(r?.status).toBe(404);
    await still();
  });
});

describe("a picture outside the design", () => {
  const secret = () => {
    const c = createCanvas(64, 64);
    const g = c.getContext("2d");
    g.fillStyle = "#ff00aa";
    g.fillRect(0, 0, 64, 64);
    writeFileSync(join(dir, "private.png"), c.toBuffer("image/png"));
  };
  async function pink(png: Buffer): Promise<boolean> {
    const img = await loadImage(png);
    const c = createCanvas(img.width, img.height);
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    const [r, gr, b] = g.getImageData(img.width - 4, img.height - 4, 1, 1).data;
    return r! > 200 && gr! < 60 && b! > 120;
  }

  it("does not come onto a page by its path: not in the state, the export, or what is kept of a round", async () => {
    secret();
    for (const ref of ["../../private.png", "refs/../../../private.png", join(dir, "private.png")]) {
      const s = app.store.create({ title: "Path" });
      const ws = await socket();
      ws.send(JSON.stringify({ v: 1, type: "hello", role: "phone", clientId: "phone", sessionId: s.id, clientMono: 1 }));
      await wait(50);
      s.handle({ v: 1, type: "page.add", page: { id: "pg_evil", aspect: 1, refImage: ref, underlay: { optionId: "op_x", opacity: 1, image: ref } } }, "phone");
      const page = s.state.pages.find((p) => p.id === "pg_evil")!;
      expect(page.refImage).toBeUndefined();
      expect(page.underlay).toBeUndefined();
      s.handle({ v: 1, type: "image.add", image: { id: "im_evil", pageId: "pg_evil", image: ref, x: 500, y: 500, w: 1000, h: 1000, rot: 0, z: 1, t: 1 } }, "phone");
      expect(s.state.images ?? []).toEqual([]);
      expect(await pink(await renderPageImage(s, page, "all", 200))).toBe(false);
      s.handle({ v: 1, type: "page.select", pageId: "pg_evil" }, "phone");
      s.handle({ v: 1, type: "stroke.add", stroke: line(100, 100, 400, 400, Date.now() - 300, Date.now(), { id: "st_evil", pageId: "pg_evil" }) }, "phone");
      const shots = join(s.dir, "snapshots");
      for (let i = 0; i < 40 && !existsSync(shots); i++) await wait(100);
      await wait(100);
      ws.terminate();
      const files = existsSync(shots) ? readdirSync(shots) : [];
      expect(files.length).toBeGreaterThan(0);
      for (const f of files) expect(await pink(readFileSync(join(shots, f)))).toBe(false);
    }
  });

  it("the page's own picture still comes along", () => {
    const s = app.store.create({ title: "Own" });
    mkdirSync(join(s.dir, "refs"), { recursive: true });
    writeFileSync(join(s.dir, "refs", "im_1.png"), "x");
    s.handle({ v: 1, type: "page.add", page: { id: "pg_own", aspect: 1, refImage: "refs/im_1.png" } }, "phone");
    expect(s.state.pages.find((p) => p.id === "pg_own")?.refImage).toBe("refs/im_1.png");
  });
});
