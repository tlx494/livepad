// RunPod image generation behind the server's ImageGen interface (providers/types.ts).
// The RunPod client itself lives in ./runpod.ts; this file only adapts requests and results:
// - sketch, underlay and reference become the worker's reference images;
// - results pass through as the worker sent them (JPEG for live and refine, PNG composites for inpaint);
// - a request with its own signal never cancels another (the round runner owns cancellation);
// - each result carries the warm-GPU time accrued since the last result, in AUD, so the budget
//   guard sees the real cost (RunPod bills the worker's whole warm time, idle tail included);
// - inpaint calls made in the same tick for the same image and mask become one batch, so the
//   provider's "new call supersedes the old one" rule does not cancel a round's own options.
import { createRunpodGen, type Deps, type OptionResult, type RunpodGen, type RunpodSettings, type WorkerState } from "./runpod.js";
import type { GenerateRequest, GenImage, ImageGen, InpaintRequest, RefineRequest } from "./types.js";

interface PendingInpaint {
  req: InpaintRequest;
  resolve: (g: GenImage) => void;
  reject: (e: unknown) => void;
}

export class RunpodImageGen implements ImageGen {
  readonly name = "runpod";
  readonly gen: RunpodGen;
  private batch: PendingInpaint[] = [];

  constructor(
    private settings: RunpodSettings,
    deps: Deps = {},
  ) {
    this.gen = createRunpodGen(settings, deps);
  }

  /** Start a worker ahead of the first round (session open, pen down). Costs warm time. */
  warm(): Promise<void> {
    return this.gen.warm();
  }

  get state(): WorkerState {
    return this.gen.state;
  }

  onState(cb: (s: WorkerState) => void): () => void {
    return this.gen.onState(cb);
  }

  /** Warm time not yet charged to any result (for example the idle tail after the last round). */
  setWorkers(n: 1 | 2): Promise<void> {
    return this.gen.setWorkers(n);
  }

  drainCostAud(): number {
    return this.gen.drainCostAud();
  }

  cancelAll(): void {
    this.gen.cancelAll();
  }

  private toGen(r: OptionResult): GenImage {
    return { image: r.image.data, costAud: this.gen.drainCostAud(), gpuMs: r.executionMs };
  }

  generate(req: GenerateRequest): Promise<GenImage>[] {
    // the worker takes at most 4 references: sketch, underlay, reference, then name pictures
    const plan = req.refs ?? { page: Infinity, picture: true };
    const page = plan.page > 0 ? { image: req.sketchPng, longSide: plan.page } : undefined;
    const pictures = plan.picture ? [req.underlayPng, req.referencePng] : [];
    const images = [page, ...pictures, ...(req.namePngs ?? [])].filter((b) => !!b).slice(0, 4);
    return this.gen
      .generate({
        prompts: req.prompts.map((prompt, i) => (req.seeds?.[i] === undefined ? { prompt } : { prompt, seed: req.seeds[i]! })),
        images,
        longSide: Math.max(req.width, req.height),
        // named, because without a reference the worker would not know the page's shape
        size: { width: req.width, height: req.height },
        ...(req.signal ? { signal: req.signal, supersede: false } : {}),
        ...(req.batch ? { batch: true } : {}),
      })
      .map((p) => p.then((r) => this.toGen(r)));
  }

  async refine(req: RefineRequest): Promise<GenImage> {
    const r = await this.gen.refine({
      prompt: req.prompt,
      image: req.imagePng,
      refs: [req.sketchPng],
      // klein 4B at 1536 px has not been measured on a 24 GB worker; 1280 has (18.6 GB peak)
      longSide: Math.min(Math.max(req.width, req.height), this.settings.longSide.refine),
      ...(req.signal ? { signal: req.signal } : {}),
    });
    return this.toGen(r);
  }

  inpaint(req: InpaintRequest): Promise<GenImage> {
    return new Promise((resolve, reject) => {
      if (this.batch.length === 0) queueMicrotask(() => this.flush());
      this.batch.push({ req, resolve, reject });
    });
  }

  private flush(): void {
    const all = this.batch;
    this.batch = [];
    const groups = new Map<string, PendingInpaint[]>();
    const ids = new Map<Buffer, number>();
    const id = (b: Buffer) => ids.get(b) ?? (ids.set(b, ids.size), ids.size - 1);
    for (const p of all) {
      const key = `${id(p.req.imagePng)}:${id(p.req.maskPng)}:${p.req.sketchPng ? id(p.req.sketchPng) : "-"}`;
      groups.set(key, [...(groups.get(key) ?? []), p]);
    }
    for (const group of groups.values()) {
      const first = group[0]!.req;
      let jobs: Promise<GenImage>[];
      try {
        jobs = this.gen
          .inpaint({
            image: first.imagePng,
            mask: first.maskPng,
            refs: first.sketchPng ? [first.sketchPng] : [],
            prompts: group.map((p) => (p.req.seed === undefined ? { prompt: p.req.prompt } : { prompt: p.req.prompt, seed: p.req.seed })),
            // a round's own signal cancels its jobs; inpaint option 0 goes out before the director's
            // options, so a later call of the same round must not supersede it
            ...(first.signal ? { signal: first.signal, supersede: false } : {}),
          })
          .map((p) => p.then((r) => this.toGen(r)));
      } catch (e) {
        group.forEach((p) => p.reject(e));
        continue;
      }
      jobs.forEach((j, i) => j.then(group[i]!.resolve, group[i]!.reject));
    }
  }
}
