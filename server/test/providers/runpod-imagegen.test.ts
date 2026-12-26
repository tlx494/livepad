import { describe, expect, it } from "vitest";
import { RunpodImageGen } from "../../src/providers/runpod-imagegen.js";
import type { RunpodSettings } from "../../src/providers/runpod.js";
import { decode, encodeJpeg, encodePng, type Rgba } from "../../src/providers/runpod-composite.js";

const settings: RunpodSettings = {
  endpointId: "ep1",
  apiKey: "k",
  baseUrl: "https://api.test/v2",
  usdPerSecByGpu: { "NVIDIA GeForce RTX 4090": 0.0004 },
  defaultUsdPerSec: 0.0004,
  usdToAud: 1.5,
  idleTimeoutS: 300,
  pollMs: 10,
  timeoutMs: { warm: 1000, cold: 5000 },
  longSide: { live: 768, refine: 1280, inpaint: 1024 },
  liveSteps: 3,
  refineSteps: 4,
  refLongSide: 512,
};

function solid(w: number, h: number, rgb: [number, number, number]): Rgba {
  const img: Rgba = { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
  for (let i = 0; i < w * h; i++) img.data.set([...rgb, 255], i * 4);
  return img;
}

interface Call { path: string; input?: Record<string, unknown> }

function fake(images: string, execMs = 1000) {
  const calls: Call[] = [];
  let t = 0;
  let n = 0;
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as { input: Record<string, unknown> }) : undefined;
    const path = String(url).replace("https://api.test/v2/ep1", "");
    calls.push({ path, ...(body ? { input: body.input } : {}) });
    t += execMs; // each call moves the clock, so warm time accrues
    const res = path === "/run" ? { id: `j${++n}`, status: "IN_QUEUE" } : { id: "j", status: "COMPLETED", executionTime: execMs, delayTime: 10, output: { gpu: "NVIDIA GeForce RTX 4090", format: "jpeg", seeds: [1], images: [images] } };
    return new Response(JSON.stringify(res), { status: 200 });
  }) as typeof fetch;
  return { fn, calls, now: () => t };
}

