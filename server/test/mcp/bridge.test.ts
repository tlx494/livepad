// The stdio bridge as Claude Code runs it: a separate process spawned over
// stdio, talking to a running LivePad server over HTTP MCP.
import { join } from "node:path";
import { build } from "esbuild";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createApp, stubProviders, type App } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import { line } from "../helpers.js";
import { tempDir } from "../tmp.js";

type Channel = { content: string; meta: Record<string, string> };

let app: App;
let port: number;
const bundle = join(import.meta.dirname, "../../dist/bridge-test-f.mjs");
const clients: Client[] = [];

beforeAll(async () => {
  const dir = tempDir("livepad-b-");
  const cfg = defaultConfig({
    LIVEPAD_DATA_DIR: join(dir, "data"),
    LIVEPAD_CONFIG_DIR: join(dir, "config"),
    LIVEPAD_PORT: "0",
    LIVEPAD_HOST: "127.0.0.1",
    LIVEPAD_WEB_DIST: join(dir, "web"),
    LIVEPAD_CAFFEINATE: "0",
  });
  cfg.stubDelayMs = 10;
  app = createApp(cfg, stubProviders(cfg), () => {});
  port = await app.listen();
  // bundled next to node_modules: ESM resolves packages from the file's own directory
  await build({ entryPoints: [join(import.meta.dirname, "../../src/mcp/stdio.ts")], outfile: bundle, bundle: true, platform: "node", format: "esm", packages: "external", logLevel: "silent" });
});

afterAll(async () => {
  for (const c of clients) await c.close().catch(() => {});
  await app.close();
});

async function bridge(project: string) {
  const client = new Client({ name: "claude-code-sim", version: "1" });
  const channel: Channel[] = [];
  client.fallbackNotificationHandler = async (n) => {
    if (n.method === "notifications/claude/channel") channel.push(n.params as Channel);
  };
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [bundle],
      env: { ...process.env, LIVEPAD_MCP_URL: `http://127.0.0.1:${port}/mcp`, LIVEPAD_PROJECT: project } as Record<string, string>,
      stderr: "pipe",
    }),
  );
  clients.push(client);
  return { client, channel };
}

function phone(sessionId: string): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${app.token}`);
  return new Promise((ok, fail) => {
    ws.once("error", fail);
    ws.once("open", () => {
      ws.send(JSON.stringify({ v: 1, type: "hello", role: "phone", clientId: "phone-b", sessionId, clientMono: 1 }));
      ws.once("message", () => ok(ws)); // state
    });
  });
}

const until = async (f: () => boolean, ms = 5000) => {
  const t0 = Date.now();
  while (!f() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 20));
  return f();
};

describe("stdio bridge", () => {
  it("relays the server's tools, images from livepad_get, and one channel event per Send to the matching project only", async () => {
    const site = await bridge("website");
    const hill = await bridge("market-day");
    expect(site.client.getServerCapabilities()?.experimental).toHaveProperty("claude/channel");
    expect(site.client.getInstructions()).toContain("livepad_say");

    // same tool list as the server's own HTTP endpoint
    const direct = new Client({ name: "direct", version: "1" });
    await direct.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    clients.push(direct);
    const names = (c: Client) => c.listTools().then((r) => r.tools.map((t) => t.name).sort());
    expect(await names(site.client)).toEqual(await names(direct));
    expect(await names(site.client)).toContain("livepad_say");

    const s = app.store.create({ title: "Hero", project: "website" });
    s.handle({ v: 1, type: "stroke.add", stroke: line(400, 100, 600, 140, Date.now() - 500, Date.now(), { pageId: s.state.currentPageId }) }, "c");
    const got = (await site.client.callTool({ name: "livepad_get", arguments: { sessionId: s.id } })) as { content: { type: string; mimeType?: string }[] };
    expect(got.content.filter((c) => c.type === "image").length).toBeGreaterThanOrEqual(2);

    await new Promise((r) => setTimeout(r, 300)); // both bridges hold their event streams
    const ws = await phone(s.id);
    ws.send(JSON.stringify({ v: 1, type: "send", note: "bigger logo" }));
    expect(await until(() => site.channel.length > 0)).toBe(true);
    await new Promise((r) => setTimeout(r, 500)); // nothing else should arrive
    expect(site.channel).toHaveLength(1);
    expect(hill.channel).toHaveLength(0);
    expect(site.channel[0]!.meta).toEqual({ session_id: s.id, project: "website", packet: join(s.dir, "packets", "1") });
    expect(site.channel[0]!.content).toContain("bigger logo");

    // the receipt through the bridge reaches the phone
    const msgs: { type: string; state?: string; text?: string }[] = [];
    ws.on("message", (d) => msgs.push(JSON.parse(String(d))));
    await site.client.callTool({ name: "livepad_say", arguments: { text: "Got it" } });
    expect(await until(() => msgs.some((m) => m.type === "claude" && m.state === "received" && m.text === "Got it"))).toBe(true);
    ws.close();
  }, 30000);
});
