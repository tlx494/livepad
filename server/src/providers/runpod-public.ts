// Image generation on Runpod's public Model API (`https://api.runpod.ai/v2/p-image-2`).
// Pay-per-image, stateless, no GPU warm-up and no worker state: clients never show "starting".
// Reference doc: https://www.runpod.io/blog/getting-started-with-pruna-p-image2-on-runpod
import { readKey, redactSecrets } from "../keys/store.js";
import {
  changedOutside,
  compositeInto,
  crop,
  cropBox,
  decode,
  decodeResized,
  dilateMask,
  edgeMatch,
  encodeJpeg,
  encodePng,
  featherAlpha,
  maskBBox,
  maskFromRgba,
  toJpeg,
  type Box,
  type Rgba,
} from "./runpod-composite.js";
import type { RoundMode } from "../../../shared/src/protocol.js";
import type { GenerateRequest, GenImage, ImageGen, InpaintRequest, Owed, RefineRequest } from "./types.js";

export const PUBLIC_RUNPOD_ENDPOINT = "p-image-2";
export const PUBLIC_RUNPOD_BASE_URL = "https://api.runpod.ai/v2";

export type PImage2Mode = "cost" | "speed" | "quality" | "max";
export type PImage2Megapixels = 0.25 | 0.5 | 1 | 2 | 4 | 8;

/** Pruna list prices on Runpod (USD per image, 2026-12-16); fallback if output.cost is absent. */
export const P_IMAGE_2_PRICES_USD: Record<PImage2Mode, Record<PImage2Megapixels, number>> = {
  cost: { 0.25: 0.001, 0.5: 0.0015, 1: 0.003, 2: 0.006, 4: 0.012, 8: 0.022 },
  speed: { 0.25: 0.003, 0.5: 0.0045, 1: 0.006, 2: 0.009, 4: 0.015, 8: 0.025 },
  quality: { 0.25: 0.005, 0.5: 0.0065, 1: 0.008, 2: 0.014, 4: 0.025, 8: 0.035 },
  max: { 0.25: 0.03, 0.5: 0.03, 1: 0.03, 2: 0.045, 4: 0.06, 8: 0.07 },
};

export interface PublicRunpodSettings {
  apiKey: string;
  endpoint: string;
  baseUrl: string;
  usdToAud: number;
  modes: { live: PImage2Mode; refine: PImage2Mode; inpaint: PImage2Mode };
  megapixels: { live: PImage2Megapixels; refine: PImage2Megapixels; inpaint: PImage2Megapixels };
  /** reference images are downscaled to JPEG data URIs at this long side to stay well under request limits */
  refLongSide: number;
  pollMs: number;
  timeoutMs: number;
  requestTimeoutMs: number;
  feather: number;
}

export const PUBLIC_RUNPOD_DEFAULTS: Omit<PublicRunpodSettings, "apiKey"> = {
  endpoint: PUBLIC_RUNPOD_ENDPOINT,
  baseUrl: PUBLIC_RUNPOD_BASE_URL,
  usdToAud: 1.5162,
  modes: { live: "speed", refine: "quality", inpaint: "quality" },
  megapixels: { live: 1, refine: 2, inpaint: 1 },
  refLongSide: 512,
  pollMs: 1500,
  timeoutMs: 90_000,
  requestTimeoutMs: 30_000,
  feather: 8,
};

export function loadPublicRunpodSettings(configDir: string, over: Partial<PublicRunpodSettings> = {}): PublicRunpodSettings {
  const apiKey = readKey(configDir, "runpod");
  if (!apiKey) throw new Error(`RUNPOD_API_KEY missing in ${configDir}/runpod.env`);
  return { ...PUBLIC_RUNPOD_DEFAULTS, apiKey, ...over };
}

