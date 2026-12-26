// SessionState.agentConnected: a Claude Code session that connects, says goodbye, or is killed.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { build } from "esbuild";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { createApp, stubProviders, type App } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import { AGENT_GRACE_MS, AgentPresence } from "../../src/mcp/presence.js";
import { tempDir } from "../tmp.js";

describe("AgentPresence", () => {
  it("counts a session while a request is open and for the grace after the last one", () => {
    vi.useFakeTimers();
    try {
      const p = new AgentPresence();
      const seen: boolean[] = [];
      p.onChange = (on) => seen.push(on);
      expect(p.connected).toBe(false);
      const stream = p.enter("a");
      const call = p.enter("a");
      call();
      vi.advanceTimersByTime(10 * 60_000); // the event stream is still open
      expect(p.connected).toBe(true);
      stream();
      stream(); // a socket that closes twice counts once
      vi.advanceTimersByTime(AGENT_GRACE_MS - 1);
      expect(p.connected).toBe(true);
      vi.advanceTimersByTime(1);
      expect(p.connected).toBe(false);
      expect(seen).toEqual([true, false]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("pings 15 s apart keep it, and one session's end leaves the other", () => {
    vi.useFakeTimers();
    try {
      const p = new AgentPresence();
      for (let i = 0; i < 8; i++) {
        p.enter("a")();
        vi.advanceTimersByTime(15_000);
        expect(p.connected).toBe(true);
      }
      p.enter("b");
      p.end("a");
      expect(p.connected).toBe(true);
      p.end("b");
      expect(p.connected).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

const GRACE = 600;
let app: App;
let port: number;
let ws: WebSocket;
/** agentConnected of every `state` the browser got, in order */
const states: (boolean | undefined)[] = [];
const last = () => states[states.length - 1];
const until = async (f: () => boolean, ms = 8000) => {
  const t0 = Date.now();
  while (!f() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 20));
  return f();
};

beforeAll(async () => {
  const dir = tempDir("livepad-w-");
  const cfg = defaultConfig({
    LIVEPAD_DATA_DIR: join(dir, "data"),
    LIVEPAD_CONFIG_DIR: join(dir, "config"),
    LIVEPAD_PORT: "0",
    LIVEPAD_HOST: "127.0.0.1",
    LIVEPAD_WEB_DIST: join(dir, "web"),
    LIVEPAD_CAFFEINATE: "0",
  });
  app = createApp(cfg, stubProviders(cfg), () => {}, undefined, { agentGraceMs: GRACE });
  port = await app.listen();
  ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${app.token}`);
  ws.on("message", (d) => {
    const m = JSON.parse(String(d)) as { type: string; state?: { agentConnected?: boolean } };
    if (m.type === "state") states.push(m.state?.agentConnected);
  });
  await new Promise((ok) => ws.once("open", ok));
  ws.send(JSON.stringify({ v: 1, type: "hello", role: "web", clientId: "web-w", clientMono: 1 }));
  await until(() => states.length > 0);
});

afterAll(async () => {
  ws.close();
  await app.close();
});

async function session() {
  const client = new Client({ name: "claude-code-sim", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
  await client.connect(transport);
  return { client, transport };
}

describe("agentConnected in state", () => {
  it("is false with nobody, true once a session connects, and stays true while it is idle", async () => {
    expect(states).toEqual([false]);
    const { client, transport } = await session();
    expect(await until(() => last() === true)).toBe(true);
    await new Promise((r) => setTimeout(r, GRACE * 2));
    expect(last()).toBe(true);
    // a clean goodbye is not waited for
    const t0 = Date.now();
    await transport.terminateSession();
    expect(await until(() => last() === false)).toBe(true);
    expect(Date.now() - t0).toBeLessThan(GRACE);
    await client.close();
  });

  it("goes false after a session that only drops its connections", async () => {
    const { client } = await session();
    expect(await until(() => last() === true)).toBe(true);
    await client.close(); // no DELETE: the server keeps the MCP session
    expect(await until(() => last() === false, GRACE * 5)).toBe(true);
  });

  it("goes false after the stdio bridge is killed, though its MCP server object stays", async () => {
    const bundle = join(import.meta.dirname, "../../dist/bridge-test-w.mjs");
    await build({ entryPoints: [join(import.meta.dirname, "../../src/mcp/stdio.ts")], outfile: bundle, bundle: true, platform: "node", format: "esm", packages: "external", logLevel: "silent" });
    const child = spawn(process.execPath, [bundle], { env: { ...process.env, LIVEPAD_MCP_URL: `http://127.0.0.1:${port}/mcp`, LIVEPAD_PROJECT: "website" }, stdio: ["pipe", "ignore", "ignore"] });
    expect(await until(() => last() === true)).toBe(true);
    await new Promise((r) => setTimeout(r, GRACE * 2));
    expect(last()).toBe(true); // its event stream is open
    child.kill("SIGKILL");
    expect(await until(() => last() === false, GRACE * 5)).toBe(true);
    expect((app.mcp as unknown as { servers: Map<unknown, unknown> }).servers.size).toBeGreaterThan(0);
  }, 20000);

  it("counts a listener on /api/claude/events", async () => {
    const ctrl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/api/claude/events`, { signal: ctrl.signal });
    expect(res.ok).toBe(true);
    expect(await until(() => last() === true)).toBe(true);
    ctrl.abort();
    expect(await until(() => last() === false, GRACE * 5)).toBe(true);
  });
});
