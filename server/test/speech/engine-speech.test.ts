// The live engine's side of a speech provider: live names, notices to every client, spend.
import { describe, expect, it } from "vitest";
import { encodeAudioFrame } from "../../../shared/src/audio.js";
import type { ServerMessage } from "../../../shared/src/protocol.js";
import { defaultConfig } from "../../src/config.js";
import { BudgetGuard } from "../../src/live/budget.js";
import { LiveEngine } from "../../src/live/engine.js";
import { RoundRunner } from "../../src/live/rounds.js";
import { namesFor } from "../../src/names/store.js";
import { StubDirector, StubImageGen } from "../../src/providers/stub.js";
import type { Stt, SttCallbacks, SttStartOptions } from "../../src/providers/types.js";
import { SessionStore } from "../../src/session/store.js";
import { tempDir } from "../tmp.js";

describe("LiveEngine with a speech provider", () => {
  it("gives it the names as they are now, passes its notice on and charges its spend to the session", async () => {
    const dir = tempDir("livepad-es-");
    const cfg = { ...defaultConfig({ LIVEPAD_DATA_DIR: dir, LIVEPAD_CONFIG_DIR: dir }), audioAac: false };
    let cb: SttCallbacks | undefined;
    let opts: SttStartOptions | undefined;
    const stt: Stt = {
      name: "spy",
      start(c, o) {
        cb = c;
        opts = o;
        return { write() {}, async end() {} };
      },
    };
    const budget = new BudgetGuard({ sessionAud: 3, dayAud: 8 }, `${dir}/budget-day.json`, () => "2026-12-12");
    const gen = new StubImageGen(5);
    const engine = new LiveEngine(cfg, new RoundRunner(cfg, new StubDirector(), gen, budget), budget, stt, gen);
    const s = new SessionStore(dir).create({ title: "t", project: "market-day" });
    engine.attach(s);
    const out: ServerMessage[] = [];
    s.on("broadcast", (m: ServerMessage) => out.push(m));
    engine.micFrame(s, "c1", encodeAudioFrame(1000, 0, new Int16Array(1600)));
    expect(opts!.hints).toContain("Reedmen");
    expect(opts!.live!().hints).not.toContain("Lamplighter");
    namesFor(cfg).set("market-day", "Lamplighter");
    expect(opts!.live!().keyterms).toContain("Lamplighter");
    cb!.onNotice!("Deepgram is not answering.");
    expect(out).toContainEqual({ v: 1, type: "notice", level: "warn", text: "Deepgram is not answering." });
    const before = s.state.budget.sessionAud;
    cb!.onCost!(0.02);
    expect(s.state.budget.sessionAud).toBeCloseTo(before + 0.02, 5);
    await engine.micEnd(s, "c1");
    engine.stop();
  });
});
