// Round 5 G: the first look, the judged amount, the sliders in a round, and the mood reading.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ClientMessage, ServerMessage, Slider } from "../../../shared/src/protocol.js";
import { newSteer, putSteer, steerOf } from "../../../shared/src/steer.js";
import { defaultConfig } from "../../src/config.js";
import { closing } from "../../src/live/amount.js";
import { BudgetGuard } from "../../src/live/budget.js";
import { LiveEngine } from "../../src/live/engine.js";
import { RoundRunner, type RoundTimings } from "../../src/live/rounds.js";
import { encodeJpeg } from "../../src/providers/runpod-composite.js";
import { StubStt } from "../../src/providers/stub.js";
import type { Director, DirectorInput, DirectorOutput, GenerateRequest, ImageGen, LookOutput, MoodInput, MoodReader, MoodReading } from "../../src/providers/types.js";
import { SessionStore } from "../../src/session/store.js";
import { line } from "../helpers.js";
import { tempDir } from "../tmp.js";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("condition not met in time");
    await tick(5);
  }
}

class LookingDirector implements Director {
  readonly name = "looking";
  looks: DirectorInput[] = [];
  calls: DirectorInput[] = [];
  lookMs = 0;
  lookFails = false;
  fails = false;
  judge = 92;
  async look(input: DirectorInput): Promise<LookOutput> {
    this.looks.push(input);
    await tick(this.lookMs);
    if (this.lookFails) throw new Error("no look");
    const amount = input.amount ?? this.judge;
    return { prompt: `look ${this.looks.length}. ${closing(amount)}`, amount, costAud: 0.0001 };
  }
  async direct(input: DirectorInput): Promise<DirectorOutput> {
    this.calls.push(input);
    await tick(5);
    if (this.fails) throw new Error("director down");
    const amount = input.amount ?? this.judge;
    const prompts = Array.from({ length: input.n }, (_, k) => (k < (input.from ?? 0) ? "" : `directed ${k}`));
    return { prompts, amount, brief: "a face", intents: input.intents, costAud: 0.001 };
  }
}

let image: Buffer;
class Gen implements ImageGen {
  readonly name = "gen";
  reqs: GenerateRequest[] = [];
  generate(req: GenerateRequest) {
    this.reqs.push(req);
    return req.prompts.map(async () => {
      image ??= await encodeJpeg({ width: 16, height: 16, data: new Uint8ClampedArray(1024).fill(200) }, 80);
      return { image, costAud: 0.0005, gpuMs: 1 };
    });
  }
  refine = async () => ({ image, costAud: 0, gpuMs: 1 });
  inpaint = async () => ({ image, costAud: 0, gpuMs: 1 });
  prompts = () => this.reqs.flatMap((r) => r.prompts);
}

class Mood implements MoodReader {
  readonly name = "mood";
  reads: MoodInput[] = [];
  next: MoodReading = { mood: "cheerful", sliders: [{ low: "calm", high: "lively", value: 60 }, { low: "eerie", high: "cosy", value: 80 }], menu: [{ low: "old", high: "new" }] };
  gate?: Promise<void>;
  fails = false;
  async read(input: MoodInput) {
    this.reads.push(input);
    await this.gate;
    if (this.fails) throw Object.assign(new Error("no mood"), { costAud: 0.0002 });
    return { ...this.next, costAud: 0.0003 };
  }
  async custom(text: string) {
    if (this.fails) throw new Error("no ends");
    return { low: "plain", high: text.slice(0, 20), value: 20, costAud: 0.0001 };
  }
}

const engines: LiveEngine[] = [];
afterEach(() => engines.splice(0).forEach((e) => e.stop()));

