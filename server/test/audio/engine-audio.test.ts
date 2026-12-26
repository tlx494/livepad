// The live engine compresses a mic run's WAV to AAC when the run ends.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { encodeAudioFrame } from "../../../shared/src/audio.js";
import { defaultConfig } from "../../src/config.js";
import { BudgetGuard } from "../../src/live/budget.js";
import { LiveEngine } from "../../src/live/engine.js";
import { RoundRunner } from "../../src/live/rounds.js";
import { StubDirector, StubImageGen, StubStt } from "../../src/providers/stub.js";
import { SessionStore } from "../../src/session/store.js";
import { tempDir } from "../tmp.js";

function setup(audioAac: boolean) {
  const dir = tempDir("livepad-ea-");
  const cfg = { ...defaultConfig({ LIVEPAD_DATA_DIR: dir }), audioAac };
  const budget = new BudgetGuard({ sessionAud: 3, dayAud: 8 }, join(dir, "budget-day.json"), () => "2026-12-10");
  const gen = new StubImageGen(5);
  const engine = new LiveEngine(cfg, new RoundRunner(cfg, new StubDirector(), gen, budget), budget, new StubStt(), gen);
  const s = new SessionStore(dir).create({ title: "t" });
  engine.attach(s);
  return { engine, s };
}

describe("LiveEngine mic audio", () => {
  it.runIf(process.platform === "darwin")("turns the run's WAV into AAC at mic end and keeps the stamps file", async () => {
    const { engine, s } = setup(true);
    for (let i = 0; i < 10; i++) engine.micFrame(s, "c1", encodeAudioFrame(1000 + i * 100, i, new Int16Array(1600).fill(i * 100)));
    await engine.micEnd(s, "c1");
    const files = readdirSync(join(s.dir, "audio")).sort();
    expect(files.some((f) => f.endsWith(".m4a"))).toBe(true);
    expect(files.some((f) => f.endsWith(".wav"))).toBe(false);
    expect(files.some((f) => f.endsWith(".times.jsonl"))).toBe(true);
    engine.stop();
  });

  it("a frame that comes after the mic went off starts no new run", async () => {
    const { engine, s } = setup(false);
    const frame = (i: number) => engine.micFrame(s, "c1", encodeAudioFrame(1000 + i * 100, i, new Int16Array(1600)));
    const runs = () => readdirSync(join(s.dir, "audio")).filter((f) => f.endsWith(".wav")).length;
    s.handle({ v: 1, type: "mic.state", on: true }, "c1");
    frame(0);
    s.handle({ v: 1, type: "mic.state", on: false }, "c1");
    expect(frame(1)).toBe(true);
    expect(runs()).toBe(1);
    s.handle({ v: 1, type: "mic.state", on: true }, "c1");
    frame(2);
    expect(runs()).toBe(2);
    engine.stop();
  });

  it("keeps the WAV when AAC is off", async () => {
    const { engine, s } = setup(false);
    engine.micFrame(s, "c1", encodeAudioFrame(1000, 0, new Int16Array(1600)));
    await engine.micEnd(s, "c1");
    const files = readdirSync(join(s.dir, "audio"));
    expect(files.some((f) => f.endsWith(".wav"))).toBe(true);
    expect(existsSync(join(s.dir, "audio"))).toBe(true);
    engine.stop();
  });
});
