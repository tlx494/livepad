import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ClientMessage, ServerMessage } from "../../../shared/src/protocol.js";
import { setPages } from "../../../shared/src/review.js";
import { createApp, stubProviders, type App } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import type { FeedbackPacket } from "../../src/review/packet.js";
import type { ReviewSet } from "../../src/review/sets.js";
import type { Session } from "../../src/session/session.js";
import { tempDir } from "../tmp.js";

const PAUSE = 60;
let app: App;
let dir: string;
let base: string;
let set: ReviewSet;
let s: Session;
let heard: ServerMessage[];

function start(): Promise<void> {
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: join(dir, "data"), LIVEPAD_CONFIG_DIR: join(dir, "config"), LIVEPAD_HOST: "127.0.0.1", LIVEPAD_WEB_DIST: join(dir, "web"), LIVEPAD_CAFFEINATE: "0" });
  cfg.port = 0;
  cfg.reviewPauseMs = PAUSE;
  app = createApp(cfg, stubProviders(cfg), () => {}, async () => false);
  return app.listen().then((port) => void (base = `http://127.0.0.1:${port}`));
}

beforeEach(async () => {
  dir = tempDir("livepad-feedback-");
  await start();
  set = ((await (await post("/api/local/show", { project: "Market Day", title: "Bakery kitchen", pictures: [{ path: picture("dusk.png") }, { path: picture("noon.png") }] })).json()) as { set: ReviewSet }).set;
  open();
});
afterEach(async () => app.close());

