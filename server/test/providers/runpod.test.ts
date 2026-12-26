import { describe, expect, it } from "vitest";
import { createRunpodGen, WarmMeter, type RunpodSettings, type WorkerState } from "../../src/providers/runpod.js";
import { decode, encodePng, type Rgba } from "../../src/providers/runpod-composite.js";

const PNG = Buffer.from("fake-png");
const b64 = (s: string) => Buffer.from(s).toString("base64");

function settings(over: Partial<RunpodSettings> = {}): RunpodSettings {
  return {
    endpointId: "ep1",
    apiKey: "k",
    baseUrl: "https://api.test/v2",
    usdPerSecByGpu: { "NVIDIA GeForce RTX 4090": 0.0004, "NVIDIA L4": 0.0002 },
    defaultUsdPerSec: 0.0004,
    usdToAud: 1.5,
    idleTimeoutS: 300,
    pollMs: 10,
    timeoutMs: { warm: 1000, cold: 5000 },
    longSide: { live: 768, refine: 1280, inpaint: 1024 },
    refineSteps: 8,
    liveSteps: 3,
    refLongSide: 512,
    ...over,
  };
}

interface Call { url: string; method: string; body?: { input: Record<string, unknown> } }
const path = (c: Call) => c.url.replace("https://api.test/v2/ep1", "");

