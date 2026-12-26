// Image generation on a custom RunPod serverless endpoint (FLUX.2 [klein] 4B worker, see gpu/).
//
// - One job per option, so options arrive one at a time. Each prompt carries its own seed.
// - Worker state: cold -> warming (first job or warm() submitted) -> ready (a job finished) -> cold
//   (idle timeout after the last job, as the endpoint scales to zero). Listeners hear every change.
// - Warm worker: /runsync per job (returns the moment the job is done). Cold: /run + /status polling.
// - A new call in the same lane (live / refine / inpaint) cancels every job of the previous call
//   (/cancel/<id>); the superseded promises reject with an AbortError.
// - Cost by warm time: RunPod bills the worker from start to stop, cold start and idle tail included,
//   so the meter accrues price-per-second x seconds for as long as the state is not cold.
import {
  changedOutside,
  compositeInto,
  crop,
  cropBox,
  dilateMask,
  edgeMatch,
  decode,
  decodeResized,
  encodeJpeg,
  encodePng,
  featherAlpha,
  maskBBox,
  maskFromRgba,
  toJpeg,
} from "./runpod-composite.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readKey } from "../keys/store.js";

export interface RunpodSettings {
  endpointId: string;
  apiKey: string;
  baseUrl: string;
  /** USD per second by GPU name as torch reports it (flex serverless prices) */
  usdPerSecByGpu: Record<string, number>;
  /** price used until the worker reports its GPU, or for an unknown GPU (use the dearest allowed class) */
  defaultUsdPerSec: number;
  /** RunPod's management API (endpoint settings such as max workers) */
  restUrl?: string;
  usdToAud: number;
  /** must match the endpoint's idle timeout */
  idleTimeoutS: number;
  /** status polling interval while a job waits on a cold worker */
  pollMs: number;
  /** per job: warm worker vs possibly cold (image pull + weight copy + load) */
  timeoutMs: { warm: number; cold: number };
  /** one HTTP request (/run, /status, /cancel) gives up after this; /runsync gets its wait plus this */
  requestTimeoutMs?: number;
  longSide: { live: number; refine: number; inpaint: number };
  /** live option steps; 3 looked the same as 4 on the test sketches and is ~0.2 s faster */
  liveSteps: number;
  /** refine steps; klein is distilled for 4, 8 and 16 looked the same at 2x and 4x the time */
  refineSteps: number;
  /** reference images (sketch, underlay, option) are sent as JPEG at this long side; the worker
   * encodes references at 512 px anyway, and payload costs time on every hop */
  refLongSide: number;
  /** batched live jobs: one forward pass ("forward") or prompts one after another in the job ("loop") */
  batchMode?: "forward" | "loop";
}

/** Defaults for a custom serverless GPU endpoint (see gpu/README.md). Prices from the RunPod catalog, 2026-12-10. */
export const RUNPOD_DEFAULTS: Omit<RunpodSettings, "apiKey" | "endpointId"> = {
  baseUrl: "https://api.runpod.ai/v2",
  usdPerSecByGpu: {
    "NVIDIA GeForce RTX 4090": 1.34 / 3600,
    "NVIDIA L4": 0.75 / 3600,
    "NVIDIA RTX A5000": 0.75 / 3600,
    "NVIDIA GeForce RTX 3090": 0.75 / 3600,
  },
  defaultUsdPerSec: 1.34 / 3600,
  usdToAud: 1.5162,
  idleTimeoutS: 300,
  pollMs: 1000,
  timeoutMs: { warm: 30_000, cold: 300_000 },
  longSide: { live: 768, refine: 1280, inpaint: 1024 },
  liveSteps: 3,
  refineSteps: 4,
  refLongSide: 512,
};

export interface GpuConfig {
  endpointId: string;
  baseUrl?: string;
  idleTimeoutS?: number;
}

