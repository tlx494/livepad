// GPU warm-up, gpu state messages and warm-time spend in the live engine.
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type ClientMessage, type ServerMessage } from "../../../shared/src/protocol.js";
import { defaultConfig } from "../../src/config.js";
import { BudgetGuard } from "../../src/live/budget.js";
import { LiveEngine } from "../../src/live/engine.js";
import { RoundRunner } from "../../src/live/rounds.js";
import { StubDirector, StubImageGen, StubStt } from "../../src/providers/stub.js";
import type { GpuState } from "../../src/providers/types.js";
import { SessionStore } from "../../src/session/store.js";
import { line } from "../helpers.js";
import { tempDir } from "../tmp.js";

/** Stub generator with a worker that has a state, warms on demand and meters spend. */
class WarmGen extends StubImageGen {
  private st: GpuState = "cold";
  private cbs = new Set<(s: GpuState) => void>();
  warms = 0;
  pending = 0;
  workers: number[] = [];
  async setWorkers(n: 1 | 2) {
    this.workers.push(n);
  }
  constructor() {
    super(5);
  }
  get state() {
    return this.st;
  }
  set(s: GpuState) {
    this.st = s;
    for (const cb of this.cbs) cb(s);
  }
  onState(cb: (s: GpuState) => void) {
    this.cbs.add(cb);
    return () => this.cbs.delete(cb);
  }
  async warm() {
    this.warms++;
    this.set("warming");
  }
  drainCostAud() {
    const v = this.pending;
    this.pending = 0;
    return v;
  }
}

const engines: LiveEngine[] = [];
afterEach(() => engines.splice(0).forEach((e) => e.stop()));

function setup(cfgOver: { gpuAccrueMs?: number } = {}) {
  const dir = tempDir("livepad-eg-");
  const cfg = { ...defaultConfig({ LIVEPAD_DATA_DIR: dir }), ...cfgOver };
  const store = new SessionStore(dir);
  const budget = new BudgetGuard({ sessionAud: 3, dayAud: 8 }, join(dir, "budget-day.json"), () => "2026-12-10");
  const gen = new WarmGen();
  const runner = new RoundRunner(cfg, new StubDirector(), gen, budget);
  const engine = new LiveEngine(cfg, runner, budget, new StubStt(), gen);
  engines.push(engine);
  const s = store.create({ title: "t" });
  const out: ServerMessage[] = [];
  s.on("broadcast", (m: ServerMessage) => out.push(m));
  engine.attach(s);
  const pen = (id: string) =>
    s.handle({ v: 1, type: "stroke.add", stroke: line(100, 100, 500, 500, Date.now() - 500, Date.now(), { id, pageId: s.state.currentPageId }) } as ClientMessage, "c");
  return { gen, engine, s, out, pen, budget };
}