function setup() {
  const dir = tempDir("livepad-r5g-");
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: dir, LIVEPAD_CONFIG_DIR: join(dir, "config") });
  cfg.live.firstLook = true;
  const store = new SessionStore(dir);
  const budget = new BudgetGuard({ sessionAud: 3, dayAud: 8 }, join(dir, "budget-day.json"), () => "2026-12-14");
  const director = new LookingDirector();
  const gen = new Gen();
  const mood = new Mood();
  const runner = new RoundRunner(cfg, director, gen, budget, mood);
  const s = store.create({ title: "t" });
  const pageId = s.state.currentPageId;
  const out: ServerMessage[] = [];
  s.on("broadcast", (m: ServerMessage) => out.push(m));
  const send = (m: object) => s.handle({ v: 1, ...m } as ClientMessage, "c");
  const draw = (id: string, x = 100) => send({ type: "stroke.add", stroke: line(x, 100, x + 300, 400, Date.now(), Date.now() + 300, { id, pageId }) });
  const row = (...sliders: Partial<Slider>[]) =>
    putSteer(s.state, { ...newSteer(pageId), sliders: sliders.map((x, i) => ({ id: `sl_${i}`, low: "calm", high: "tense", read: 50, value: 50, touched: false, locked: false, ...x }) as Slider) });
  const last = () => JSON.parse(readFileSync(join(s.dir, "timings.jsonl"), "utf8").trim().split("\n").at(-1)!) as RoundTimings;
  return { dir, cfg, budget, director, gen, mood, runner, s, pageId, out, send, draw, row, last, steer: () => steerOf(s.state, pageId) };
}

describe("the first look", () => {
  it("writes option 0, and the director writes only the others", async () => {
    const { runner, director, gen, s, draw, last } = setup();
    draw("a");
    await runner.live(s);
    expect(director.looks).toHaveLength(1);
    expect(director.calls[0]!.from).toBe(1);
    expect(gen.prompts().sort()).toEqual(["directed 1", "directed 2", `look 1. ${closing(92)}`]);
    expect(last().look?.ok).toBe(true);
    expect(last().amount).toBe(92);
  });

  it("late or failed: option 0 still goes out, with what is known", async () => {
    const { cfg, runner, director, gen, s, draw, last } = setup();
    cfg.live.lookMs = 20;
    director.lookMs = 200;
    draw("a");
    await runner.live(s);
    expect(last().look).toMatchObject({ ok: false, error: "late" });
    expect(gen.prompts()).toHaveLength(3);
    expect(gen.prompts().some((p) => p.startsWith("look"))).toBe(false);
    expect(s.state.rounds.at(-1)!.options.map((o) => o.status)).toEqual(["ready", "ready", "ready"]);
  });

  it("asked ahead, while he paused: the round uses that answer; after another stroke it does not", async () => {
    const { runner, director, s, draw, last } = setup();
    draw("a");
    await runner.glance(s);
    await runner.glance(s); // the same page is not looked at twice
    expect(director.looks).toHaveLength(1);
    await runner.live(s);
    expect(director.looks).toHaveLength(1);
    expect(last().lookAhead).toBeGreaterThanOrEqual(0);
    draw("b", 500);
    await runner.glance(s);
    draw("c", 600);
    await runner.live(s);
    expect(director.looks).toHaveLength(3);
    expect(last().lookAhead).toBeUndefined();
  });

  it("the director down: the other options are the first look's picture taken other ways, none alike", async () => {
    const { runner, director, gen, s, draw } = setup();
    director.fails = true;
    draw("a");
    await runner.live(s);
    expect(s.state.rounds.at(-1)!.options.every((o) => o.status === "ready")).toBe(true);
    expect(new Set(gen.prompts()).size).toBe(3);
    expect(gen.prompts().every((p) => p.startsWith("look 1"))).toBe(true);
  });
});

