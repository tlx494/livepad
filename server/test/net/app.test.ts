import { statSync } from "node:fs";
import { tempDir } from "../tmp.js";
import { join } from "node:path";
import { build } from "esbuild";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { ServerMessage } from "../../../shared/src/protocol.js";
import { createApp, stubProviders, type App } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import { line } from "../helpers.js";

let app: App;
let port: number;
let cfgDir: string;

beforeAll(async () => {
  const dir = tempDir("livepad-n-");
  cfgDir = join(dir, "config");
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: join(dir, "data"), LIVEPAD_CONFIG_DIR: cfgDir, LIVEPAD_PORT: "0", LIVEPAD_HOST: "127.0.0.1", LIVEPAD_WEB_DIST: join(dir, "web"), LIVEPAD_CAFFEINATE: "0" });
  cfg.scheduler = { minIntervalMs: 200, penIdleMs: 100, maxWaitMs: 8000, lassoWaitMs: 300, speechHoldMs: 300, trivialPoints: 2 };
  cfg.stubDelayMs = 20;
  app = createApp(cfg, stubProviders(cfg), () => {});
  port = await app.listen();
});
afterAll(async () => app.close());

class WsClient {
  ws: WebSocket;
  msgs: ServerMessage[] = [];
  constructor(token: string) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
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
    throw new Error("timeout waiting for message; got " + this.msgs.map((m) => m.type).join(","));
  }
}

describe("HTTP + WebSocket", () => {
  it("creates the token file with mode 600 and serves /pair to loopback with QR and token", async () => {
    expect(statSync(join(cfgDir, "token")).mode & 0o777).toBe(0o600);
    const html = await (await fetch(`http://127.0.0.1:${port}/pair`)).text();
    expect(html.includes(app.token)).toBe(true); // a plain yes or no: a failed match must not print the key
    expect(html.includes("<svg")).toBe(true);
  });

  it("refuses websocket and images without the token", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=wrong`);
    await expect(new Promise((ok, fail) => { ws.on("open", ok); ws.on("error", fail); })).rejects.toThrow();
    expect((await fetch(`http://127.0.0.1:${port}/img/x/refs/a.png`)).status).toBe(401);
    expect((await fetch(`http://127.0.0.1:${port}/api/sessions`)).status).toBe(401);
  });

  it("two clients mirror each other; a round streams options; reconnect gets full state", async () => {
    const { id } = await (await fetch(`http://127.0.0.1:${port}/api/sessions?token=${app.token}`, { method: "POST", body: JSON.stringify({ title: "Mirror" }) })).json() as { id: string };
    const a = new WsClient(app.token);
    const b = new WsClient(app.token);
    await Promise.all([a.open(), b.open()]);
    a.send({ type: "hello", role: "phone", clientId: "phone1", sessionId: id, clientMono: 1 });
    b.send({ type: "hello", role: "web", clientId: "web1", sessionId: id, clientMono: 1 });
    const st = (await a.waitFor((m) => m.type === "state")) as Extract<ServerMessage, { type: "state" }>;
    await a.waitFor((m) => m.type === "clock");
    await b.waitFor((m) => m.type === "state");
    a.send({ type: "ping", clientMono: 42 });
    expect(await a.waitFor((m) => m.type === "pong")).toMatchObject({ clientMono: 42 });

    const stroke = line(100, 100, 400, 400, Date.now(), Date.now() + 300, { id: "st_mirror", pageId: st.state.currentPageId });
    a.send({ type: "stroke.add", stroke });
    const op = await b.waitFor((m) => m.type === "op");
    expect(op).toMatchObject({ by: "phone1", op: { type: "stroke.add", stroke: { id: "st_mirror" } } });

    const ready = (await b.waitFor((m) => m.type === "option.ready")) as Extract<ServerMessage, { type: "option.ready" }>;
    const img = await fetch(`http://127.0.0.1:${port}/img/${id}/${ready.option.image}?token=${app.token}`);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/jpeg");
    expect((await fetch(`http://127.0.0.1:${port}/img/${id}/..%2F..%2Fconfig%2Ftoken?token=${app.token}`)).status).toBe(404);

    a.ws.close();
    const a2 = new WsClient(app.token);
    await a2.open();
    a2.send({ type: "hello", role: "phone", clientId: "phone1", sessionId: id, clientMono: 1 });
    const st2 = (await a2.waitFor((m) => m.type === "state")) as Extract<ServerMessage, { type: "state" }>;
    expect(st2.state.strokes.map((s) => s.id)).toEqual(["st_mirror"]);
    expect(st2.state.rounds.length).toBeGreaterThanOrEqual(1);
    a2.ws.close();
    b.ws.close();
  });

  it("ignores malformed messages and keeps the connection", async () => {
    const a = new WsClient(app.token);
    await a.open();
    a.ws.send("not json");
    a.send({ type: "nope" });
    a.send({ type: "ping", clientMono: 7 });
    expect(await a.waitFor((m) => m.type === "pong")).toMatchObject({ clientMono: 7 });
    a.ws.close();
  });
});