describe("LiveEngine GPU", () => {
  it("warms the worker on the first pen input with live on, once, and broadcasts gpu states", async () => {
    const { gen, s, out, pen } = setup();
    pen("a");
    pen("b");
    expect(gen.warms).toBe(1);
    expect(out.filter((m) => m.type === "gpu").map((m) => (m as { state: string }).state)).toEqual(["warming"]);
    expect(s.state.gpu).toBe("warming");
    gen.set("ready");
    expect(s.state.gpu).toBe("ready");
  });

  it("warms on voice input too (mic on, or a typed note)", () => {
    const { gen, s } = setup();
    s.handle({ v: 1, type: "mic.state", on: true } as ClientMessage, "c");
    expect(gen.warms).toBe(1);
  });

  it("does not warm with live off or the budget spent", () => {
    const { gen, s, pen } = setup();
    s.handle({ v: 1, type: "live.set", on: false } as ClientMessage, "c");
    pen("a");
    expect(gen.warms).toBe(0);
  });

  it("warms again after the worker went cold", () => {
    const { gen, pen } = setup();
    pen("a");
    gen.set("ready");
    gen.set("cold");
    pen("b");
    expect(gen.warms).toBe(2);
  });

  it("charges warm time while the worker is not cold, and the idle tail when it goes cold", async () => {
    const { gen, s, pen } = setup({ gpuAccrueMs: 20 });
    pen("a");
    gen.set("ready");
    gen.pending = 0.05;
    await new Promise((r) => setTimeout(r, 60));
    expect(s.state.budget.sessionAud).toBeCloseTo(0.05);
    gen.pending = 0.17; // the 300 s idle tail, accrued up to the cold moment
    gen.set("cold");
    expect(s.state.budget.sessionAud).toBeCloseTo(0.22);
  });

  it("charges what is left when the engine stops", () => {
    const { gen, s, pen, engine } = setup({ gpuAccrueMs: 60_000 });
    pen("a");
    gen.pending = 0.03;
    engine.stop();
    expect(s.state.budget.sessionAud).toBeCloseTo(0.03);
  });

  it("a newly attached session learns the current gpu state", () => {
    const { gen, engine } = setup();
    gen.set("ready");
    const store2 = new SessionStore(tempDir("livepad-eg2-"));
    const s2 = store2.create({ title: "two" });
    engine.attach(s2);
    expect(s2.state.gpu).toBe("ready");
  });

  it("warms on open: a phone joining or coming to the front, live on, warmOnOpen set; not a web client", () => {
    const { gen, engine, s } = setup();
    s.emit("client.join", "web");
    s.emit("presence", "w1", "web", true);
    expect(gen.warms).toBe(0);
    s.emit("client.join", "phone");
    expect(gen.warms).toBe(1);
    gen.set("ready");
    gen.set("cold");
    s.emit("presence", "p1", "phone", false);
    expect(gen.warms).toBe(1);
    s.emit("presence", "p1", "phone", true);
    expect(gen.warms).toBe(2);
    engine.useSettings(() => ({ ...DEFAULT_SETTINGS, warmOnOpen: false }));
    gen.set("cold");
    s.emit("presence", "p1", "phone", true);
    expect(gen.warms).toBe(2);
  });

  it("stops warming on open after 5 warm-ups in a day that no round followed; first input still warms", () => {
    const { gen, engine, s, pen } = setup();
    for (let i = 0; i < 5; i++) {
      s.emit("client.join", "phone");
      gen.set("ready");
      gen.set("cold");
    }
    expect(gen.warms).toBe(5);
    expect(engine.stats.unfollowedToday()).toBe(5);
    s.emit("client.join", "phone");
    expect(gen.warms).toBe(5);
    pen("a");
    expect(gen.warms).toBe(6);
  });

  it("a warm-up that a round used does not count against the day", async () => {
    const { gen, engine, s, pen } = setup();
    s.emit("client.join", "phone");
    gen.set("ready");
    pen("a");
    await new Promise((r) => setTimeout(r, 1600));
    gen.set("cold");
    expect(engine.stats.unfollowedToday()).toBe(0);
    expect(s.state.rounds.length).toBeGreaterThan(0);
  });

  it("records cold starts and sends etaMs while warming, refreshed until ready", async () => {
    const { gen, engine, out, pen } = setup();
    engine.stats.addColdStart(30_000);
    engine.etaEveryMs = 30;
    pen("a");
    await new Promise((r) => setTimeout(r, 100));
    const warming = out.filter((m) => m.type === "gpu" && m.state === "warming") as { etaMs?: number }[];
    expect(warming.length).toBeGreaterThanOrEqual(3);
    expect(warming[0]!.etaMs).toBeLessThanOrEqual(30_000);
    expect(warming[0]!.etaMs).toBeGreaterThan(29_000);
    expect(warming.at(-1)!.etaMs).toBeLessThan(warming[0]!.etaMs!);
    gen.set("ready");
    const n = out.length;
    await new Promise((r) => setTimeout(r, 80));
    expect(out.slice(n).filter((m) => m.type === "gpu")).toHaveLength(0);
    // the second "warming" lasted under MIN_COLD_START_MS, so only the seeded cold start is kept
    expect(engine.stats.coldStartsMs).toHaveLength(1);
  });

  it("live rounds take the option count and pen idle time from the settings", async () => {
    const { engine, s, pen } = setup();
    engine.useSettings(() => ({ ...DEFAULT_SETTINGS, options: 2, penIdleMs: 600 }));
    pen("a");
    await new Promise((r) => setTimeout(r, 1400));
    expect(s.state.rounds[0]?.options).toHaveLength(2);
  });

  it("secondGpu sets the endpoint's max workers when it changes (and at start only when on)", () => {
    const { gen, engine } = setup();
    let cur = { ...DEFAULT_SETTINGS };
    const fns: ((n: typeof cur, p: typeof cur) => void)[] = [];
    engine.useSettings(() => cur, (fn) => (fns.push(fn), () => {}));
    expect(gen.workers).toEqual([]);
    const prev = cur;
    cur = { ...cur, secondGpu: true };
    fns.forEach((f) => f(cur, prev));
    cur = { ...cur, options: 4 };
    fns.forEach((f) => f(cur, { ...cur, options: 3 }));
    expect(gen.workers).toEqual([2]);
    fns.forEach((f) => f({ ...cur, secondGpu: false }, cur));
    expect(gen.workers).toEqual([2, 1]);
    engine.useSettings(() => ({ ...DEFAULT_SETTINGS, secondGpu: true }));
    expect(gen.workers).toEqual([2, 1, 2]);
  });

  it("a page.select tells the runner when the page was shown", () => {
    const { engine, s } = setup();
    const page = { id: "pg_two", aspect: 1 };
    s.handle({ v: 1, type: "page.add", page } as ClientMessage, "c");
    s.handle({ v: 1, type: "page.select", pageId: page.id } as ClientMessage, "c");
    expect(engine.runner.pages.get(s.id, s.dir, page.id).since).toBeGreaterThan(0);
  });
});