function open(): void {
  s = app.store.get(set.sessionId)!;
  heard = [];
  s.on("broadcast", (m: ServerMessage) => heard.push(m));
}
const post = (path: string, body: unknown) => fetch(base + path, { method: "POST", headers: { "x-livepad-local": "1", "content-type": "application/json" }, body: JSON.stringify(body) });
function picture(name: string, w = 640, h = 360): string {
  const c = createCanvas(w, h);
  const g = c.getContext("2d");
  g.fillStyle = "#336699";
  g.fillRect(0, 0, w, h);
  writeFileSync(join(dir, name), c.toBuffer("image/png"));
  return join(dir, name);
}
const stream = () => readFileSync(join(dir, "data/feedback/stream.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
const lines = () => stream().filter((l) => l.event === "feedback");
const packet = (line: Record<string, unknown>) => JSON.parse(readFileSync(line.packet as string, "utf8")) as FeedbackPacket;
const rest = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(n: number) {
  for (let i = 0; i < 400 && lines().length < n; i++) await rest(10);
  expect(lines()).toHaveLength(n);
  return lines().at(-1)!;
}
const page = (n: number) => set.pictures[n - 1]!.pageId;
const say = (m: Record<string, unknown>) => s.handle({ v: 1, ...m } as unknown as ClientMessage, "ph");
let count = 0;
function draw(n: number, id = `st_${++count}`) {
  const t = Date.now();
  say({ type: "stroke.add", stroke: { id, pageId: page(n), tool: "pen", color: "#DC2626", width: 4, points: [{ x: 100, y: 100, p: 0.5, t }, { x: 220, y: 180, p: 0.5, t: t + 5 }] } });
  return id;
}
function speak(n: number, text: string, id = `seg_${++count}`) {
  say({ type: "page.select", pageId: page(n) });
  const t = Date.now();
  s.record({ v: 1, type: "transcript.final", segment: { id, text, final: true, words: [], t0: t, t1: t + 1 } });
  return id;
}

describe("feedback goes out by itself", () => {
  it("writes the pictures, the words and one line when he pauses", async () => {
    draw(2);
    speak(2, "Lower the lamp");
    const line = await until(1);
    expect(line).toMatchObject({ v: 1, event: "feedback", id: `${set.id}.2`, version: 1, project: "Market Day", title: "Bakery kitchen", n: 2, of: 2, answered: 1, picture: "Noon", source: join(dir, "noon.png"), verdict: "change", text: "Lower the lamp", marks: 1, withdrawn: false });
    expect(line.dir).toBe(join(dir, "data/feedback/market-day", set.id, "2/v1"));
    const p = packet(line);
    expect(p.words).toMatchObject([{ text: "Lower the lamp" }]);
    expect(p.marks[0]!.n).toBe(1);
    expect(p.marks[0]!.box.every((x) => x >= 0 && x <= 1)).toBe(true);
    const [marked, clean] = [readFileSync(p.files.marked), readFileSync(p.files.clean)];
    expect(marked.equals(clean)).toBe(false);
    const [a, b] = [await loadImage(marked), await loadImage(clean)];
    expect([a.width, a.height]).toEqual([b.width, b.height]);
    expect(existsSync(p.files.close!)).toBe(true);
    expect(readFileSync(p.files.text, "utf8")).toContain('"Lower the lamp"');
  });

  it("holds off while he goes on, and says that it is coming", async () => {
    draw(1);
    await rest(PAUSE / 2);
    draw(1);
    await rest(PAUSE / 2);
    expect(lines()).toHaveLength(0);
    expect(s.state.pages[0]!.review!.pending).toBe(true);
    expect((packet(await until(1))).version).toBe(1);
    await rest(20);
    expect(s.state.pages[0]!.review).toMatchObject({ saved: { version: 1 } });
    expect(s.state.pages[0]!.review!.pending).toBeFalsy();
    // every client hears of the line before it hears that it is on its way
    expect(heard.findIndex((m) => m.type === "op")).toBeLessThan(heard.findIndex((m) => m.type === "review"));
  });

  it("a later change is a new version of the same packet, with everything in it", async () => {
    speak(1, "Too dark");
    await until(1);
    await rest(20);
    draw(1);
    const line = await until(2);
    expect(line).toMatchObject({ id: `${set.id}.1`, version: 2, text: "Too dark", marks: 1, verdict: "change" });
    expect(existsSync(join(dir, "data/feedback/market-day", set.id, "1/v1/marked.png"))).toBe(true);
  });

  it("corrected words go out again", async () => {
    const id = speak(1, "Lower the lamb");
    await until(1);
    await rest(20);
    say({ type: "transcript.edit", segmentId: id, text: "Lower the lamp" });
    expect(packet(await until(2)).words).toMatchObject([{ text: "Lower the lamp", corrected: true }]);
  });

  it("a tap alone is feedback, and a line drawn and undone is none", async () => {
    say({ type: "review.verdict", pageId: page(1), verdict: "good", t: Date.now() });
    expect(await until(1)).toMatchObject({ verdict: "good", marks: 0, text: "" });
    const id = draw(2);
    say({ type: "stroke.erase", ids: [id] });
    await rest(PAUSE * 3);
    expect(lines()).toHaveLength(1);
    expect(s.state.pages[1]!.review!.pending).toBeFalsy();
  });

  it("taking everything back is told too", async () => {
    const id = draw(1);
    await until(1);
    await rest(20);
    say({ type: "stroke.erase", ids: [id] });
    const line = await until(2);
    expect(line).toMatchObject({ withdrawn: true, verdict: null, marks: 0 });
    expect(readFileSync((line.files as { text: string }).text, "utf8")).toContain("took everything back");
  });

  it("a page he adds joins the set", async () => {
    say({ type: "page.add", page: { id: "pg_mine", aspect: 1 } });
    await rest(20);
    expect(setPages(s.state, set.id).map((p) => p.review!.n)).toEqual([1, 2, 3]);
    say({ type: "stroke.add", stroke: { id: "st_mine", pageId: "pg_mine", tool: "pen", color: "#DC2626", width: 4, points: [{ x: 1, y: 1, p: 0.5, t: Date.now() }] } });
    const line = await until(1);
    expect(line).toMatchObject({ id: `${set.id}.3`, of: 3 });
    expect(line.source).toBeUndefined();
  });

  it("leaves other designs alone", async () => {
    const other = app.store.create({ title: "Mine" });
    other.handle({ v: 1, type: "stroke.add", stroke: { id: "st_o", pageId: other.state.currentPageId, tool: "pen", color: "#DC2626", width: 4, points: [{ x: 1, y: 1, p: 0.5, t: 1 }] } } as ClientMessage, "ph");
    await rest(PAUSE * 3);
    expect(lines()).toHaveLength(0);
  });

  it("a stop in the middle loses nothing, and a start says nothing twice", async () => {
    draw(1);
    await rest(10);
    await app.close();
    expect(lines()).toHaveLength(1);
    await start();
    open();
    await rest(PAUSE * 3);
    expect(lines()).toHaveLength(1);
    draw(1);
    expect(await until(2)).toMatchObject({ version: 2 });
  });
});

describe("the AI answers", () => {
  it("puts its words under the picture, without making new feedback", async () => {
    draw(1);
    await until(1);
    const r = await post("/api/local/review/say", { id: `${set.id}.1`, state: "working", text: "Moving the lamp down." });
    expect(await r.json()).toMatchObject({ said: [`${set.id}.1`] });
    expect(s.state.pages[0]!.review!.ai).toMatchObject({ text: "Moving the lamp down.", state: "working" });
    expect(s.state.pages[1]!.review!.ai).toBeUndefined();
    await rest(PAUSE * 2);
    expect(lines()).toHaveLength(1);
  });

  it("answers the whole set, and adds what was built at its end", async () => {
    const r = (await (await post("/api/local/review/say", { id: set.id, state: "done", text: "Built.", picture: { path: picture("after.png"), title: "Lamp lower" } })).json()) as { said: string[]; added: string };
    expect(r).toMatchObject({ said: [`${set.id}.1`, `${set.id}.2`], added: `${set.id}.3`, phone: { how: "none" } });
    expect(setPages(s.state, set.id).at(-1)).toMatchObject({ title: "Lamp lower", review: { n: 3 } });
  });

  it("refuses what makes no sense", async () => {
    expect((await post("/api/local/review/say", { id: `${set.id}.9`, state: "seen" })).status).toBe(404);
    expect((await post("/api/local/review/say", { id: `${set.id}.1`, state: "maybe" })).status).toBe(400);
    expect((await post("/api/local/review/say", { id: `${set.id}.1`, state: "done", picture: { path: join(dir, "none.png") } })).status).toBe(400);
    expect(s.state.pages[0]!.review!.ai).toBeUndefined();
  });

  it("has a command", async () => {
    const out = await new Promise<string>((ok, no) => execFile(join(import.meta.dirname, "../../../bin/livepad-say"), [`${set.id}.2`, "Noted", "--seen"], { env: { ...process.env, LIVEPAD_PORT: new URL(base).port } }, (e, o) => (e ? no(e) : ok(o))));
    expect(out).toContain(`said under ${set.id}.2`);
    expect(s.state.pages[1]!.review!.ai).toMatchObject({ text: "Noted", state: "seen" });
  });
});

describe("the stream", () => {
  it("is there before the first line, and says what the phone did", async () => {
    expect(stream()).toEqual([]);
    await fetch(`${base}/api/reviews/${set.id}/phone?token=${app.token}`, { method: "POST", body: JSON.stringify({ how: "opened" }) });
    expect(stream()).toMatchObject([{ v: 1, event: "phone", setId: set.id, how: "opened" }]);
  });
});