describe("new marks on a picked picture", () => {
  it("go to the look and the director on their own, over the picture faded; on blank paper nothing extra goes", async () => {
    const { runner, director, s, draw, send, pageId } = setup();
    draw("a");
    await runner.live(s);
    expect(director.looks[0]!.inkPng).toBeUndefined();
    const id = s.state.rounds.at(-1)!.options[0]!.id;
    send({ type: "option.pick", pageId, optionId: id });
    runner.picked(s, pageId, id);
    await tick(5);
    draw("b", 500);
    await runner.live(s);
    expect(director.looks[1]!.inkPng).toBeInstanceOf(Buffer);
    expect(director.calls[1]!.inkPng).toBeInstanceOf(Buffer);
  });

  /** A hat plain to anyone was read as a window frame 12 times of 16 with the old prompts beside it, 3 of 16 without. */
  it("are read without what was written about the page before, but with every word said since the pick", async () => {
    const { runner, director, s, draw, send, pageId } = setup();
    draw("a");
    await runner.live(s);
    const id = s.state.rounds.at(-1)!.options[0]!.id;
    send({ type: "option.pick", pageId, optionId: id });
    runner.picked(s, pageId, id);
    await tick(5);
    draw("b", 500);
    send({ type: "note.add", id: "n1", text: "a tall hat", t: Date.now() });
    await runner.live(s);
    draw("c", 700);
    await runner.live(s);
    for (const got of [director.looks[2]!, director.calls[2]!]) {
      expect(got.inkPng).toBeInstanceOf(Buffer);
      expect(got.slotPrompts).toBeUndefined();
      expect(got.brief).toBeUndefined();
      expect(got.picked).toBeDefined();
      expect(got.newSegments.map((x) => x.text)).toEqual(["a tall hat"]);
    }
  });

  it("the first look down: option 1 goes out with the director's words for the marks, not with none", async () => {
    const { runner, director, gen, s, draw, send, pageId } = setup();
    draw("a");
    await runner.live(s);
    const id = s.state.rounds.at(-1)!.options[0]!.id;
    send({ type: "option.pick", pageId, optionId: id });
    runner.picked(s, pageId, id);
    await tick(5);
    draw("b", 500);
    director.lookFails = true;
    const before = gen.prompts().length;
    await runner.live(s);
    const prompts = gen.prompts().slice(before);
    expect(prompts).toHaveLength(3);
    expect(prompts.every((p) => p.startsWith("directed"))).toBe(true);
    expect(s.state.rounds.at(-1)!.options.every((o) => o.status === "ready")).toBe(true);
  });
});

describe("how much to change", () => {
  it("the judged amount shows on the slider; his own is used and stays until a round has used it", async () => {
    const { runner, director, s, draw, send, pageId, steer } = setup();
    draw("a");
    await runner.live(s);
    expect(steer()!.change).toMatchObject({ value: 92, auto: 92, locked: false });
    expect(s.state.rounds.at(-1)!.options[0]!.steer).toEqual({ change: 92, sliders: [] });
    send({ type: "steer.set", pageId, change: 35 });
    runner.steerChanged(s, { v: 1, type: "steer.set", pageId, change: 35 });
    await runner.live(s);
    expect(director.calls[1]!.amount).toBe(35);
    expect(s.state.rounds.at(-1)!.options.map((o) => o.steer?.change)).toEqual([35, 35, 35]);
    director.judge = 70;
    draw("b", 500);
    await runner.live(s);
    expect(director.calls[2]!.amount).toBeUndefined();
    expect(steer()!.change.value).toBe(70);
  });

  it("what the image model gets to see follows the amount", async () => {
    const { runner, director, gen, s, draw } = setup();
    director.judge = 95;
    draw("a");
    await runner.live(s);
    expect(gen.reqs.flatMap((r) => r.prompts.map(() => r.refs!.page)).sort((a, b) => a - b)).toEqual([0, 0, 128]);
  });
});

describe("sliders in a round", () => {
  it("the difference between value and read goes to the look and the director, and is kept on the options", async () => {
    const { runner, director, s, draw, row } = setup();
    draw("a");
    row({ read: 40, value: 90, touched: true }, { low: "old", high: "new" });
    await runner.live(s);
    expect(director.looks[0]!.asks).toHaveLength(1);
    expect(director.calls[0]!.asks![0]!.say).toMatch(/tense/);
    expect(s.state.rounds.at(-1)!.options[2]!.steer!.sliders).toEqual([{ low: "calm", high: "tense", value: 90 }, { low: "old", high: "new", value: 50 }]);
  });

  it("picking an option: its mood is in the picture now, so the sliders ask for nothing more", async () => {
    const { runner, director, s, draw, row, send, pageId } = setup();
    draw("a");
    row({ read: 40, value: 90, touched: true });
    await runner.live(s);
    const id = s.state.rounds.at(-1)!.options[0]!.id;
    send({ type: "option.pick", pageId, optionId: id });
    runner.picked(s, pageId, id);
    draw("b", 500);
    await runner.live(s);
    expect((director.calls[1]!.asks ?? []).some((a) => /more|extremely|as .* as/.test(a.say))).toBe(false);
  });
});

