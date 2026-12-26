import { readFileSync, writeFileSync } from "node:fs";
import { tempDir } from "../tmp.js";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import type { ClientMessage, ServerMessage } from "../../../shared/src/protocol.js";
import { defaultConfig } from "../../src/config.js";
import { BudgetGuard } from "../../src/live/budget.js";
import { RoundRunner } from "../../src/live/rounds.js";
import { LivepadMcp } from "../../src/mcp/server.js";
import { StubDirector, StubImageGen } from "../../src/providers/stub.js";
import { SessionStore } from "../../src/session/store.js";
import { line, said } from "../helpers.js";

type Result = { content: { type: string; text?: string; data?: string; mimeType?: string }[] };

async function connectClient(mcp: LivepadMcp, project?: string) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcp.build(project).connect(a);
  const client = new Client({ name: "bridge-" + (project ?? "any"), version: "1" });
  const channel: { content: string; meta: Record<string, string> }[] = [];
  client.fallbackNotificationHandler = async (n) => {
    if (n.method === "notifications/claude/channel") channel.push(n.params as never);
  };
  await client.connect(b);
  return { client, channel };
}

async function setup(over: Partial<ReturnType<typeof defaultConfig>["mcp"]> = {}) {
  const dir = tempDir("livepad-m-");
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: dir });
  cfg.mcp = { ...cfg.mcp, ...over };
  const store = new SessionStore(dir);
  const budget = new BudgetGuard({ sessionAud: 3, dayAud: 8 }, join(dir, "b.json"), () => "d");
  const runner = new RoundRunner(cfg, new StubDirector(), new StubImageGen(5), budget);
  const mcp = new LivepadMcp(cfg, store, runner);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcp.build().connect(a);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  const call = (name: string, args: Record<string, unknown> = {}, opts = {}) =>
    client.callTool({ name, arguments: args }, undefined, opts) as Promise<Result>;
  return { dir, cfg, store, runner, mcp, client, call };
}

function png(color: string, w = 64, h = 48) {
  const c = createCanvas(w, h);
  const x = c.getContext("2d");
  x.fillStyle = color;
  x.fillRect(0, 0, w, h);
  return c.toBuffer("image/png");
}

