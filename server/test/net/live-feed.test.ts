import { afterEach, describe, expect, it } from "vitest";
import { FRAME_MAX_PER_SECOND, LiveFeed, statusOf, type FocusEvent, type FrameEvent, type StatusEvent } from "../../src/net/live-feed.js";
import { LiveInk } from "../../src/net/live-ink.js";
import { SessionStore } from "../../src/session/store.js";
import { line } from "../helpers.js";
import { tempDir } from "../tmp.js";

type Ev = { event: string; data: unknown; at: number };

function recorder() {
  const evs: Ev[] = [];
  const send = (event: string, data: unknown) => evs.push({ event, data, at: Date.now() });
  const of = <T>(name: string) => evs.filter((e) => e.event === name).map((e) => e.data as T);
  return { evs, send, of };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanups.splice(0)) f();
});

function setup() {
  const store = new SessionStore(tempDir("livepad-feed-"));
  const ink = new LiveInk();
  const feed = new LiveFeed({ store, ink, clients: () => ({ phone: 1, web: 2 }), speechAvailable: () => true });
  cleanups.push(() => {
    feed.close();
    ink.close();
  });
  return { store, ink, feed };
}

describe("LiveFeed", () => {
  it("sends focus, status and a first frame on connect", () => {
    const { store, feed } = setup();
    const s = store.create({ title: "Robot", project: "market" });
    const r = recorder();
    feed.subscribe("market", r.send);
    expect(r.evs.map((e) => e.event)).toEqual(["focus", "status", "frame"]);
    expect(r.of<FocusEvent>("focus")[0]).toEqual({ sessionId: s.id, title: "Robot", project: "market", pageId: s.state.currentPageId, pageIndex: 0, pageCount: 1, pageIds: [s.state.currentPageId], aspect: s.state.pages[0]!.aspect });
    const st = r.of<StatusEvent>("status")[0]!;
    expect(st).toMatchObject({ gpu: "cold", clients: { phone: 1, web: 2 }, speechAvailable: true, options: [], transcript: { text: "", final: true } });
  });

  it("a stroke from a client gives a frame with a higher rev; ink in progress gives live frames", async () => {
    const { store, ink, feed } = setup();
    const s = store.create({ project: "market" });
    const r = recorder();
    feed.subscribe("market", r.send);
    const rev0 = r.of<FrameEvent>("frame")[0]!.rev;
    await sleep(40);
    s.handle({ v: 1, type: "stroke.add", stroke: line(0, 0, 100, 100, 0, 10, { pageId: s.state.currentPageId }) }, "web_1");
    await sleep(40);
    const frames = r.of<FrameEvent>("frame");
    expect(frames.length).toBe(2);
    expect(frames[1]!.rev).toBeGreaterThan(rev0);
    expect(frames[1]!.live).toBe(false);
    ink.progress(s.id, { id: "st_p", pageId: s.state.currentPageId, tool: "pen", color: "#111111", width: 3, points: [{ x: 1, y: 1, p: 0.5, t: 0 }] });
    await sleep(40);
    const last = r.of<FrameEvent>("frame").slice(-1)[0]!;
    expect(last).toMatchObject({ sessionId: s.id, live: true, rev: frames[1]!.rev });
    // ink on another page of the session does not give a frame
    const n = r.of("frame").length;
    ink.progress(s.id, { id: "st_q", pageId: "pg_other", tool: "pen", color: "#111111", width: 3, points: [{ x: 1, y: 1, p: 0.5, t: 0 }] });
    await sleep(40);
    expect(r.of("frame").length).toBe(n);
  });

  it("coalesces 60 progress messages in a second into at most 30 frames, ending with the last change", async () => {
    const { store, ink, feed } = setup();
    const s = store.create({ project: "market" });
    const r = recorder();
    feed.subscribe("market", r.send);
    await sleep(50);
    const before = r.of("frame").length;
    const t0 = Date.now();
    for (let i = 0; i < 60; i++) {
      ink.progress(s.id, { id: "st_burst", pageId: s.state.currentPageId, tool: "pen", color: "#111111", width: 3, points: [{ x: i, y: i, p: 0.5, t: i }] });
      await sleep(1000 / 60);
    }
    const sent = Date.now() - t0;
    await sleep(60);
    const frames = r.evs.filter((e) => e.event === "frame").slice(before);
    const perSecond = frames.length / ((sent + 60) / 1000);
    expect(frames.length).toBeGreaterThan(10);
    expect(perSecond).toBeLessThanOrEqual(FRAME_MAX_PER_SECOND);
    for (let i = 1; i < frames.length; i++) expect(frames[i]!.at - frames[i - 1]!.at).toBeGreaterThanOrEqual(33);
    expect((frames.slice(-1)[0]!.data as FrameEvent).live).toBe(true);
  });

  it("follows the project's own session; another project's activity moves focus only when the project has none", () => {
    const { store, feed } = setup();
    const a = store.create({ title: "A", project: "market" });
    const b = store.create({ title: "B", project: "web" });
    const own = recorder();
    const none = recorder();
    feed.subscribe("market", own.send);
    feed.subscribe("nothing-here", none.send);
    expect(own.of<FocusEvent>("focus").slice(-1)[0]!.sessionId).toBe(a.id);
    feed.activity(b.id);
    expect(own.of<FocusEvent>("focus").slice(-1)[0]!.sessionId).toBe(a.id);
    expect(own.of("focus")).toHaveLength(1);
    expect(none.of<FocusEvent>("focus").slice(-1)[0]!.sessionId).toBe(b.id);
    feed.activity(a.id);
    expect(none.of<FocusEvent>("focus").slice(-1)[0]!.sessionId).toBe(a.id);
    // the project's newer session takes focus when a client is active in it
    const a2 = store.create({ title: "A2", project: "market" });
    feed.activity(a2.id);
    expect(own.of<FocusEvent>("focus").slice(-1)[0]!.sessionId).toBe(a2.id);
    feed.activity(a.id);
    expect(own.of<FocusEvent>("focus").slice(-1)[0]!.sessionId).toBe(a.id);
  });

  it("re-sends focus on a page change and status on a picked option, only when they change", async () => {
    const { store, feed } = setup();
    const s = store.create({ project: "market" });
    const r = recorder();
    feed.subscribe("market", r.send);
    s.handle({ v: 1, type: "page.add", page: { id: "pg_two", aspect: 1 } }, "web_1");
    expect(r.of<FocusEvent>("focus").slice(-1)[0]).toMatchObject({ pageCount: 2, pageIndex: 0, pageIds: [s.state.pages[0]!.id, "pg_two"] });
    s.handle({ v: 1, type: "page.select", pageId: "pg_two" }, "web_1");
    expect(r.of<FocusEvent>("focus").slice(-1)[0]).toMatchObject({ pageId: "pg_two", pageIndex: 1, aspect: 1 });
    const statuses = r.of("status").length;
    s.record({ v: 1, type: "round.started", round: { id: "rnd_1", pageId: "pg_two", mode: "live", t: 1, options: [{ id: "opt_1", roundId: "rnd_1", slot: 0, status: "pending", source: "gen" }] } });
    s.record({ v: 1, type: "option.ready", roundId: "rnd_1", option: { id: "opt_1", roundId: "rnd_1", slot: 0, status: "ready", image: "gens/a.png", source: "gen" } });
    s.handle({ v: 1, type: "option.pick", optionId: "opt_1" }, "web_1");
    const st = r.of<StatusEvent>("status").slice(-1)[0]!;
    expect(r.of("status").length).toBe(statuses + 3);
    expect(st.options).toEqual([{ slot: 0, id: "opt_1", image: "gens/a.png", state: "ready", picked: true }]);
    s.record({ v: 1, type: "gpu", state: "cold" });
    expect(r.of("status").length).toBe(statuses + 3);
    s.record({ v: 1, type: "transcript.partial", segment: { id: "seg_1", text: "a robot", words: [], final: false, t0: 0, t1: 1 } });
    expect(r.of<StatusEvent>("status").slice(-1)[0]!.transcript).toEqual({ text: "a robot", final: false });
    s.record({ v: 1, type: "transcript.final", segment: { id: "seg_1", text: "a robot arm", words: [], final: true, t0: 0, t1: 1 } });
    expect(r.of<StatusEvent>("status").slice(-1)[0]!.transcript).toEqual({ text: "a robot arm", final: true });
    await sleep(5);
  });

  it("stops sending after unsubscribe", async () => {
    const { store, feed } = setup();
    const s = store.create({ project: "market" });
    const r = recorder();
    const off = feed.subscribe("market", r.send);
    off();
    const n = r.evs.length;
    s.handle({ v: 1, type: "stroke.add", stroke: line(0, 0, 10, 10, 0, 1, { pageId: s.state.currentPageId }) }, "web_1");
    await sleep(40);
    expect(r.evs.length).toBe(n);
    expect(feed.subscriberCount).toBe(0);
  });

  it("statusOf reports warming with its estimate, the last Send, and speech off", () => {
    const store = new SessionStore(tempDir("livepad-feed-"));
    const s = store.create({});
    const st = { ...s.state, gpu: "warming" as const, gpuEtaMs: 9000, claude: { state: "sent" as const, t: 5 }, speechAvailable: false };
    expect(statusOf(st, undefined, { phone: 0, web: 1 }, true)).toMatchObject({ gpu: "warming", gpuEtaMs: 9000, sent: { state: "sent", t: 5 }, speechAvailable: false });
  });
});
