import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import type { ClientMessage, ServerMessage } from "../../../shared/src/protocol.js";
import { defaultConfig } from "../../src/config.js";
import { BudgetGuard } from "../../src/live/budget.js";
import { RoundRunner } from "../../src/live/rounds.js";
import { LivepadMcp } from "../../src/mcp/server.js";
import { StubDirector, StubImageGen } from "../../src/providers/stub.js";
import type { Session } from "../../src/session/session.js";
import { SessionStore } from "../../src/session/store.js";
import { line, said } from "../helpers.js";
import { tempDir } from "../tmp.js";

type Result = { content: { type: string; text?: string; data?: string; mimeType?: string }[]; isError?: boolean };

function png(color: string, w: number, h: number) {
  const c = createCanvas(w, h);
  const x = c.getContext("2d");
  x.fillStyle = color;
  x.fillRect(0, 0, w, h);
  x.fillStyle = "#FFFFFF";
  x.fillRect(w * 0.4, h * 0.1, w * 0.2, h * 0.05);
  return c.toBuffer("image/png");
}

async function setup(project?: string) {
  const dir = tempDir("livepad-p-");
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: dir });
  const store = new SessionStore(dir);
  const budget = new BudgetGuard({ sessionAud: 3, dayAud: 8 }, join(dir, "b.json"), () => "d");
  const runner = new RoundRunner(cfg, new StubDirector(), new StubImageGen(5), budget);
  const mcp = new LivepadMcp(cfg, store, runner);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcp.build(project).connect(a);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args }) as Promise<Result>;
  return { dir, cfg, store, runner, mcp, client, call };
}

/** A session whose current page is a tall "screenshot" reference with a small circle of marks near the top. */
async function tallRefSession(ctx: Awaited<ReturnType<typeof setup>>) {
  const { call, store, dir } = ctx;
  const ref = join(dir, "shot.png");
  writeFileSync(ref, png("#334455", 1440, 4000));
  await call("livepad_push_reference", { path: ref, project: "website", title: "Home, 1440" });
  const s = store.get(store.list().find((x) => x.project === "website")!.id)!;
  const page = s.state.pages.find((p) => p.title === "Home, 1440")!;
  s.handle({ v: 1, type: "page.select", pageId: page.id } as ClientMessage, "c");
  return { s, pageId: page.id };
}

const sendAndWait = async (mcp: LivepadMcp, s: Session, note?: string) => {
  const before = mcp.lastEvents.length;
  s.handle({ v: 1, type: "send", ...(note ? { note } : {}) } as ClientMessage, "phone");
  for (let i = 0; i < 200 && mcp.lastEvents.length === before; i++) await new Promise((r) => setTimeout(r, 10));
  return mcp.lastEvents.at(-1)!;
};