function fakeFetch(route: (c: Call) => unknown | Promise<unknown>) {
  const calls: Call[] = [];
  const fn = async (url: string | URL | Request, init?: RequestInit) => {
    const c: Call = { url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    const res = await route(c);
    return new Response(JSON.stringify(res), { status: 200 });
  };
  return { fn: fn as typeof fetch, calls };
}

const done = (output: Record<string, unknown> = {}, id = "j", executionTime = 1200) => ({
  id,
  status: "COMPLETED",
  executionTime,
  delayTime: 300,
  output: { gpu: "NVIDIA GeForce RTX 4090", first_job_on_worker: false, format: "jpeg", seeds: [5], images: [b64("img")], ...output },
});

/** Manual clock + timers. */
function clock() {
  let t = 0;
  const timers: { at: number; fn: () => void }[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
    setTimer: (fn: () => void, ms: number) => {
      const h = { at: t + ms, fn };
      timers.push(h);
      return h;
    },
    clearTimer: (h: unknown) => {
      const i = timers.indexOf(h as (typeof timers)[number]);
      if (i >= 0) timers.splice(i, 1);
    },
    advance(ms: number) {
      t += ms;
      for (const h of timers.filter((x) => x.at <= t)) {
        timers.splice(timers.indexOf(h), 1);
        h.fn();
      }
    },
  };
}

describe("WarmMeter", () => {
  it("accrues price x seconds while warm and nothing after stop", () => {
    const m = new WarmMeter(0.001);
    m.start(0);
    expect(m.drainUsd(10_000)).toBeCloseTo(0.01);
    m.stop(20_000);
    expect(m.drainUsd(100_000)).toBeCloseTo(0.01);
    expect(m.drainUsd(200_000)).toBe(0);
  });
  it("switches price mid-stretch", () => {
    const m = new WarmMeter(0.001);
    m.start(0);
    m.setPrice(0.002, 1000);
    expect(m.drainUsd(2000)).toBeCloseTo(0.001 + 0.002);
  });
});

describe("runpod provider", () => {
  it("generate: one job per prompt with its own seed; the sketch and refs go as base64; options resolve one by one", async () => {
    const f = fakeFetch((c) => (path(c) === "/run" ? { id: `j${c.body!.input.seed}`, status: "IN_QUEUE" } : done({ seeds: [Number(c.url.slice(-1))], images: [b64("o" + c.url.slice(-1))] }, c.url.slice(-2))));
    const k = clock();
    const gen = createRunpodGen(settings(), { fetch: f.fn, ...k });
    const ps = gen.generate({ prompts: [{ prompt: "a", seed: 1 }, { prompt: "b", seed: 2 }, { prompt: "c", seed: 3 }], images: [PNG, Buffer.from("ref")] });
    expect(ps).toHaveLength(3);
    const rs = await Promise.all(ps);
    expect(rs.map((r) => r.image.data.toString())).toEqual(["o1", "o2", "o3"]);
    expect(rs.map((r) => r.index)).toEqual([0, 1, 2]);
    const runs = f.calls.filter((c) => path(c) === "/run");
    expect(runs).toHaveLength(3);
    expect(runs[0]!.body!.input).toMatchObject({ mode: "generate", prompt: "a", n: 1, seed: 1, long_side: 768, steps: 3, images: [PNG.toString("base64"), b64("ref")] });
    expect(runs[2]!.body!.input).toMatchObject({ prompt: "c", seed: 3 });
  });

  it("generate with batch: one job carries every prompt and seed; each slot resolves with its own image", async () => {
    const f = fakeFetch((c) => (path(c) === "/run" ? { id: "jb", status: "IN_QUEUE" } : done({ seeds: [11, 12], images: [b64("x1"), b64("x2")], batch: "forward" }, "jb", 2000)));
    const k = clock();
    const gen = createRunpodGen(settings({ batchMode: "loop" }), { fetch: f.fn, ...k });
    const ps = gen.generate({ prompts: [{ prompt: "a", seed: 11 }, { prompt: "b", seed: 12 }], images: [PNG], batch: true });
    const rs = await Promise.all(ps);
    expect(rs.map((r) => [r.index, r.image.data.toString(), r.image.seed, r.executionMs])).toEqual([
      [0, "x1", 11, 1000],
      [1, "x2", 12, 1000],
    ]);
    const runs = f.calls.filter((c) => path(c) === "/run");
    expect(runs).toHaveLength(1);
    expect(runs[0]!.body!.input).toMatchObject({ mode: "generate", prompts: ["a", "b"], seeds: [11, 12], long_side: 768, steps: 3, batch_mode: "loop" });
    expect(runs[0]!.body!.input).not.toHaveProperty("prompt");
  });

  it("state goes cold -> warming -> ready -> cold after the idle timeout, with callbacks", async () => {
    const f = fakeFetch((c) => (path(c) === "/run" ? { id: "j", status: "IN_QUEUE" } : done()));
    const k = clock();
    const gen = createRunpodGen(settings(), { fetch: f.fn, ...k });
    const seen: WorkerState[] = [];
    gen.onState((s) => seen.push(s));
    expect(gen.state).toBe("cold");
    await gen.warm();
    expect(gen.state).toBe("ready");
    expect((f.calls[0]!.body!.input as { mode: string }).mode).toBe("warmup");
    k.advance(299_000);
    expect(gen.state).toBe("ready");
    k.advance(2_000);
    expect(gen.state).toBe("cold");
    expect(seen).toEqual(["warming", "ready", "cold"]);
  });

  it("warm() is a no-op when ready and shares one in-flight warmup", async () => {
    const f = fakeFetch((c) => (path(c) === "/run" ? { id: "w", status: "IN_QUEUE" } : done({ images: [] })));
    const gen = createRunpodGen(settings(), { fetch: f.fn, ...clock() });
    await Promise.all([gen.warm(), gen.warm()]);
    await gen.warm();
    expect(f.calls.filter((c) => path(c) === "/run")).toHaveLength(1);
  });

  it("uses /runsync once ready and falls back to /status polling when runsync returns early", async () => {
    let n = 0;
    const f = fakeFetch((c) => {
      if (path(c) === "/run") return { id: "w", status: "IN_QUEUE" };
      if (path(c) === "/status/w") return done({ images: [] }, "w");
      if (path(c).startsWith("/runsync")) return { id: "j1", status: "IN_PROGRESS" };
      if (path(c) === "/status/j1") return ++n < 2 ? { id: "j1", status: "IN_PROGRESS" } : done({ images: [b64("y")] }, "j1");
      throw new Error("unexpected " + c.url);
    });
    const gen = createRunpodGen(settings(), { fetch: f.fn, ...clock() });
    await gen.warm();
    const [p] = gen.generate({ prompts: [{ prompt: "p" }], images: [PNG] });
    expect((await p!).image.data.toString()).toBe("y");
    expect(f.calls.map(path)).toEqual(["/run", "/status/w", "/runsync?wait=1000", "/status/j1", "/status/j1"]);
  });

  it("cost accrues by warm time: from first submit until idle timeout after the last job, at the reported GPU price", async () => {
    const k = clock();
    const f = fakeFetch((c) => {
      if (path(c) === "/run") return { id: "j", status: "IN_QUEUE" };
      return done({ gpu: "NVIDIA L4" });
    });
    const gen = createRunpodGen(settings(), { fetch: f.fn, ...k });
    // cold job: poll sleeps advance the clock by 10 ms once
    await Promise.all(gen.generate({ prompts: [{ prompt: "p" }], images: [PNG] }));
    k.advance(60_000);
    const mid = gen.drainCostAud();
    // 10 ms at the default price before the GPU was known, then 60 s at the L4 price
    expect(mid).toBeCloseTo((0.01 * 0.0004 + 60 * 0.0002) * 1.5, 5);
    k.advance(10 * 60_000); // past the 300 s idle timeout
    expect(gen.state).toBe("cold");
    expect(gen.drainCostAud()).toBeCloseTo(240 * 0.0002 * 1.5, 5);
    expect(gen.drainCostAud()).toBe(0);
  });

  it("refine sends the option first, refine size and steps", async () => {
    const f = fakeFetch((c) => (path(c) === "/run" ? { id: "r", status: "IN_QUEUE" } : done()));
    const gen = createRunpodGen(settings(), { fetch: f.fn, ...clock() });
    await gen.refine({ prompt: "p", seed: 9, image: Buffer.from("opt"), refs: [PNG] });
    expect(f.calls[0]!.body!.input).toMatchObject({ mode: "refine", n: 1, seed: 9, long_side: 1280, steps: 8, images: [b64("opt"), PNG.toString("base64")] });
  });

  it("inpaint sends only the crop as JPEG and composites the result inside the mask", async () => {
    const W = 200, H = 160;
    const baseRgba: Rgba = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4) };
    for (let i = 0; i < W * H; i++) baseRgba.data.set([(i * 7) % 256, (i * 13) % 256, 90, 255], i * 4);
    const maskRgba: Rgba = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4) };
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const on = (x - 100) ** 2 + (y - 80) ** 2 < 30 ** 2 ? 255 : 0;
        maskRgba.data.set([on, on, on, 255], (y * W + x) * 4);
      }
    const red: Rgba = { width: 64, height: 64, data: new Uint8ClampedArray(64 * 64 * 4) };
    for (let i = 0; i < 64 * 64; i++) red.data.set([240, 0, 0, 255], i * 4);
    const redPng = (await encodePng(red)).toString("base64");
    let sentCrop: { width: number; height: number } | undefined;
    const f = fakeFetch(async (c) => {
      if (path(c) === "/run") {
        sentCrop = await decode(Buffer.from(c.body!.input.image as string, "base64"));
        return { id: "i", status: "IN_QUEUE" };
      }
      return done({ images: [redPng] });
    });
    const gen = createRunpodGen(settings(), { fetch: f.fn, ...clock() });
    const [p] = gen.inpaint({ image: await encodePng(baseRgba), mask: await encodePng(maskRgba), prompts: [{ prompt: "red", seed: 4 }] });
    const r = await p!;
    expect(r.image.mime).toBe("image/png");
    expect(f.calls[0]!.body!.input).toMatchObject({ mode: "inpaint", prompt: "red", seed: 4, n: 1 });
    expect(f.calls[0]!.body!.input.mask).toBeUndefined();
    expect(sentCrop!.width).toBeLessThan(W + 1);
    const out = await decode(r.image.data);
    let outside = 0;
    for (let i = 0; i < W * H; i++) {
      if (maskRgba.data[i * 4]) continue;
      if (out.data[i * 4] !== baseRgba.data[i * 4] || out.data[i * 4 + 1] !== baseRgba.data[i * 4 + 1]) outside++;
    }
    expect(outside).toBe(0);
    const centre = (80 * W + 100) * 4;
    // the centre keeps the patch's colour (the edge match fades out before it)
    Array.from(out.data.slice(centre, centre + 3)).forEach((v, k) => expect(Math.abs(v - [240, 0, 0][k]!)).toBeLessThanOrEqual(3));
  });

  it("setWorkers patches the endpoint's workers.max, keeping its other worker settings (a bare workersMax is refused with 422)", async () => {
    const f = fakeFetch((c) => (c.method === "GET" ? { id: "ep1", workers: { idleTimeout: 300, initTimeout: 900, max: 1, min: 0 } } : { id: "ep1" }));
    const gen = createRunpodGen(settings(), { fetch: f.fn, ...clock() });
    await gen.setWorkers(2);
    expect(f.calls.map((c) => [c.method, c.url])).toEqual([
      ["GET", "https://api.runpod.io/v2/serverless/ep1"],
      ["PATCH", "https://api.runpod.io/v2/serverless/ep1"],
    ]);
    expect(f.calls[1]!.body).toEqual({ workers: { idleTimeout: 300, initTimeout: 900, max: 2, min: 0 } });
  });

  it("rejects with the worker error when the job fails or the handler returns an error", async () => {
    const f1 = fakeFetch((c) => (path(c) === "/run" ? { id: "j", status: "IN_QUEUE" } : { id: "j", status: "FAILED", error: "CUDA out of memory", executionTime: 10 }));
    const g1 = createRunpodGen(settings(), { fetch: f1.fn, ...clock() });
    await expect(g1.generate({ prompts: [{ prompt: "p" }], images: [PNG] })[0]).rejects.toThrow(/CUDA out of memory/);
    const f2 = fakeFetch(() => ({ id: "j", status: "COMPLETED", executionTime: 5, output: { error: "prompt is required" } }));
    const g2 = createRunpodGen(settings(), { fetch: f2.fn, sleep: () => new Promise((r) => setTimeout(r, 1)) });
    await expect(g2.generate({ prompts: [{ prompt: "p" }], images: [PNG] })[0]).rejects.toThrow(/prompt is required/);
  });

  it("times out, cancels the remote job and rejects", async () => {
    const f = fakeFetch((c) => (path(c) === "/run" ? { id: "jt", status: "IN_QUEUE" } : path(c).startsWith("/cancel/") ? {} : { id: "jt", status: "IN_QUEUE" }));
    const gen = createRunpodGen(settings({ pollMs: 1000 }), { fetch: f.fn, ...clock() });
    await expect(gen.generate({ prompts: [{ prompt: "p" }], images: [PNG] })[0]).rejects.toThrow(/timed out/);
    expect(f.calls.some((c) => c.method === "POST" && path(c) === "/cancel/jt")).toBe(true);
  });

  it("a new live round cancels every job of the previous one; those reject with AbortError", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let n = 0;
    const f = fakeFetch(async (c) => {
      if (path(c) === "/run") return { id: `j${++n}`, status: "IN_QUEUE" };
      if (path(c).startsWith("/cancel/")) return {};
      if (path(c) === "/status/j1" || path(c) === "/status/j2") {
        await gate;
        return { status: "IN_QUEUE" };
      }
      return done({ images: [b64("new")] });
    });
    const gen = createRunpodGen(settings(), { fetch: f.fn, ...clock() });
    const old = gen.generate({ prompts: [{ prompt: "o1" }, { prompt: "o2" }], images: [PNG] });
    // both are at the provider: on a slow machine a fixed wait let the new round take the first id
    while (!["/status/j1", "/status/j2"].every((x) => f.calls.some((c) => path(c) === x))) await new Promise((r) => setTimeout(r, 1));
    const fresh = gen.generate({ prompts: [{ prompt: "new" }], images: [PNG] });
    release();
    for (const p of old) await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect((await fresh[0]!).image.data.toString()).toBe("new");
    expect(f.calls.filter((c) => path(c).startsWith("/cancel/")).map(path).sort()).toEqual(["/cancel/j1", "/cancel/j2"]);
  });

  it("an external AbortSignal and cancelAll cancel jobs", async () => {
    const ac = new AbortController();
    const f = fakeFetch((c) => {
      if (path(c) === "/run") return { id: "ja", status: "IN_QUEUE" };
      if (path(c).startsWith("/cancel/")) return {};
      ac.abort();
      return { id: "ja", status: "IN_QUEUE" };
    });
    const gen = createRunpodGen(settings(), { fetch: f.fn, ...clock() });
    await expect(gen.generate({ prompts: [{ prompt: "p" }], images: [PNG], signal: ac.signal })[0]).rejects.toMatchObject({ name: "AbortError" });
    expect(f.calls.some((c) => path(c) === "/cancel/ja")).toBe(true);

    const f2 = fakeFetch((c) => (path(c) === "/run" ? { id: "jb", status: "IN_QUEUE" } : path(c).startsWith("/cancel/") ? {} : { status: "IN_QUEUE" }));
    const g2 = createRunpodGen(settings(), { fetch: f2.fn, sleep: () => new Promise((r) => setTimeout(r, 1)) });
    const p = g2.refine({ prompt: "p", image: PNG });
    await new Promise((r) => setTimeout(r, 2));
    g2.cancelAll();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
  });

  it("an abort rejects at once even when the HTTP request never returns", async () => {
    const ac = new AbortController();
    const hung = (async () => new Promise<Response>(() => {})) as unknown as typeof fetch;
    const gen = createRunpodGen(settings(), { fetch: hung, sleep: () => new Promise((r) => setTimeout(r, 1)) });
    const p = gen.generate({ prompts: [{ prompt: "p" }], images: [PNG], signal: ac.signal, supersede: false })[0]!;
    await new Promise((r) => setTimeout(r, 5));
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
  });

  it("a request that never answers times out, so the job ends and the worker can go cold", async () => {
    const hung = (async () => new Promise<Response>(() => {})) as unknown as typeof fetch;
    const states: WorkerState[] = [];
    const gen = createRunpodGen(settings({ requestTimeoutMs: 30, timeoutMs: { warm: 50, cold: 100 } }), { fetch: hung, sleep: () => new Promise((r) => setTimeout(r, 1)) });
    gen.onState((x) => states.push(x));
    await expect(gen.generate({ prompts: [{ prompt: "p" }], images: [PNG] })[0]).rejects.toThrow(/did not answer/);
  });

  it("sends real reference images as JPEG with the long side cut to refLongSide", async () => {
    const big: Rgba = { width: 1000, height: 800, data: new Uint8ClampedArray(1000 * 800 * 4).fill(255) };
    const f = fakeFetch((c) => (path(c) === "/run" ? { id: "g", status: "IN_QUEUE" } : done()));
    const gen = createRunpodGen(settings(), { fetch: f.fn, ...clock() });
    await Promise.all(gen.generate({ prompts: [{ prompt: "p" }], images: [await encodePng(big)] }));
    const sent = Buffer.from((f.calls[0]!.body!.input.images as string[])[0]!, "base64");
    expect(sent.subarray(0, 2).toString("hex")).toBe("ffd8"); // JPEG magic
    const img = await decode(sent);
    expect([img.width, img.height]).toEqual([512, 410]);
  });

  it("sends the API key as a bearer token", async () => {
    let auth = "";
    const fn = (async (_u: string, init?: RequestInit) => {
      auth = new Headers(init?.headers).get("authorization") ?? "";
      return new Response(JSON.stringify(done()));
    }) as unknown as typeof fetch;
    const gen = createRunpodGen(settings({ apiKey: "secret" }), { fetch: fn, ...clock() });
    await gen.refine({ prompt: "p", image: PNG });
    expect(auth).toBe("Bearer secret");
  });
});