describe("MCP over HTTP and the events stream", () => {
  it("refuses /mcp requests that carry an Origin header", async () => {
    const r = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { origin: "http://evil.example", "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(403);
  });

  it("an HTTP MCP client gets the tools; Send events stream on /api/claude/events", async () => {
    const client = new Client({ name: "t", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    expect((await client.listTools()).tools).toHaveLength(8);
    await client.close();

    const ctrl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/api/claude/events?project=website`, { signal: ctrl.signal });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const reader = res.body!.getReader();
    const s = app.store.create({ title: "SSE send", project: "website" });
    s.handle({ v: 1, type: "send", note: "hero" }, "phone");
    let buf = "";
    const t0 = Date.now();
    while (!buf.includes("event: send") && Date.now() - t0 < 4000) {
      const { value } = await reader.read();
      buf += new TextDecoder().decode(value);
    }
    ctrl.abort();
    const data = JSON.parse(/data: (.*)\n/.exec(buf)![1]!);
    expect(data).toMatchObject({ sessionId: s.id, project: "website", note: "hero" });
    expect(data.packetPath).toContain("/packets/1");
    const evil = await fetch(`http://127.0.0.1:${port}/api/claude/events`, { headers: { origin: "http://evil.example" } });
    expect(evil.status).toBe(403);
  });

  it("the stdio bridge relays tools and only its project's channel events", async () => {
    // bundle next to node_modules (ESM resolves packages from the file's own directory)
    const out = join(import.meta.dirname, "../../dist");
    await build({ entryPoints: [join(import.meta.dirname, "../../src/mcp/stdio.ts")], outfile: join(out, "bridge-test.mjs"), bundle: true, platform: "node", format: "esm", packages: "external", logLevel: "silent" });
    const client = new Client({ name: "claude-code-sim", version: "1" });
    const events: { meta: Record<string, string> }[] = [];
    client.fallbackNotificationHandler = async (n) => {
      if (n.method === "notifications/claude/channel") events.push(n.params as never);
    };
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [join(out, "bridge-test.mjs")],
        env: { ...process.env, LIVEPAD_MCP_URL: `http://127.0.0.1:${port}/mcp`, LIVEPAD_PROJECT: "market-day" } as Record<string, string>,
        stderr: "pipe",
      }),
    );
    expect(client.getServerCapabilities()?.experimental).toHaveProperty("claude/channel");
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("livepad_wait");
    const s = app.store.create({ title: "Bridge send", project: "market-day" });
    const r = (await client.callTool({ name: "livepad_get", arguments: { sessionId: s.id } })) as { content: { type: string }[] };
    expect(r.content.some((c) => c.type === "image")).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    s.handle({ v: 1, type: "send", note: "bridge" }, "phone");
    const t0 = Date.now();
    while (!events.some((e) => e.meta.session_id === s.id) && Date.now() - t0 < 4000) await new Promise((r) => setTimeout(r, 20));
    expect(events.filter((e) => e.meta.session_id === s.id)).toHaveLength(1);
    expect(events[events.length - 1]!.meta.project).toBe("market-day");
    await client.close();
  }, 20000);
});