describe("LivePad MCP", () => {
  it("instructions and tool descriptions say computer, not Mac (the server runs on Windows and Linux too)", async () => {
    const { client } = await setup();
    const listed = JSON.stringify((await client.listTools()).tools);
    expect(client.getInstructions()).not.toMatch(/\bMac\b/);
    expect(listed).not.toMatch(/\bMac\b/);
  });

  it("declares claude/channel (for the stdio bridge) and lists the seven tools", async () => {
    const { client } = await setup();
    expect(client.getServerCapabilities()?.experimental).toHaveProperty("claude/channel");
    expect(client.getInstructions()).toContain("livepad_get");
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual([
      "livepad_get",
      "livepad_new_session",
      "livepad_push_option",
      "livepad_push_reference",
      "livepad_say",
      "livepad_sessions",
      "livepad_set_name",
      "livepad_wait",
    ]);
  });

  it("livepad_set_name stores a look and a picture by file path; the names route store sees both", async () => {
    const { call, dir, cfg } = await setup();
    const img = join(dir, "mara.png");
    writeFileSync(img, png("#c0502a"));
    const r = await call("livepad_set_name", { project: "demo", name: "Mara", looks: "a red fox with one white ear", imagePath: img });
    expect(r.content[0]!.text).toContain('Name "Mara" in demo: looks: a red fox with one white ear; picture');
    const { namesFor } = await import("../../src/names/store.js");
    expect(namesFor(cfg).list("demo")).toEqual([{ name: "Mara", looks: "a red fox with one white ear", image: "names/mara.png" }]);
    expect(readFileSync(namesFor(cfg).imagePath("demo", "Mara")!).subarray(1, 4).toString()).toBe("PNG");
    const bad = await call("livepad_set_name", { project: "demo", name: "X", imagePath: "relative.png" });
    expect((bad as { isError?: boolean }).isError).toBe(true);
  });

  it("new_session + sessions + get returns a packet with images and the timed transcript", async () => {
    const { call, store, runner } = await setup();
    const r = await call("livepad_new_session", { title: "Juggling Woman", project: "market-day" });
    const id = /ses_[a-z0-9]+/.exec(r.content[0]!.text!)![0];
    const list = JSON.parse((await call("livepad_sessions")).content[0]!.text!);
    expect(list[0]).toMatchObject({ id, title: "Juggling Woman", project: "market-day" });

    const s = store.get(id)!;
    const pageId = s.state.currentPageId;
    const now = Date.now();
    s.handle({ v: 1, type: "stroke.add", stroke: line(450, 350, 550, 350, now, now + 400, { id: "smile", pageId }) } as ClientMessage, "c");
    s.record({ v: 1, type: "transcript.final", segment: said("seg", "a big toothy grin", now + 900) });
    await runner.live(s);

    const p = await call("livepad_get", { sessionId: id });
    const text = p.content[0]!.text!;
    expect(text).toContain('"a big toothy grin"');
    expect(text).toContain("speech+pen");
    const imgs = p.content.filter((c) => c.type === "image");
    expect(imgs.length).toBeGreaterThanOrEqual(2);
    expect(imgs.length).toBeLessThanOrEqual(3);
    expect(imgs[0]!.mimeType).toBe("image/png");
    expect(Buffer.from(imgs[0]!.data!, "base64").subarray(1, 4).toString()).toBe("PNG");
  });

  it("push_reference adds a page with the image's aspect; clients decide when to switch", async () => {
    const { call, store, dir } = await setup();
    const s = store.create({ title: "t" });
    const out: ServerMessage[] = [];
    s.on("broadcast", (m: ServerMessage) => out.push(m));
    const path = join(dir, "ref.png");
    writeFileSync(path, png("#123456", 200, 100));
    await call("livepad_push_reference", { sessionId: s.id, path, title: "Front view" });
    expect(out.map((m) => m.type)).toContain("ref.pushed");
    const page = s.state.pages[1]!;
    expect(page.title).toBe("Front view");
    expect(s.state.currentPageId).toBe(s.state.pages[0]!.id);
    expect(page.aspect).toBe(2);
    expect(page.refImage).toMatch(/^refs\/ref_.*\.png$/);
  });

  it("push_option appends a claude option by file path; base64 and relative paths are refused", async () => {
    const { call, store, dir } = await setup();
    const s = store.create({ title: "t", project: "website" });
    const path = join(dir, "opt.png");
    writeFileSync(path, png("#00AA00"));
    await call("livepad_push_option", { project: "website", path, note: "re-render" });
    const o = s.state.rounds[0]!.options[0]!;
    expect(o).toMatchObject({ source: "claude", status: "ready", prompt: "re-render", slot: 0 });
    const bad = (await call("livepad_push_option", { path: "opt.png" })) as Result & { isError?: boolean };
    expect(bad.isError).toBe(true);
    const b64 = (await call("livepad_push_option", { base64: "AAAA" })) as Result & { isError?: boolean };
    expect(b64.isError).toBe(true);
  });

  it("Send writes a packet, emits an event routed by project, and resolves a waiting livepad_wait", async () => {
    const { call, store, mcp } = await setup();
    const site: string[] = [];
    const hill: string[] = [];
    mcp.subscribe("website", (e) => site.push(e.sessionId));
    mcp.subscribe("market-day", (e) => hill.push(e.sessionId));
    const s = store.create({ title: "Website hero", project: "website" });
    const waiting = call("livepad_wait", { sessionId: s.id });
    await new Promise((r) => setTimeout(r, 30));
    s.handle({ v: 1, type: "send", note: "like this" } as ClientMessage, "phone");
    const res = await waiting;
    expect(res.content[0]!.text).toContain("Note with Send: like this");
    expect(res.content.some((c) => c.type === "image")).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    expect(site).toEqual([s.id]);
    expect(hill).toEqual([]);
    const ev = mcp.lastEvents.at(-1)!;
    expect(ev).toMatchObject({ sessionId: s.id, project: "website", note: "like this" });
    expect(ev.packetPath).toBe(join(s.dir, "packets", "1"));
    expect(readFileSync(join(ev.packetPath, "packet.md"), "utf8")).toContain("like this");
    expect(s.state.claude?.state).toBe("received"); // the wait picked it up
    // a project nobody subscribed to goes to every subscriber
    const other = store.create({ title: "x", project: "lamp-proj" });
    other.handle({ v: 1, type: "send" } as ClientMessage, "phone");
    await new Promise((r) => setTimeout(r, 1500));
    expect(site).toContain(other.id);
    expect(hill).toContain(other.id);
  });

  it("channel events go to MCP sessions of the session's project, or to all when none match", async () => {
    const { store, mcp } = await setup();
    const site = await connectClient(mcp, "website");
    const hill = await connectClient(mcp, "market-day");
    const s = store.create({ title: "Hero", project: "website" });
    s.handle({ v: 1, type: "send", note: "bigger" } as ClientMessage, "phone");
    await new Promise((r) => setTimeout(r, 300));
    expect(site.channel).toHaveLength(1);
    expect(hill.channel).toHaveLength(0);
    expect(site.channel[0]!.meta).toMatchObject({ session_id: s.id, project: "website", packet: join(s.dir, "packets", "1") });
    expect(site.channel[0]!.content).toContain("Note: bigger");
    expect(site.channel[0]!.content).toContain("packet.md");
    const other = store.create({ title: "x", project: "lamp-proj" });
    other.handle({ v: 1, type: "send" } as ClientMessage, "phone");
    await new Promise((r) => setTimeout(r, 300));
    expect(site.channel).toHaveLength(2);
    expect(hill.channel).toHaveLength(1);
  });

  it("push_reference with a project that has no session creates one", async () => {
    const { call, store, dir } = await setup();
    const path = join(dir, "r.png");
    writeFileSync(path, png("#445566", 100, 100));
    await call("livepad_push_reference", { path, project: "market-day", title: "Gardener, side" });
    const s = store.list().find((x) => x.project === "market-day")!;
    expect(store.get(s.id)!.state.pages.some((p) => p.title === "Gardener, side")).toBe(true);
  });

  it("a Send nobody was waiting for is returned by the next livepad_wait at once", async () => {
    const { call, store } = await setup();
    const s = store.create({ title: "t" });
    s.handle({ v: 1, type: "send" } as ClientMessage, "phone");
    const res = await call("livepad_wait", {});
    expect(res.content[0]!.text).toContain(s.id);
  });

  it("livepad_wait sends progress notifications and times out", async () => {
    const { call, store } = await setup({ waitProgressMs: 40 });
    const s = store.create({ title: "t" });
    const progress: number[] = [];
    const res = await call("livepad_wait", { sessionId: s.id, timeoutS: 1 }, { onprogress: (p: { progress: number }) => progress.push(p.progress), timeout: 5000 });
    expect(res.content[0]!.text).toContain("No send within 1 s");
    expect(progress.length).toBeGreaterThanOrEqual(10);
  });

  it("livepad_wait until=change returns on the next change", async () => {
    const { call, store } = await setup();
    const s = store.create({ title: "t" });
    const waiting = call("livepad_wait", { sessionId: s.id, until: "change" });
    await new Promise((r) => setTimeout(r, 30));
    s.handle({ v: 1, type: "stroke.add", stroke: line(0, 0, 100, 100, 0, 100, { pageId: s.state.currentPageId }) } as ClientMessage, "c");
    const res = await waiting;
    expect(res.content[0]!.text).toContain("1 new stroke");
  });
});