/** Read custom GPU endpoint settings from <configDir>/gpu.json; undefined if absent or without an endpointId. */
export function readGpuConfig(configDir: string): GpuConfig | undefined {
  const file = join(configDir, "gpu.json");
  if (!existsSync(file)) return undefined;
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
    const obj = raw as Record<string, unknown>;
    const endpointId = typeof obj.endpointId === "string" ? obj.endpointId.trim() : "";
    if (!endpointId) return undefined;
    return {
      endpointId,
      ...(typeof obj.baseUrl === "string" && obj.baseUrl.trim() ? { baseUrl: obj.baseUrl.trim() } : {}),
      ...(typeof obj.idleTimeoutS === "number" && Number.isFinite(obj.idleTimeoutS) && obj.idleTimeoutS > 0 ? { idleTimeoutS: obj.idleTimeoutS } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Settings with the API key from <configDir>/runpod.env and endpointId from <configDir>/gpu.json (or overrides). */
export function loadRunpodSettings(configDir: string, over: Partial<RunpodSettings> = {}): RunpodSettings {
  const apiKey = readKey(configDir, "runpod");
  if (!apiKey) throw new Error(`RUNPOD_API_KEY missing in ${join(configDir, "runpod.env")}`);
  const gpu = readGpuConfig(configDir);
  const endpointId = over.endpointId ?? gpu?.endpointId;
  if (!endpointId) throw new Error(`endpointId missing in ${join(configDir, "gpu.json")}`);
  // LIVEPAD_BATCH_MODE=loop|forward: how a batched live job runs on the worker. Measured on the
  // 4090 (round 2): 3 prompts in one forward pass take as long as 3 passes in a row (3.3 s) and
  // peak at 19.7 GB instead of 18.6 GB, so loop is the default.
  const bm = process.env.LIVEPAD_BATCH_MODE;
  return {
    ...RUNPOD_DEFAULTS,
    ...(gpu ?? {}),
    endpointId,
    apiKey,
    batchMode: bm === "forward" ? "forward" : "loop",
    ...over,
  };
}

export type WorkerState = "cold" | "warming" | "ready";

export interface RunpodImage {
  data: Buffer;
  mime: "image/jpeg" | "image/png";
  seed: number;
}

export interface OptionResult {
  index: number;
  image: RunpodImage;
  /** every image of the job (a batched job returns one per prompt) */
  images?: RunpodImage[];
  jobId: string;
  /** wall time from submit to result, as the server saw it */
  latencyMs: number;
  /** the worker cold-started for this job */
  cold: boolean;
  gpu?: string;
  /** worker-side timings (decode / infer / encode / total) */
  workerTimings?: Record<string, number>;
  executionMs: number;
  delayMs: number;
}

export interface PromptSpec {
  prompt: string;
  seed?: number;
}

interface Common {
  signal?: AbortSignal;
}
export interface RunpodGenerate extends Common {
  /** one option per prompt */
  prompts: PromptSpec[];
  /** the sketch snapshot first, then the picked underlay / a reference render (max 4). JPEG or PNG. */
  images: (Buffer | { image: Buffer; longSide: number })[];
  longSide?: number;
  /** output size; without it the worker takes the shape of the first image (needed when `images` is empty) */
  size?: { width: number; height: number };
  /** default true: this call cancels the previous live call. false: only req.signal cancels it */
  supersede?: boolean;
  /** all prompts in one job (one result each, arriving together) */
  batch?: boolean;
}
export interface RunpodRefine extends Common, PromptSpec {
  /** the chosen option */
  image: Buffer;
  /** extra references, e.g. the sketch snapshot */
  refs?: Buffer[];
  longSide?: number;
  steps?: number;
}
export interface RunpodInpaint extends Common {
  /** the full current image (any format) */
  image: Buffer;
  /** same size or any size (scaled): white / opaque = may change, black / transparent = keep */
  mask: Buffer;
  /** one result per prompt */
  prompts: PromptSpec[];
  refs?: Buffer[];
  /** default true: this call cancels the previous inpaint call. false: only req.signal cancels it */
  supersede?: boolean;
  feather?: number;
}

export interface RunpodGen {
  readonly name: string;
  /** one promise per prompt, each resolving as its option arrives */
  generate(req: RunpodGenerate): Promise<OptionResult>[];
  refine(req: RunpodRefine): Promise<OptionResult>;
  /** composited full images (PNG); pixels outside the mask are identical to the input */
  inpaint(req: RunpodInpaint): Promise<OptionResult>[];
  /** wake the worker (call on the first stroke of a session); resolves when it is ready */
  warm(): Promise<void>;
  readonly state: WorkerState;
  onState(cb: (s: WorkerState) => void): () => void;
  /** AUD accrued by warm time since the previous drain */
  drainCostAud(): number;
  /** cancel everything in flight (session closed, live switched off) */
  cancelAll(): void;
  /**
   * Allow 1 or 2 workers on the endpoint (settings.secondGpu). With 2, live slots that go out as
   * separate jobs run side by side; the spend meter counts both workers while warm.
   */
  setWorkers(n: 1 | 2): Promise<void>;
}

export interface Deps {
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

type Lane = "live" | "refine" | "inpaint" | "warmup";

interface JobStatus {
  id?: string;
  status?: string;
  executionTime?: number;
  delayTime?: number;
  error?: unknown;
  output?: Record<string, unknown> & { error?: unknown };
}

const TERMINAL = new Set(["COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"]);

export function abortError(msg = "superseded or cancelled"): Error {
  return Object.assign(new Error(msg), { name: "AbortError" });
}

/**
 * Warm-time cost meter. Accrues usdPerSec x seconds while the worker is not cold.
 * The worker is assumed warm until idleTimeout after the last job ended (nothing in flight).
 */
export class WarmMeter {
  private since?: number; // start of the not-yet-drained warm stretch
  private pendingUsd = 0;
  constructor(private usdPerSec: number) {}
  setPrice(usdPerSec: number, now: number) {
    this.accrue(now);
    this.usdPerSec = usdPerSec;
  }
  start(now: number) {
    if (this.since === undefined) this.since = now;
  }
  stop(at: number) {
    this.accrue(at);
    this.since = undefined;
  }
  private accrue(now: number) {
    if (this.since === undefined) return;
    this.pendingUsd += (Math.max(0, now - this.since) / 1000) * this.usdPerSec;
    this.since = now;
  }
  drainUsd(now: number): number {
    this.accrue(now);
    const v = this.pendingUsd;
    this.pendingUsd = 0;
    return v;
  }
}

export function createRunpodGen(s: RunpodSettings, deps: Deps = {}): RunpodGen {
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms).unref());
  const clearTimer = deps.clearTimer ?? ((t: unknown) => clearTimeout(t as NodeJS.Timeout));
  const base = `${s.baseUrl.replace(/\/$/, "")}/${s.endpointId}`;

  const lanes = new Map<Lane, AbortController>();
  const listeners = new Set<(st: WorkerState) => void>();
  const meter = new WarmMeter(s.defaultUsdPerSec);
  let workers: 1 | 2 = 1;
  let state: WorkerState = "cold";
  let inFlight = 0;
  let lastEndAt: number | undefined;
  let coldTimer: unknown;
  let warmPromise: Promise<void> | undefined;

  function setState(next: WorkerState) {
    if (next === state) return;
    state = next;
    for (const cb of listeners) cb(state);
  }

  function scheduleCold() {
    if (coldTimer !== undefined) clearTimer(coldTimer);
    coldTimer = undefined;
    if (inFlight > 0 || lastEndAt === undefined) return;
    const coldAt = lastEndAt + s.idleTimeoutS * 1000;
    coldTimer = setTimer(() => {
      coldTimer = undefined;
      checkCold(coldAt);
    }, Math.max(0, coldAt - now()));
  }

  function checkCold(coldAt: number) {
    if (inFlight > 0 || lastEndAt === undefined || lastEndAt + s.idleTimeoutS * 1000 !== coldAt) return;
    meter.stop(coldAt);
    setState("cold");
  }

  /** Lazily notice that the idle timeout passed (timers may be late or absent in tests). */
  function refresh() {
    if (state !== "cold" && inFlight === 0 && lastEndAt !== undefined && now() >= lastEndAt + s.idleTimeoutS * 1000) {
      checkCold(lastEndAt + s.idleTimeoutS * 1000);
    }
  }

  /**
   * One HTTP call. It always ends: an abort rejects at once (even if the request does
   * not notice it) and a request with no answer times out. A hung request would
   * otherwise keep the job in flight, the worker "warm" and the spend meter running.
   */
  async function api(path: string, method: "GET" | "POST", body?: unknown, signal?: AbortSignal): Promise<JobStatus> {
    const wait = Number(/[?&]wait=(\d+)/.exec(path)?.[1] ?? 0);
    const limit = wait + (s.requestTimeoutMs ?? 20_000);
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => ac.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const ended = new Promise<never>((_, fail) => {
      if (signal?.aborted) fail(abortError());
      signal?.addEventListener("abort", () => fail(abortError()), { once: true });
      timer = setTimeout(() => {
        ac.abort();
        fail(new Error(`runpod ${method} ${path.split("?")[0]} did not answer in ${limit} ms`));
      }, limit);
      timer.unref?.();
    });
    ended.catch(() => {});
    try {
      const res = await Promise.race([
        doFetch(`${base}${path}`, {
          method,
          headers: { authorization: `Bearer ${s.apiKey}`, "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: ac.signal,
        }),
        ended,
      ]);
      return await Promise.race([parse(res, method, path), ended]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async function parse(res: Response, method: string, path: string): Promise<JobStatus> {
    const text = await res.text();
    if (!res.ok) throw new Error(`runpod ${method} ${path.split("?")[0]} -> HTTP ${res.status}: ${text.slice(0, 300)}`);
    return text ? (JSON.parse(text) as JobStatus) : {};
  }

  function cancelJob(id: string) {
    api(`/cancel/${id}`, "POST").catch(() => {});
  }

  /** Controllers of calls that opted out of lane superseding; cancelAll still reaches them. */
  const detached = new Set<AbortController>();

  /** New controller for a lane call; aborts the previous call in that lane (unless supersede is false). */
  function laneController(lane: Lane, external?: AbortSignal, supersede = true): AbortController {
    const ac = new AbortController();
    if (supersede) {
      lanes.get(lane)?.abort();
      lanes.set(lane, ac);
    } else detached.add(ac);
    if (external?.aborted) ac.abort();
    external?.addEventListener("abort", () => ac.abort(), { once: true });
    return ac;
  }

  async function runJob(input: Record<string, unknown>, ac: AbortController, index: number): Promise<OptionResult> {
    refresh();
    const started = now();
    const wasCold = state === "cold";
    const warm = state === "ready";
    if (wasCold) {
      meter.start(started);
      setState("warming");
    }
    inFlight++;
    if (coldTimer !== undefined) clearTimer(coldTimer);
    coldTimer = undefined;
    const deadline = started + (warm ? s.timeoutMs.warm : s.timeoutMs.cold);
    let jobId: string | undefined;
    let reachedWorker = false;
    const onAbort = () => jobId && cancelJob(jobId);
    ac.signal.addEventListener("abort", onAbort);
    try {
      if (ac.signal.aborted) throw abortError();
      let st = warm
        ? await api(`/runsync?wait=${Math.min(s.timeoutMs.warm, 90_000)}`, "POST", { input }, ac.signal)
        : await api(`/run`, "POST", { input }, ac.signal);
      jobId = st.id;
      if (ac.signal.aborted) throw abortError();
      while (!TERMINAL.has(st.status ?? "")) {
        if (!jobId) throw new Error("runpod returned no job id");
        if (st.status === "IN_PROGRESS") reachedWorker = true;
        if (now() >= deadline) {
          cancelJob(jobId);
          throw new Error(`runpod job ${jobId} timed out after ${now() - started} ms (${st.status})`);
        }
        await sleep(state === "ready" ? Math.min(s.pollMs, 250) : s.pollMs);
        if (ac.signal.aborted) throw abortError();
        st = await api(`/status/${jobId}`, "GET", undefined, ac.signal);
        if (ac.signal.aborted) throw abortError();
      }
      reachedWorker = reachedWorker || (st.executionTime ?? 0) > 0 || st.status === "COMPLETED";
      if (st.status !== "COMPLETED") throw new Error(`runpod job ${jobId} ${st.status}: ${errText(st.error ?? st.output?.error)}`);
      const out = st.output ?? {};
      if (out.error) throw new Error(`runpod worker error: ${errText(out.error)}`);
      const gpu = typeof out.gpu === "string" ? out.gpu : undefined;
      if (gpu) meter.setPrice((s.usdPerSecByGpu[gpu] ?? s.defaultUsdPerSec) * workers, now());
      const seeds = Array.isArray(out.seeds) ? (out.seeds as number[]) : [];
      const all = Array.isArray(out.images) ? (out.images as string[]) : [];
      const b64 = all[0];
      if (input.mode !== "warmup" && !b64) throw new Error(`runpod job ${jobId} returned no image`);
      const mime = out.format === "png" ? ("image/png" as const) : ("image/jpeg" as const);
      return {
        index,
        image: { data: Buffer.from(b64 ?? "", "base64"), mime, seed: seeds[0] ?? 0 },
        ...(all.length > 1 ? { images: all.map((x, i) => ({ data: Buffer.from(x, "base64"), mime, seed: seeds[i] ?? 0 })) } : {}),
        jobId: jobId ?? "",
        latencyMs: now() - started,
        cold: out.first_job_on_worker === true,
        gpu,
        workerTimings: (out.timings_ms as Record<string, number> | undefined) ?? undefined,
        executionMs: st.executionTime ?? 0,
        delayMs: st.delayTime ?? 0,
      };
    } catch (e) {
      if (ac.signal.aborted && !(e instanceof Error && e.name === "AbortError")) throw abortError();
      throw e;
    } finally {
      ac.signal.removeEventListener("abort", onAbort);
      inFlight--;
      // Conservative for the budget: even a job cancelled in the queue may have woken a worker that
      // now bills until the idle timeout, so the meter keeps running until then either way.
      lastEndAt = now();
      if (reachedWorker) setState("ready");
      scheduleCold();
    }
  }

  const b64 = (b: Buffer) => b.toString("base64");
  /** A picture may name a smaller side of its own: the less the model sees of the sketch, the freer it is (live/amount.ts). */
  const refsJpeg = async (bufs: (Buffer | { image: Buffer; longSide: number })[], longSide = s.refLongSide) =>
    (await Promise.all(bufs.map((b) => (Buffer.isBuffer(b) ? toJpeg(b, longSide, 85).catch(() => b) : toJpeg(b.image, Math.min(longSide, b.longSide), 85).catch(() => b.image))))).map(b64);

  function generate(req: RunpodGenerate): Promise<OptionResult>[] {
    const ac = laneController("live", req.signal, req.supersede ?? true);
    const images = refsJpeg(req.images.slice(0, 4));
    if (req.batch && req.prompts.length > 1) {
      const job = (async () =>
        runJob(
          {
            mode: "generate",
            prompts: req.prompts.map((p) => p.prompt),
            seeds: req.prompts.map((p, i) => p.seed ?? i + 1),
            images: await images,
            long_side: req.longSide ?? s.longSide.live,
            steps: s.liveSteps,
            ...(req.size ?? {}),
            ...(s.batchMode ? { batch_mode: s.batchMode } : {}),
          },
          ac,
          0,
        ))();
      if (req.supersede === false) void job.then(() => detached.delete(ac), () => detached.delete(ac));
      return req.prompts.map((_p, i) =>
        job.then((r) => {
          const img = r.images?.[i] ?? (i === 0 ? r.image : undefined);
          if (!img) throw new Error(`runpod batch job ${r.jobId} returned ${r.images?.length ?? 1} images for ${req.prompts.length} prompts`);
          return { ...r, index: i, image: img, executionMs: Math.round(r.executionMs / req.prompts.length) };
        }),
      );
    }
    const jobs = req.prompts.map(async (p, i) =>
      runJob(
        {
          mode: "generate",
          prompt: p.prompt,
          n: 1,
          images: await images,
          long_side: req.longSide ?? s.longSide.live,
          steps: s.liveSteps,
          ...(req.size ?? {}),
          ...(p.seed === undefined ? {} : { seed: p.seed }),
        },
        ac,
        i,
      ),
    );
    if (req.supersede === false) void Promise.allSettled(jobs).then(() => detached.delete(ac));
    return jobs;
  }

  async function refine(req: RunpodRefine): Promise<OptionResult> {
    const ac = laneController("refine", req.signal);
    const [option, ...refs] = await refsJpeg([req.image, ...(req.refs ?? [])].slice(0, 4), 768);
    return runJob(
      {
        mode: "refine",
        prompt: req.prompt,
        n: 1,
        images: [option!, ...refs],
        long_side: req.longSide ?? s.longSide.refine,
        steps: req.steps ?? s.refineSteps,
        ...(req.seed === undefined ? {} : { seed: req.seed }),
      },
      ac,
      0,
    );
  }

  function inpaint(req: RunpodInpaint): Promise<OptionResult>[] {
    const ac = laneController("inpaint", req.signal, req.supersede ?? true);
    const prep = (async () => {
      const baseImg = await decode(req.image);
      const mask = maskFromRgba(await decode(req.mask, baseImg.width, baseImg.height));
      if (!maskBBox(mask, baseImg.width, baseImg.height)) throw new Error("inpaint mask is empty");
      // the crop is taken around the lasso grown by a margin, so the model sees the whole object
      const grow = Math.max(8, Math.round(Math.max(baseImg.width, baseImg.height) * 0.02));
      const bbox = maskBBox(dilateMask(mask, baseImg.width, baseImg.height, grow), baseImg.width, baseImg.height)!;
      const box = cropBox(bbox, baseImg.width, baseImg.height);
      const cropJpeg = await encodeJpeg(crop(baseImg, box), 90);
      const alpha = featherAlpha(mask, baseImg.width, baseImg.height, req.feather ?? 8);
      return { baseImg, mask, box, cropJpeg, alpha };
    })();
    const jobs = req.prompts.map(async (p, i) => {
      const { baseImg, mask, box, cropJpeg, alpha } = await prep;
      const r = await runJob(
        {
          mode: "inpaint",
          prompt: p.prompt,
          n: 1,
          image: b64(cropJpeg),
          images: await refsJpeg((req.refs ?? []).slice(0, 3)),
          long_side: s.longSide.inpaint,
          ...(p.seed === undefined ? {} : { seed: p.seed }),
        },
        ac,
        i,
      );
      const patch = await decodeResized(r.image.data, box[2] - box[0], box[3] - box[1]);
      // no halo: the patch's colour at the lasso edge is matched to the ring around it first
      const out = compositeInto(baseImg, edgeMatch(baseImg, patch, box, mask, { ringPx: 6, fadePx: Math.max(12, (req.feather ?? 8) * 2) }), box, alpha);
      if (changedOutside(baseImg, out, mask) !== 0) throw new Error("inpaint composite touched pixels outside the mask");
      return { ...r, image: { data: await encodePng(out), mime: "image/png" as const, seed: r.image.seed } };
    });
    if (req.supersede === false) void Promise.allSettled(jobs).then(() => detached.delete(ac));
    return jobs;
  }

  function warm(): Promise<void> {
    refresh();
    if (state === "ready") return Promise.resolve();
    if (warmPromise) return warmPromise;
    const ac = laneController("warmup");
    warmPromise = runJob({ mode: "warmup" }, ac, 0)
      .then(() => undefined)
      .finally(() => (warmPromise = undefined));
    return warmPromise;
  }

  return {
    name: "runpod",
    generate,
    refine,
    inpaint,
    warm,
    get state() {
      refresh();
      return state;
    },
    onState(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    drainCostAud() {
      refresh();
      return meter.drainUsd(now()) * s.usdToAud;
    },
    cancelAll() {
      for (const ac of [...lanes.values(), ...detached]) ac.abort();
      lanes.clear();
      detached.clear();
    },
    async setWorkers(n) {
      // rest.runpod.io does not resolve from the Mac (gpu/README.md); the v2 management API takes the same PATCH
      const url = `${(s.restUrl ?? "https://api.runpod.io/v2").replace(/\/$/, "")}/serverless/${s.endpointId}`;
      const headers = { authorization: `Bearer ${s.apiKey}`, "content-type": "application/json" };
      // the PATCH takes the endpoint's own shape (workers: {max, min, idleTimeout, ...}); the rest is
      // read first so idleTimeout and min stay as they are (a bare workersMax was refused with 422)
      const cur = await doFetch(url, { method: "GET", headers });
      if (!cur.ok) throw new Error(`runpod: reading the endpoint failed: HTTP ${cur.status}`);
      const ep = (await cur.json()) as { workers?: Record<string, unknown> };
      const res = await doFetch(url, { method: "PATCH", headers, body: JSON.stringify({ workers: { ...(ep.workers ?? {}), max: n } }) });
      if (!res.ok) throw new Error(`runpod: setting max workers to ${n} failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
      workers = n;
      meter.setPrice(s.defaultUsdPerSec * n, now());
    },
  };
}

function errText(e: unknown): string {
  if (typeof e === "string") return e;
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}
