import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { encodePng, decode, type Rgba, changedOutside, maskFromRgba } from "../../src/providers/runpod-composite.js";
import { PublicRunpodImageGen, aspectRatioInput, type PublicRunpodSettings } from "../../src/providers/runpod-public.js";
import type { ImageGen } from "../../src/providers/types.js";
import { defaultConfig } from "../../src/config.js";
import { BudgetGuard } from "../../src/live/budget.js";
import { LiveEngine } from "../../src/live/engine.js";
import { RoundRunner } from "../../src/live/rounds.js";
import { StubDirector, StubStt } from "../../src/providers/stub.js";
import { SessionStore } from "../../src/session/store.js";
import { line } from "../helpers.js";
import { tempDir } from "../tmp.js";
import type { ClientMessage, ServerMessage } from "../../../shared/src/protocol.js";

function solid(w: number, h: number, rgb: [number, number, number]): Rgba {
  const img: Rgba = { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
  for (let i = 0; i < w * h; i++) img.data.set([...rgb, 255], i * 4);
  return img;
}

const baseSettings: PublicRunpodSettings = {
  apiKey: "rpa_test_key_9999",
  endpoint: "p-image-2",
  baseUrl: "https://api.test/v2",
  usdToAud: 1.5,
  modes: { live: "speed", refine: "quality", inpaint: "quality" },
  megapixels: { live: 1, refine: 2, inpaint: 1 },
  refLongSide: 512,
  pollMs: 5,
  timeoutMs: 5000,
  requestTimeoutMs: 2000,
  feather: 6,
};

describe("PublicRunpodImageGen (p-image-2)", () => {
  it("maps standard ratios cleanly and clamps custom sizes >= 256", () => {
    expect(aspectRatioInput(576, 768)).toEqual({ aspect_ratio: "3:4" });
    expect(aspectRatioInput(768, 768)).toEqual({ aspect_ratio: "1:1" });
    expect(aspectRatioInput(1280, 720)).toEqual({ aspect_ratio: "16:9" });
    expect(aspectRatioInput(200, 100)).toEqual({ aspect_ratio: "custom", width: 512, height: 256 });
  });

  it("generate sends one request per prompt, polls IN_PROGRESS, downloads result, and reports costAud", async () => {
    const outPng = await encodePng(solid(32, 48, [10, 180, 40]));
    const calls: { url: string; body?: Record<string, unknown> }[] = [];
    let polls = 0;
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith("https://img.test/")) return new Response(new Uint8Array(outPng), { status: 200, headers: { "content-type": "image/png" } });
      const body = init?.body ? (JSON.parse(String(init.body)) as { input: Record<string, unknown> }) : undefined;
      calls.push({ url: u, ...(body ? { body: body.input } : {}) });
      if (u.endsWith("/runsync") && calls.length === 1) {
        return new Response(JSON.stringify({ id: "job-1", status: "IN_PROGRESS" }), { status: 200 });
      }
      if (u.includes("/status/job-1")) {
        polls++;
        return new Response(JSON.stringify({ id: "job-1", status: "COMPLETED", executionTime: 1400, output: { result: "https://img.test/1.png", cost: 0.006 } }), { status: 200 });
      }
      return new Response(JSON.stringify({ id: "job-2", status: "COMPLETED", executionTime: 1100, output: { result: "https://img.test/2.png", cost: 0.006 } }), { status: 200 });
    }) as typeof fetch;

    const gen: ImageGen = new PublicRunpodImageGen(baseSettings, { fetch: fakeFetch, sleep: async () => {} });
    expect(gen.name).toBe("runpod-public");
    expect(gen.warm).toBeUndefined();
    expect(gen.state).toBeUndefined();
    expect(gen.onState).toBeUndefined();
    expect(gen.drainCostAud).toBeUndefined();

    const sketch = await encodePng(solid(60, 80, [255, 255, 255]));
    const jobs = gen.generate({ prompts: ["first", "second"], seeds: [11, 22], sketchPng: sketch, width: 576, height: 768 });
    expect(jobs).toHaveLength(2);
    const results = await Promise.all(jobs);
    expect(polls).toBe(1);
    expect(results[0]!.costAud).toBeCloseTo(0.009);
    expect(results[1]!.costAud).toBeCloseTo(0.009);
    expect(results[0]!.gpuMs).toBe(1400);
    const runs = calls.filter((c) => c.url.endsWith("/runsync"));
    expect(runs).toHaveLength(2);
    expect(runs[0]!.body).toMatchObject({ prompt: "first", mode: "speed", megapixels: 1, aspect_ratio: "3:4", seed: 11, output_format: "jpg" });
    expect((runs[0]!.body!.images as string[])[0]).toMatch(/^data:image\/jpeg;base64,/);
  });

  it("omits images when refs asks for page=0 and picture=false", async () => {
    const outPng = await encodePng(solid(16, 16, [1, 2, 3]));
    const inputs: Record<string, unknown>[] = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).startsWith("https://img.test/")) return new Response(new Uint8Array(outPng), { status: 200 });
      inputs.push((JSON.parse(String(init!.body)) as { input: Record<string, unknown> }).input);
      return new Response(JSON.stringify({ id: "j", status: "COMPLETED", output: { result: "https://img.test/x.png", cost: 0.006 } }), { status: 200 });
    }) as typeof fetch;

    const gen = new PublicRunpodImageGen(baseSettings, { fetch: fakeFetch });
    const sketch = await encodePng(solid(32, 32, [255, 255, 255]));
    await Promise.all(gen.generate({ prompts: ["free"], sketchPng: sketch, width: 512, height: 512, refs: { page: 0, picture: false } }));
    expect(inputs[0]!.images).toBeUndefined();
  });

  it("refine sends option + sketch at quality mode and 2 megapixels", async () => {
    const outPng = await encodePng(solid(64, 64, [20, 30, 40]));
    let sent: Record<string, unknown> | undefined;
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).startsWith("https://img.test/")) return new Response(new Uint8Array(outPng), { status: 200 });
      sent = (JSON.parse(String(init!.body)) as { input: Record<string, unknown> }).input;
      return new Response(JSON.stringify({ id: "jr", status: "COMPLETED", output: { result: "https://img.test/r.png", cost: 0.014 } }), { status: 200 });
    }) as typeof fetch;

    const gen = new PublicRunpodImageGen(baseSettings, { fetch: fakeFetch });
    const img = await encodePng(solid(64, 64, [200, 200, 200]));
    const r = await gen.refine({ prompt: "crisp render", imagePng: img, sketchPng: img, width: 1024, height: 1024 });
    expect(sent).toMatchObject({ mode: "quality", megapixels: 2, aspect_ratio: "1:1" });
    expect(sent!.images as string[]).toHaveLength(2);
    expect(r.costAud).toBeCloseTo(0.021);
  });

  it("inpaint sends cropped image + mask_image and keeps pixels outside mask bit-for-bit identical", async () => {
    const W = 64, H = 64;
    const base = solid(W, H, [15, 45, 210]);
    const mask = solid(W, H, [0, 0, 0]);
    for (let y = 12; y < 52; y++) for (let x = 12; x < 52; x++) mask.data.set([255, 255, 255, 255], (y * W + x) * 4);
    const patchPng = await encodePng(solid(64, 64, [240, 30, 20]));
    let sent: Record<string, unknown> | undefined;
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).startsWith("https://img.test/")) return new Response(new Uint8Array(patchPng), { status: 200 });
      sent = (JSON.parse(String(init!.body)) as { input: Record<string, unknown> }).input;
      return new Response(JSON.stringify({ id: "ji", status: "COMPLETED", output: { result: "https://img.test/i.png", cost: 0.008 } }), { status: 200 });
    }) as typeof fetch;

    const gen = new PublicRunpodImageGen(baseSettings, { fetch: fakeFetch });
    const res = await gen.inpaint({
      prompt: "red sphere",
      imagePng: await encodePng(base),
      maskPng: await encodePng(mask),
      width: W,
      height: H,
    });
    expect(sent).toMatchObject({ mode: "quality", megapixels: 1, aspect_ratio: "match_input_image" });
    expect(typeof sent!.mask_image).toBe("string");
    expect(sent!.mask_image).toMatch(/^data:image\/png;base64,/);
    expect(res.costAud).toBeCloseTo(0.012);

    const out = await decode(res.image);
    expect(changedOutside(base, out, maskFromRgba(mask))).toBe(0);
    // Centre inside mask changed toward red
    const c = (32 * W + 32) * 4;
    expect(out.data[c]!).toBeGreaterThan(200);
    expect(out.data[c + 2]!).toBeLessThan(60);
  });

  it("never triggers gpu warming state in LiveEngine and charges per-picture cost into BudgetGuard", async () => {
    const outPng = await encodePng(solid(32, 32, [90, 90, 90]));
    const fakeFetch = (async (url: string | URL | Request) => {
      if (String(url).startsWith("https://img.test/")) return new Response(new Uint8Array(outPng), { status: 200 });
      return new Response(JSON.stringify({ id: "jg", status: "COMPLETED", output: { result: "https://img.test/g.png", cost: 0.008 } }), { status: 200 });
    }) as typeof fetch;

    const dir = tempDir("lp-pub-eng-");
    const cfg = defaultConfig({ LIVEPAD_DATA_DIR: dir });
    cfg.scheduler = { minIntervalMs: 60_000, penIdleMs: 60_000, maxWaitMs: 60_000, lassoWaitMs: 60_000, speechHoldMs: 60_000, trivialPoints: 2 };
    const store = new SessionStore(dir);
    const budget = new BudgetGuard({ sessionAud: 3, dayAud: 8 }, join(dir, "budget-day.json"), () => "2026-12-24");
    const gen = new PublicRunpodImageGen(baseSettings, { fetch: fakeFetch });
    const runner = new RoundRunner(cfg, new StubDirector(0), gen, budget);
    const engine = new LiveEngine(cfg, runner, budget, new StubStt(), gen);
    try {
      const s = store.create({ title: "Public" });
      const msgs: ServerMessage[] = [];
      s.on("broadcast", (m: ServerMessage) => msgs.push(m));
      engine.attach(s);
      s.emit("client.join", "phone");
      s.handle({ v: 1, type: "stroke.add", stroke: line(100, 100, 400, 400, Date.now() - 200, Date.now(), { id: "st_1", pageId: s.state.currentPageId }) } as ClientMessage, "c");
      await runner.live(s);
      expect(msgs.filter((m) => m.type === "gpu" && m.state === "warming")).toHaveLength(0);
      expect(s.state.gpu).toBe("cold");
      expect(s.state.budget.sessionAud).toBeCloseTo(3 * 0.008 * 1.5, 4);
      expect(s.state.budget.dayAud).toBeCloseTo(3 * 0.008 * 1.5, 4);
    } finally {
      engine.stop();
    }
  });
});
