// Round 8 (Z2): a mic somebody forgot is asked to go off after ten minutes with no words and nobody at the page.
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeAudioFrame } from "../../../shared/src/audio.js";
import { MIC_IDLE_MS, type ServerMessage } from "../../../shared/src/protocol.js";
import { defaultConfig } from "../../src/config.js";
import { BudgetGuard } from "../../src/live/budget.js";
import { LiveEngine } from "../../src/live/engine.js";
import { RoundRunner } from "../../src/live/rounds.js";
import { StubDirector, StubImageGen, StubStt } from "../../src/providers/stub.js";
import { SessionStore } from "../../src/session/store.js";
import { said } from "../helpers.js";
import { tempDir } from "../tmp.js";

const MIN = 60_000;

function setup(engineName = "stub") {
  const dir = tempDir("livepad-mi-");
  const cfg = { ...defaultConfig({ LIVEPAD_DATA_DIR: dir }), audioAac: false };
  const budget = new BudgetGuard({ sessionAud: 3, dayAud: 8 }, join(dir, "budget-day.json"), () => "2026-12-24");
  const gen = new StubImageGen(5);
  const stt = Object.assign(new StubStt(), { name: engineName });
  const engine = new LiveEngine(cfg, new RoundRunner(cfg, new StubDirector(), gen, budget), budget, stt, gen);
  const s = new SessionStore(dir).create({ title: "t" });
  engine.attach(s);
  const asked: [string, ServerMessage][] = [];
  s.on("direct", (id: string, m: ServerMessage) => asked.push([id, m]));
  let n = 0;
  /** sound for this long, a frame every ten seconds */
  const sound = (ms: number, role: "web" | "phone" = "web") => {
    for (let t = 0; t < ms; t += 10_000) {
      vi.advanceTimersByTime(10_000);
      engine.micFrame(s, "c1", encodeAudioFrame(Date.now(), n++, new Int16Array(160)), role);
    }
  };
  return { engine, s, asked, sound };
}

describe("a mic nobody uses", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());

  it("is asked to go off after ten minutes, and again each minute while it goes on", () => {
    const { engine, asked, sound } = setup();
    expect(MIC_IDLE_MS).toBe(10 * MIN);
    sound(10 * MIN);
    expect(asked).toEqual([]);
    sound(20_000);
    expect(asked).toEqual([["c1", { v: 1, type: "mic.off", why: "idle" }]]);
    sound(2 * MIN);
    expect(asked).toHaveLength(3);
    engine.stop();
  });

  it("stays on while words come, or somebody draws or touches the design on any screen", () => {
    const { engine, s, asked, sound } = setup();
    sound(9 * MIN);
    engine.transcript(s, said("w1", "a red hat", Date.now()));
    sound(9 * MIN);
    engine.touched(s);
    sound(9 * MIN);
    engine.transcript(s, { id: "w2", text: "", words: [], final: false, t0: 0, t1: 0 }); // no words in it
    expect(asked).toEqual([]);
    sound(2 * MIN);
    expect(asked.length).toBeGreaterThan(0);
    engine.stop();
  });

  it("a mic turned on again has its own ten minutes", async () => {
    const { engine, s, asked, sound } = setup();
    sound(11 * MIN);
    const before = asked.length;
    s.handle({ v: 1, type: "mic.state", on: false }, "c1");
    vi.advanceTimersByTime(60 * MIN);
    s.handle({ v: 1, type: "mic.state", on: true }, "c1");
    sound(9 * MIN);
    expect(asked).toHaveLength(before);
    engine.stop();
  });

  it("a phone's only while its sound costs money", () => {
    const free = setup("apple");
    free.sound(30 * MIN, "phone");
    expect(free.asked).toEqual([]);
    free.engine.stop();
    const paid = setup("deepgram");
    paid.sound(11 * MIN, "phone");
    expect(paid.asked[0]).toEqual(["c1", { v: 1, type: "mic.off", why: "idle" }]);
    paid.engine.stop();
  });
});