export interface PublicRunpodDeps {
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const STANDARD_RATIOS: readonly [string, number][] = [
  ["1:1", 1],
  ["16:9", 16 / 9],
  ["9:16", 9 / 16],
  ["4:3", 4 / 3],
  ["3:4", 3 / 4],
  ["3:2", 3 / 2],
  ["2:3", 2 / 3],
];

const r16 = (x: number) => Math.max(256, Math.round(x / 16) * 16);

/** Map target pixel dimensions to a standard p-image-2 aspect_ratio or custom dimensions (>= 256). */
export function aspectRatioInput(width: number, height: number): { aspect_ratio: string; width?: number; height?: number } {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const ratio = w / h;
  for (const [label, r] of STANDARD_RATIOS) {
    if (Math.abs(ratio - r) / r <= 0.02) return { aspect_ratio: label };
  }
  // Ensure both sides meet p-image-2's >= 256 minimum while keeping the aspect ratio
  const minSide = Math.min(w, h);
  const scale = minSide < 256 ? 256 / minSide : 1;
  return { aspect_ratio: "custom", width: r16(w * scale), height: r16(h * scale) };
}

interface PublicJobStatus {
  id?: string;
  status?: string;
  executionTime?: number;
  error?: unknown;
  output?: { result?: unknown; image_url?: unknown; cost?: unknown; error?: unknown };
}

const TERMINAL = new Set(["COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"]);
/** An 8 megapixel PNG stays under this. */
const MAX_PICTURE_BYTES = 64 * 1024 * 1024;

/** RunPod answered and took nothing on: no key, no credit, too many requests. */
class Refused extends Error {}

/** An answer's bytes, given up once there are too many. */
async function readPicture(res: Response): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  let n = 0;
  for await (const part of res.body ?? []) {
    n += part.length;
    if (n > MAX_PICTURE_BYTES) throw new Error("runpod public picture is too large");
    parts.push(part);
  }
  return Buffer.concat(parts);
}

function abortError(msg = "cancelled"): Error {
  return Object.assign(new Error(msg), { name: "AbortError" });
}

function errText(e: unknown): string {
  if (typeof e === "string") return e;
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}