describe("packets on disk", () => {
  it("Send writes packet.md, a cropped markup.png, clean.png and page.png; small marks on a tall page are cropped", async () => {
    const ctx = await setup();
    const { s, pageId } = await tallRefSession(ctx);
    const now = Date.now();
    s.handle({ v: 1, type: "stroke.add", stroke: line(400, 120, 600, 120, now - 3000, now - 2500, { id: "u1", pageId }) } as ClientMessage, "c");
    s.handle({ v: 1, type: "stroke.add", stroke: line(400, 140, 600, 140, now - 2400, now - 2000, { id: "u2", pageId }) } as ClientMessage, "c");
    s.record({ v: 1, type: "transcript.final", segment: said("seg1", "make the logo bigger", now - 2600) });
    const ev = await sendAndWait(ctx.mcp, s, "logo");
    const dir = ev.packetPath;
    expect(dir).toBe(join(s.dir, "packets", "1"));
    for (const f of ["packet.md", "markup.png", "clean.png", "page.png", "meta.json"]) expect(existsSync(join(dir, f)), f).toBe(true);
    expect(existsSync(join(dir, "target.png"))).toBe(false);

    const md = readFileSync(join(dir, "packet.md"), "utf8");
    expect(md).toContain("Project: website");
    expect(md).toContain('"Home, 1440"');
    expect(md).toContain("Note with Send: logo");
    expect(md).toContain('"make the logo bigger"');
    expect(md).toMatch(/s before Send/);
    expect(md).toContain("markup.png");
    expect(md).toContain(join(dir, "page.png"));

    const markup = await loadImage(readFileSync(join(dir, "markup.png")));
    const page = await loadImage(readFileSync(join(dir, "page.png")));
    // page: 1000 x 2778 units -> 1092 px long side
    expect(Math.max(page.width, page.height)).toBe(1092);
    // the crop holds the marks (a 200 x 20 band above the logo) and the logo they point at, and is bigger than that area in page.png
    expect(markup.width).toBeGreaterThan(page.width * 0.3);
    expect(markup.width * markup.height).toBeLessThanOrEqual(1_150_000);
    const clean = await loadImage(readFileSync(join(dir, "clean.png")));
    expect([clean.width, clean.height]).toEqual([markup.width, markup.height]);
    const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
    expect(meta).toMatchObject({ n: 1, sessionId: s.id, pageId });
    expect(meta.crop).not.toBeNull();
    // the logo spans page units x 400-600, y 278-417 (screenshot 1440 x 4000 shown 1000 wide)
    expect(meta.crop.y).toBeLessThanOrEqual(120);
    expect(meta.crop.y + meta.crop.h).toBeGreaterThanOrEqual(415);
  });

  it("markup shows only strokes since the pick; target.png is the picked option; transcript starts after the previous Send", async () => {
    const ctx = await setup();
    const { store, runner, mcp, call, dir: tmp } = ctx;
    const s = store.create({ title: "Figure", project: "market-day" });
    const pageId = s.state.currentPageId;
    const t = Date.now() - 20000;
    s.handle({ v: 1, type: "stroke.add", stroke: line(300, 300, 700, 900, t, t + 500, { id: "body", pageId }) } as ClientMessage, "c");
    s.record({ v: 1, type: "transcript.final", segment: said("old", "a tall thin woman", t + 100) });
    await runner.live(s);
    for (let i = 0; i < 100 && !s.state.rounds.at(-1)?.options.every((o) => o.status === "ready"); i++) await new Promise((r) => setTimeout(r, 20));
    await sendAndWait(mcp, s);
    const opt = s.state.rounds.at(-1)!.options[0]!;
    s.handle({ v: 1, type: "option.pick", optionId: opt.id } as ClientMessage, "c");
    const t2 = Date.now();
    s.handle({ v: 1, type: "stroke.add", stroke: line(450, 350, 520, 360, t2, t2 + 300, { id: "smile", pageId }) } as ClientMessage, "c");
    s.record({ v: 1, type: "transcript.final", segment: said("new", "a big toothy grin", t2 + 50) });
    const ev = await sendAndWait(mcp, s);
    expect(ev.packetPath).toBe(join(s.dir, "packets", "2"));
    const md = readFileSync(join(ev.packetPath, "packet.md"), "utf8");
    expect(md).toContain('"a big toothy grin"');
    const saidPart = md.slice(md.indexOf("## What he said"), md.indexOf("## Intents"));
    expect(saidPart).toContain('"a big toothy grin"');
    expect(saidPart).not.toContain("a tall thin woman");
    expect(md).toContain("1 new stroke");
    expect(existsSync(join(ev.packetPath, "target.png"))).toBe(true);

    // livepad_get returns this packet: text, markup + clean + target, absolute paths; flips the status to received
    const out: ServerMessage[] = [];
    s.on("broadcast", (m: ServerMessage) => out.push(m));
    const r = await call("livepad_get", { sessionId: s.id });
    expect(r.content[0]!.text).toContain(join(ev.packetPath, "markup.png"));
    expect(r.content[0]!.text).toContain(join(ev.packetPath, "target.png"));
    const imgs = r.content.filter((c) => c.type === "image");
    expect(imgs).toHaveLength(3);
    expect(s.state.claude?.state).toBe("received");
    expect(out.some((m) => m.type === "claude" && m.state === "received")).toBe(true);
    void tmp;
  });

  it("livepad_get with no open Send renders a fresh packet into current/", async () => {
    const { call, store } = await setup();
    const s = store.create({ title: "t" });
    s.handle({ v: 1, type: "stroke.add", stroke: line(0, 0, 900, 900, 0, 100, { pageId: s.state.currentPageId }) } as ClientMessage, "c");
    const r = await call("livepad_get", { sessionId: s.id });
    expect(r.content[0]!.text).toContain(join(s.dir, "current", "packet.md"));
    expect(r.content[0]!.text).toContain("not sent");
    expect(existsSync(join(s.dir, "current", "markup.png"))).toBe(true);
    expect(s.state.claude).toBeUndefined();
  });

  it("livepad_wait returns the Send's packet from disk", async () => {
    const { call, store } = await setup();
    const s = store.create({ title: "t" });
    const waiting = call("livepad_wait", { sessionId: s.id });
    await new Promise((r) => setTimeout(r, 30));
    s.handle({ v: 1, type: "send", note: "now" } as ClientMessage, "phone");
    const r = await waiting;
    expect(r.content[0]!.text).toContain(join(s.dir, "packets", "1", "packet.md"));
    expect(r.content[0]!.text).toContain("Note with Send: now");
  });
});

describe("livepad_say and the receipt", () => {
  it("say shows Claude's line on the clients: received, then done; a push also answers the Send", async () => {
    const { call, store, mcp, dir } = await setup("website");
    const s = store.create({ title: "Hero", project: "website" });
    store.create({ title: "Other", project: "lamp-proj" }); // newer, other project
    const out: ServerMessage[] = [];
    s.on("broadcast", (m: ServerMessage) => out.push(m));
    await sendAndWait(mcp, s);
    expect(s.state.claude?.state).toBe("sent");

    await call("livepad_say", { text: "Got it, making the logo bigger" }); // no sessionId: the open Send of this project
    expect(s.state.claude).toMatchObject({ state: "received", text: "Got it, making the logo bigger" });
    expect(out.at(-1)).toMatchObject({ type: "claude", state: "received", text: "Got it, making the logo bigger" });

    await call("livepad_say", { sessionId: s.id, text: "Done: v2 is on a new page", done: true });
    expect(s.state.claude).toMatchObject({ state: "done", text: "Done: v2 is on a new page" });

    await sendAndWait(mcp, s);
    expect(s.state.claude?.state).toBe("sent");
    const path = join(dir, "v2.png");
    writeFileSync(path, png("#00AA00", 200, 100));
    await call("livepad_push_option", { sessionId: s.id, path });
    expect(s.state.claude?.state).toBe("done");
  });

  it("instructions and the channel text tell Claude to send a receipt with livepad_say first", async () => {
    const { client, store, mcp } = await setup("website");
    expect(client.getInstructions()).toMatch(/livepad_say[^.]*receipt|receipt[^.]*livepad_say/);
    const channel: { content: string }[] = [];
    client.fallbackNotificationHandler = async (n) => {
      if (n.method === "notifications/claude/channel") channel.push(n.params as never);
    };
    const s = store.create({ title: "Hero", project: "website" });
    await sendAndWait(mcp, s, "bigger");
    await new Promise((r) => setTimeout(r, 50));
    expect(channel[0]!.content).toContain("livepad_say");
    expect(channel[0]!.content).toContain(join(s.dir, "packets", "1", "packet.md"));
  });
});