describe("the mood reading", () => {
  it("fills the row; an unchanged page is not read again", async () => {
    const { runner, mood, s, draw, steer } = setup();
    await runner.readMood(s);
    expect(mood.reads).toHaveLength(0); // nothing drawn, nothing to read
    draw("a");
    await runner.readMood(s);
    expect(steer()).toMatchObject({ mood: "cheerful" });
    expect(steer()!.sliders.map((x) => x.low)).toEqual(["calm", "eerie"]);
    expect(steer()!.reading).toBeFalsy();
    await runner.readMood(s);
    expect(mood.reads).toHaveLength(1);
  });

  it("a slider he moves while the model looks keeps his value", async () => {
    const { runner, mood, s, draw, steer, send, pageId } = setup();
    draw("a");
    await runner.readMood(s);
    draw("b", 500);
    let open!: () => void;
    mood.gate = new Promise((r) => (open = r));
    const id = steer()!.sliders[0]!.id;
    mood.next = { mood: "busy", sliders: [{ id, low: "calm", high: "lively", value: 20 }], menu: [] };
    const reading = runner.readMood(s);
    await until(() => mood.reads.length === 2);
    send({ type: "steer.set", pageId, slider: { id, value: 95 } });
    open();
    await reading;
    expect(steer()!.sliders.find((x) => x.id === id)).toMatchObject({ value: 95, touched: true });
  });

  it("a failed reading leaves the row as it was", async () => {
    const { runner, mood, s, draw, steer } = setup();
    draw("a");
    await runner.readMood(s);
    const before = steer();
    mood.fails = true;
    draw("b", 500);
    await runner.readMood(s);
    expect(mood.reads).toHaveLength(2);
    expect(steer()).toEqual(before);
  });

  it("a slider in his words is added locked to nothing but there; without an answer he is told", async () => {
    const { runner, mood, s, draw, steer, pageId, out } = setup();
    draw("a");
    await runner.customSlider(s, pageId, "sl_own", "70s poster");
    expect(steer()!.sliders.at(-1)).toMatchObject({ id: "sl_own", high: "70s poster" });
    mood.fails = true;
    await runner.customSlider(s, pageId, "sl_two", "spookier");
    expect(steer()!.sliders.some((x) => x.id === "sl_two")).toBe(false);
    expect(out.some((m) => m.type === "notice")).toBe(true);
  });
});

describe("what starts a round", () => {
  it("a handle he lets go does; the AI filling the row does not; a lock does not", async () => {
    const { cfg, runner, budget, s, draw, send, pageId, steer, director } = setup();
    Object.assign(cfg.scheduler, { penIdleMs: 20, minIntervalMs: 20, steerIdleMs: 20, trivialPoints: 1 });
    const engine = new LiveEngine(cfg, runner, budget, new StubStt());
    engine.useSettings(() => ({ ...engineSettings, penIdleMs: 20 }));
    engines.push(engine);
    engine.attach(s);
    draw("a");
    await until(() => (steer()?.sliders.length ?? 0) > 0);
    await tick(150);
    expect(s.state.rounds).toHaveLength(1); // the reading changed the row, and no round followed
    const id = steer()!.sliders[0]!.id;
    send({ type: "steer.lock", pageId, id, locked: true });
    await tick(120);
    expect(s.state.rounds).toHaveLength(1);
    send({ type: "steer.set", pageId, slider: { id, value: 5 } });
    await until(() => s.state.rounds.length === 2);
    await until(() => director.calls.length === 2);
    expect(director.calls[1]!.asks!.length).toBeGreaterThan(0);
    await tick(150);
    expect(s.state.rounds).toHaveLength(2);
  });
});

const engineSettings = { ...(await import("../../../shared/src/protocol.js")).DEFAULT_SETTINGS };
