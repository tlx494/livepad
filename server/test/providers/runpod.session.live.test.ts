// Opt-in: one short drawing session against the real endpoint, to compare the provider's warm-time
// cost with RunPod's own billing. LIVEPAD_LIVE_SESSION=1 npx vitest run test/providers/runpod.session.live.test.ts
// Starts from a scaled-down worker (measures the resume start), runs 3 rounds of 3 options 20 s apart,
// then waits until the provider's state is cold (idle timeout) and drains the accrued cost.
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, it } from "vitest";
import { createRunpodGen, loadRunpodSettings } from "../../src/providers/runpod.js";

const shots = join(import.meta.dirname, "..", "..", "..", "docs", "reports", "shots");

describe.skipIf(process.env.LIVEPAD_LIVE_SESSION !== "1")("runpod live session", () => {
  it("accrues warm-time cost for a session", { timeout: 900_000 }, async () => {
    const settings = loadRunpodSettings(join(homedir(), ".config", "livepad"));
    const gen = createRunpodGen(settings);
    const events: { t: string; state: string }[] = [];
    gen.onState((s) => events.push({ t: new Date().toISOString(), state: s }));
    const start = new Date().toISOString();
    const sketch = readFileSync(join(shots, "c-sketch-07-cat-box.png"));
    const t0 = Date.now();
    await gen.warm();
    const warmMs = Date.now() - t0;
    const rounds: number[][] = [];
    for (let r = 0; r < 3; r++) {
      const t = Date.now();
      const res = await Promise.all(gen.generate({ prompts: [1, 2, 3].map((k) => ({ prompt: "A ginger cat peeking out of a cardboard box, storybook illustration, following the sketch.", seed: r * 10 + k })), images: [sketch] }));
      rounds.push(res.map(() => Date.now() - t));
      await new Promise((ok) => setTimeout(ok, 20_000));
    }
    while (gen.state !== "cold") await new Promise((ok) => setTimeout(ok, 5_000));
    const aud = gen.drainCostAud();
    const out = { start, end: new Date().toISOString(), warmMs, rounds, events, accruedAud: aud, accruedUsd: aud / settings.usdToAud };
    console.log(JSON.stringify(out));
    writeFileSync(join(shots, "c-live-session.json"), JSON.stringify(out, null, 1));
  });
});