function maskCropRgba(mask: Uint8Array, fullW: number, box: Box): Rgba {
  const [x0, y0, x1, y1] = box;
  const w = x1 - x0;
  const h = y1 - y0;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = mask[(y + y0) * fullW + (x + x0)] ? 255 : 0;
      const o = (y * w + x) * 4;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v;
      data[o + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

/**
 * Runpod public Model API provider for `p-image-2`.
 * Deliberately defines no warm(), state, onState(), drainCostAud() or setWorkers() so LiveEngine
 * never warms a GPU or broadcasts "warming" state to clients.
 */
export class PublicRunpodImageGen implements ImageGen {
  readonly name = "runpod-public";
  private doFetch: typeof fetch;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  private base: string;
  private active = new Set<AbortController>();

  constructor(
    private s: PublicRunpodSettings,
    deps: PublicRunpodDeps = {},
  ) {
    this.doFetch = deps.fetch ?? fetch;
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
    this.base = `${s.baseUrl.replace(/\/$/, "")}/${s.endpoint}`;
  }

  cancelAll(): void {
    for (const ac of this.active) ac.abort();
    this.active.clear();
  }

  private linkSignal(external?: AbortSignal): { ac: AbortController; release: () => void } {
    const ac = new AbortController();
    this.active.add(ac);
    const onAbort = () => ac.abort();
    if (external?.aborted) ac.abort();
    else external?.addEventListener("abort", onAbort, { once: true });
    return {
      ac,
      release: () => {
        this.active.delete(ac);
        external?.removeEventListener("abort", onAbort);
      },
    };
  }

  private async api(path: string, method: "GET" | "POST", body: unknown, signal: AbortSignal, limitMs: number): Promise<PublicJobStatus> {
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ended = new Promise<never>((_, fail) => {
      if (signal.aborted) fail(abortError());
      signal.addEventListener("abort", () => fail(abortError()), { once: true });
      timer = setTimeout(() => {
        ac.abort();
        fail(new Error(`runpod public ${method} ${path} timed out after ${limitMs} ms`));
      }, limitMs);
      timer.unref?.();
    });
    ended.catch(() => {});
    try {
      const res = await Promise.race([
        this.doFetch(`${this.base}${path}`, {
          method,
          headers: { authorization: `Bearer ${this.s.apiKey}`, "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: ac.signal,
        }),
        ended,
      ]);
      const text = await Promise.race([res.text(), ended]);
      if (!res.ok) throw new Refused(redactSecrets(`runpod public ${method} ${path} -> HTTP ${res.status}: ${text.slice(0, 300)}`, [this.s.apiKey]));
      return text ? (JSON.parse(text) as PublicJobStatus) : {};
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  }

  private async download(url: string, signal: AbortSignal): Promise<Buffer> {
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ended = new Promise<never>((_, fail) => {
      if (signal.aborted) fail(abortError());
      signal.addEventListener("abort", () => fail(abortError()), { once: true });
      timer = setTimeout(() => {
        ac.abort();
        fail(new Error(`runpod public image download timed out after ${this.s.requestTimeoutMs} ms`));
      }, this.s.requestTimeoutMs);
      timer.unref?.();
    });
    ended.catch(() => {});
    try {
      const res = await Promise.race([this.doFetch(url, { method: "GET", signal: ac.signal }), ended]);
      if (!res.ok) throw new Error(`runpod public image download -> HTTP ${res.status}`);
      return await Promise.race([readPicture(res), ended]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  }

  private cancelJob(id: string): void {
    const ac = new AbortController();
    void this.api(`/cancel/${id}`, "POST", undefined, ac.signal, 5000).catch(() => {});
  }

  private fallbackCostUsd(mode: PImage2Mode, mp: PImage2Megapixels, hasImages: boolean): number {
    const billedMp: PImage2Megapixels = hasImages && mp < 1 ? 1 : mp;
    return P_IMAGE_2_PRICES_USD[mode][billedMp];
  }

  /** What one picture of this kind lists at, for the budget to set aside until its real price is known. */
  priceAud(mode: RoundMode): number {
    const kind = mode === "refine" || mode === "inpaint" ? mode : "live";
    return this.fallbackCostUsd(this.s.modes[kind], this.s.megapixels[kind], true) * this.s.usdToAud;
  }

  /** What a finished job costs. A price of nothing cannot be right, so then it is the list price. */
  private billed(st: PublicJobStatus, listUsd: number): number {
    const cost = st.output?.cost;
    const usd = typeof cost === "number" && Number.isFinite(cost) && cost > 0 ? cost : st.status === "COMPLETED" ? listUsd : 0;
    return usd * this.s.usdToAud;
  }

  /** What a job costs that is let go in this state. Waiting, it can be taken back; started, it is paid for. */
  private letGo(st: PublicJobStatus, listUsd: number): number {
    if (TERMINAL.has(st.status ?? "")) return this.billed(st, listUsd);
    if (st.id) this.cancelJob(st.id);
    return st.status === "IN_QUEUE" ? 0 : listUsd * this.s.usdToAud;
  }

  private async runOne(input: Record<string, unknown>, mode: PImage2Mode, mp: PImage2Megapixels, external?: AbortSignal): Promise<GenImage> {
    const { ac, release } = this.linkSignal(external);
    const started = this.now();
    const deadline = started + this.s.timeoutMs;
    const listUsd = this.fallbackCostUsd(mode, mp, Array.isArray(input.images) && input.images.length > 0);
    let st: PublicJobStatus | undefined;
    /** sent and not answered yet: what it comes to if nobody waits for it */
    let unanswered: (() => Promise<number>) | undefined;
    try {
      if (ac.signal.aborted) throw abortError();
      // The request is not hung up on when the round moves on: RunPod makes the picture and bills it either way, and
      // only its answer has the price, or the id to take a waiting job back with.
      const asked = this.api("/runsync", "POST", { input }, new AbortController().signal, Math.max(this.s.requestTimeoutMs, this.s.timeoutMs));
      unanswered = () => asked.then((x) => this.letGo(x, listUsd), (e: unknown) => (e instanceof Refused ? 0 : listUsd * this.s.usdToAud));
      const left = new Promise<never>((_, fail) => {
        if (ac.signal.aborted) fail(abortError());
        ac.signal.addEventListener("abort", () => fail(abortError()), { once: true });
      });
      left.catch(() => {});
      st = await Promise.race([asked, left]);
      const jobId = st.id;
      while (!TERMINAL.has(st.status ?? "")) {
        if (!jobId) throw new Error("runpod public returned no job id");
        if (this.now() >= deadline) {
          throw new Error(`runpod public job ${jobId} timed out after ${this.now() - started} ms (${st.status})`);
        }
        await Promise.race([this.sleep(this.s.pollMs), left]);
        if (ac.signal.aborted) throw abortError();
        st = await this.api(`/status/${jobId}`, "GET", undefined, ac.signal, this.s.requestTimeoutMs);
      }
      if (st.status !== "COMPLETED") {
        throw new Error(redactSecrets(`runpod public job ${jobId ?? "?"} ${st.status}: ${errText(st.error ?? st.output?.error)}`, [this.s.apiKey]));
      }
      const out = st.output ?? {};
      const resultUrl = [out.result, out.image_url].find((x) => typeof x === "string" && URL.canParse(x) && new URL(x).protocol === "https:") as string | undefined;
      if (!resultUrl) throw new Error(`runpod public job ${jobId ?? "?"} returned no picture address`);
      const image = await this.download(resultUrl, ac.signal);
      return {
        image,
        costAud: this.billed(st, listUsd),
        ...(typeof st.executionTime === "number" ? { gpuMs: st.executionTime } : {}),
      };
    } catch (e) {
      const err = ac.signal.aborted && !(e instanceof Error && e.name === "AbortError") ? abortError() : (e as Error);
      const owed: Owed = st ? { costAud: this.letGo(st, listUsd) } : unanswered ? { costLater: unanswered() } : {};
      throw Object.assign(err, owed);
    } finally {
      release();
    }
  }

  private async toDataUri(buf: Buffer, longSide: number): Promise<string> {
    const jpg = await toJpeg(buf, longSide, 85).catch(() => buf);
    const mime = jpg.length > 2 && jpg[0] === 0xff && jpg[1] === 0xd8 ? "image/jpeg" : "image/png";
    return `data:${mime};base64,${jpg.toString("base64")}`;
  }

  generate(req: GenerateRequest): Promise<GenImage>[] {
    const plan = req.refs ?? { page: Infinity, picture: true };
    const refItems: { buf: Buffer; side: number }[] = [];
    if (plan.page > 0) refItems.push({ buf: req.sketchPng, side: Math.min(this.s.refLongSide, plan.page) });
    if (plan.picture) {
      if (req.underlayPng) refItems.push({ buf: req.underlayPng, side: this.s.refLongSide });
      if (req.referencePng) refItems.push({ buf: req.referencePng, side: this.s.refLongSide });
    }
    for (const n of req.namePngs ?? []) refItems.push({ buf: n, side: this.s.refLongSide });

    const imagesPromise = Promise.all(refItems.slice(0, 10).map((x) => this.toDataUri(x.buf, x.side)));
    const shape = aspectRatioInput(req.width, req.height);
    const mode = this.s.modes.live;
    const mp = this.s.megapixels.live;

    return req.prompts.map(async (prompt, i) => {
      const images = await imagesPromise;
      const input: Record<string, unknown> = {
        prompt,
        mode,
        megapixels: mp,
        output_format: "jpg",
        ...shape,
        ...(images.length ? { images } : {}),
        ...(req.seeds?.[i] !== undefined ? { seed: req.seeds[i] } : {}),
      };
      return this.runOne(input, mode, mp, req.signal);
    });
  }

  async refine(req: RefineRequest): Promise<GenImage> {
    const [optionUri, sketchUri] = await Promise.all([
      this.toDataUri(req.imagePng, 768),
      this.toDataUri(req.sketchPng, this.s.refLongSide),
    ]);
    const shape = aspectRatioInput(req.width, req.height);
    const mode = this.s.modes.refine;
    const mp = this.s.megapixels.refine;
    return this.runOne(
      {
        prompt: req.prompt,
        images: [optionUri, sketchUri],
        mode,
        megapixels: mp,
        output_format: "jpg",
        ...shape,
      },
      mode,
      mp,
      req.signal,
    );
  }

  async inpaint(req: InpaintRequest): Promise<GenImage> {
    const baseImg = await decode(req.imagePng);
    const mask = maskFromRgba(await decode(req.maskPng, baseImg.width, baseImg.height));
    if (!maskBBox(mask, baseImg.width, baseImg.height)) throw new Error("inpaint mask is empty");

    const grow = Math.max(8, Math.round(Math.max(baseImg.width, baseImg.height) * 0.02));
    const bbox = maskBBox(dilateMask(mask, baseImg.width, baseImg.height, grow), baseImg.width, baseImg.height)!;
    const box = cropBox(bbox, baseImg.width, baseImg.height);
    const cropJpeg = await encodeJpeg(crop(baseImg, box), 90);
    const maskCropPng = await encodePng(maskCropRgba(mask, baseImg.width, box));
    const alpha = featherAlpha(mask, baseImg.width, baseImg.height, this.s.feather);

    const images = [`data:image/jpeg;base64,${cropJpeg.toString("base64")}`];
    if (req.sketchPng) images.push(await this.toDataUri(req.sketchPng, this.s.refLongSide));

    const mode = this.s.modes.inpaint;
    const mp = this.s.megapixels.inpaint;
    const r = await this.runOne(
      {
        prompt: req.prompt,
        images,
        mask_image: `data:image/png;base64,${maskCropPng.toString("base64")}`,
        mode,
        megapixels: mp,
        aspect_ratio: "match_input_image",
        output_format: "png",
        ...(req.seed !== undefined ? { seed: req.seed } : {}),
      },
      mode,
      mp,
      req.signal,
    );

    const patch = await decodeResized(r.image, box[2] - box[0], box[3] - box[1]);
    const matched = edgeMatch(baseImg, patch, box, mask, { ringPx: 6, fadePx: Math.max(12, this.s.feather * 2) });
    const out = compositeInto(baseImg, matched, box, alpha);
    if (changedOutside(baseImg, out, mask) !== 0) throw new Error("inpaint composite touched pixels outside the mask");
    return { ...r, image: await encodePng(out) };
  }
}
