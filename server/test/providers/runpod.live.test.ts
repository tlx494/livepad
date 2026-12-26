// Opt-in live test against the real RunPod endpoint: LIVEPAD_LIVE=1 npx vitest run test/providers/runpod.live.test.ts
// Costs a few cents (and up to ~2 min of cold start). Writes images to docs/reports/shots/c-live-*.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunpodGen, loadRunpodSettings } from "../../src/providers/runpod.js";
import { decode, encodePng, type Rgba } from "../../src/providers/runpod-composite.js";

const live = process.env.LIVEPAD_LIVE === "1";
const repo = join(import.meta.dirname, "..", "..", "..");
const shots = join(repo, "docs", "reports", "shots");

describe.skipIf(!live)("runpod live", () => {
  it("warms, streams 3 options, inpaints inside a mask only, refines", { timeout: 400_000 }, async () => {
    mkdirSync(shots, { recursive: true });
    const gen = createRunpodGen(loadRunpodSettings(join(homedir(), ".config", "livepad")));
    const states: string[] = [];
    gen.onState((s) => states.push(s));
    const log: Record<string, unknown> = {};

    let t = Date.now();
    await gen.warm();
    log.warmMs = Date.now() - t;
    expect(gen.state).toBe("ready");

    const sketch = readFileSync(join(shots, "c-sketch-03-lighthouse.png"));
    const prompt = "Moody painted concept art of a lighthouse on a rocky cliff at dusk, beams of light over a choppy sea. Follow the composition of the sketch.";
    t = Date.now();
    const ps = gen.generate({ prompts: [1, 2, 3].map((seed) => ({ prompt, seed })), images: [sketch] });
    const arrivals: number[] = [];
    const opts = await Promise.all(ps.map((p) => p.then((r) => (arrivals.push(Date.now() - t), r))));
    log.optionArrivalsMs = arrivals;
    log.optionLatencyMs = opts.map((o) => o.latencyMs);
    opts.forEach((o, i) => writeFileSync(join(shots, `c-live-option${i + 1}.jpg`), o.image.data));

    // Examine: an ellipse over the lighthouse lamp room
    const base = await decode(opts[0]!.image.data);
    const mask: Rgba = { width: base.width, height: base.height, data: new Uint8ClampedArray(base.width * base.height * 4) };
    const cx = base.width * 0.42, cy = base.height * 0.3, rx = base.width * 0.08, ry = base.height * 0.1;
    for (let y = 0; y < base.height; y++)
      for (let x = 0; x < base.width; x++) {
        const on = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1 ? 255 : 0;
        mask.data.set([on, on, on, 255], (y * base.width + x) * 4);
      }
    t = Date.now();
    const [ip] = gen.inpaint({ image: opts[0]!.image.data, mask: await encodePng(mask), prompts: [{ prompt: "The lamp room glows deep red, like a warning light.", seed: 4 }] });
    const inp = await ip!;
    log.inpaintMs = Date.now() - t;
    writeFileSync(join(shots, "c-live-inpaint-mask.png"), await encodePng(mask));
    writeFileSync(join(shots, "c-live-inpaint.png"), inp.image.data);
    const out = await decode(inp.image.data);
    let outside = 0;
    for (let i = 0; i < out.width * out.height; i++)
      if (!mask.data[i * 4] && (out.data[i * 4] !== base.data[i * 4] || out.data[i * 4 + 1] !== base.data[i * 4 + 1] || out.data[i * 4 + 2] !== base.data[i * 4 + 2])) outside++;
    log.inpaintChangedOutsideMask = outside;
    expect(outside).toBe(0);

    t = Date.now();
    const ref = await gen.refine({ prompt: prompt + " Highly detailed.", seed: 1, image: opts[0]!.image.data, refs: [sketch] });
    log.refineMs = Date.now() - t;
    writeFileSync(join(shots, "c-live-refine.jpg"), ref.image.data);

    log.states = states;
    log.costAudSoFar = gen.drainCostAud();
    log.gpu = opts[0]!.gpu;
    console.log(JSON.stringify(log));
    writeFileSync(join(shots, "c-live-run.json"), JSON.stringify({ at: new Date().toISOString(), ...log }, null, 1));
  });
});