describe("RunpodImageGen (server ImageGen adapter)", () => {
  it("generate sends sketch, underlay and reference, returns the worker's JPEG and charges warm time", async () => {
    const jpeg = (await encodeJpeg(solid(48, 32, [10, 200, 30]), 90)).toString("base64");
    const f = fake(jpeg);
    const gen = new RunpodImageGen(settings, { fetch: f.fn, now: f.now, sleep: async () => {}, setTimer: () => 0, clearTimer: () => {} });
    const png = await encodePng(solid(40, 30, [255, 255, 255]));
    const out = await Promise.all(gen.generate({ prompts: ["a", "b"], sketchPng: png, underlayPng: png, referencePng: png, width: 768, height: 576 }));
    expect(out).toHaveLength(2);
    expect(out[0]!.image.toString("base64")).toBe(jpeg);
    expect((await decode(out[0]!.image)).width).toBe(48);
    expect(out[0]!.gpuMs).toBe(1000);
    const runs = f.calls.filter((c) => c.path === "/run");
    expect(runs).toHaveLength(2);
    expect(runs[0]!.input).toMatchObject({ mode: "generate", prompt: "a", long_side: 768 });
    expect(runs[0]!.input!.images as string[]).toHaveLength(3);
    const total = out.reduce((a, g) => a + g.costAud, 0);
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThan(0.0004 * 1.5 * (f.now() / 1000) + 1e-9);
  });

  it("sends only the references the amount asks for (round 5 G)", async () => {
    const f = fake((await encodeJpeg(solid(8, 8, [1, 2, 3]), 90)).toString("base64"));
    const gen = new RunpodImageGen(settings, { fetch: f.fn, now: f.now, sleep: async () => {}, setTimer: () => 0, clearTimer: () => {} });
    const png = await encodePng(solid(600, 800, [255, 255, 255]));
    const one = { prompts: ["a"], sketchPng: png, underlayPng: png, width: 576, height: 768 };
    for (const refs of [{ page: 512, picture: true }, { page: 128, picture: false }, { page: 0, picture: false }]) await Promise.all(gen.generate({ ...one, refs }));
    const runs = f.calls.filter((c) => c.input?.mode === "generate").map((c) => (c.input!.images as string[] | undefined) ?? []);
    expect(runs.map((x) => x.length)).toEqual([2, 1, 0]);
    const small = await decode(Buffer.from(runs[1]![0]!, "base64"));
    expect(Math.max(small.width, small.height)).toBe(128);
  });

  it("refine caps the long side at the measured refine size", async () => {
    const f = fake((await encodeJpeg(solid(16, 16, [1, 2, 3]), 90)).toString("base64"));
    const gen = new RunpodImageGen(settings, { fetch: f.fn, now: f.now, sleep: async () => {}, setTimer: () => 0, clearTimer: () => {} });
    const png = await encodePng(solid(20, 20, [255, 255, 255]));
    await gen.refine({ prompt: "p", imagePng: png, sketchPng: png, width: 1536, height: 1536 });
    expect(f.calls.find((c) => c.path === "/run")!.input).toMatchObject({ mode: "refine", long_side: 1280 });
  });

  it("inpaint calls from one round run as one batch, so none cancels another, and keep pixels outside the mask", async () => {
    const W = 64, H = 64;
    const base = solid(W, H, [0, 0, 255]);
    const mask = solid(W, H, [0, 0, 0]);
    for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) mask.data.set([255, 255, 255, 255], (y * W + x) * 4);
    const f = fake((await encodePng(solid(32, 32, [255, 0, 0]))).toString("base64"));
    const gen = new RunpodImageGen(settings, { fetch: f.fn, now: f.now, sleep: async () => {}, setTimer: () => 0, clearTimer: () => {} });
    const imagePng = await encodePng(base);
    const maskPng = await encodePng(mask);
    const sketchPng = imagePng;
    const out = await Promise.all(["one", "two"].map((prompt) => gen.inpaint({ prompt, imagePng, maskPng, sketchPng, width: W, height: H })));
    expect(f.calls.some((c) => c.path.startsWith("/cancel"))).toBe(false);
    expect(f.calls.filter((c) => c.input).map((c) => c.input!.prompt).sort()).toEqual(["one", "two"]);
    for (const g of out) {
      const img = await decode(g.image);
      expect(Array.from(img.data.slice(0, 3))).toEqual([0, 0, 255]);
      const c = (32 * W + 32) * 4;
      // the centre keeps the patch's colour (the edge match fades out before it)
    Array.from(img.data.slice(c, c + 3)).forEach((v, k) => expect(Math.abs(v - [255, 0, 0][k]!)).toBeLessThanOrEqual(3));
    }
  });

  it("passes one seed per prompt", async () => {
    const f = fake((await encodeJpeg(solid(16, 16, [1, 2, 3]), 90)).toString("base64"));
    const gen = new RunpodImageGen(settings, { fetch: f.fn, now: f.now, sleep: async () => {}, setTimer: () => 0, clearTimer: () => {} });
    const png = await encodePng(solid(20, 20, [255, 255, 255]));
    await Promise.all(gen.generate({ prompts: ["a", "b"], seeds: [11, 22], sketchPng: png, width: 64, height: 64 }));
    const runs = f.calls.filter((c) => c.path === "/run").map((c) => [c.input!.prompt, c.input!.seed]);
    expect(runs.sort()).toEqual([["a", 11], ["b", 22]]);
  });

  it("calls that carry their own signal do not cancel each other (fast option, then the other slots)", async () => {
    const f = fake((await encodeJpeg(solid(16, 16, [1, 2, 3]), 90)).toString("base64"));
    const gen = new RunpodImageGen(settings, { fetch: f.fn, now: f.now, sleep: async () => {}, setTimer: () => 0, clearTimer: () => {} });
    const png = await encodePng(solid(20, 20, [255, 255, 255]));
    const ac = new AbortController();
    const first = gen.generate({ prompts: ["fast"], sketchPng: png, width: 64, height: 64, signal: ac.signal });
    const rest = gen.generate({ prompts: ["b", "c"], sketchPng: png, width: 64, height: 64, signal: ac.signal });
    const all = await Promise.allSettled([...first, ...rest]);
    expect(all.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
  });

  it("aborting the caller's signal cancels that call's jobs", async () => {
    const f = fake((await encodeJpeg(solid(16, 16, [1, 2, 3]), 90)).toString("base64"));
    const gen = new RunpodImageGen(settings, { fetch: f.fn, now: f.now, sleep: async () => {}, setTimer: () => 0, clearTimer: () => {} });
    const png = await encodePng(solid(20, 20, [255, 255, 255]));
    const ac = new AbortController();
    const jobs = gen.generate({ prompts: ["x"], sketchPng: png, width: 64, height: 64, signal: ac.signal });
    ac.abort();
    const [r] = await Promise.allSettled(jobs);
    expect(r!.status).toBe("rejected");
  });
});
