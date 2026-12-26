// Stub providers so the whole live loop runs with no accounts or GPUs:
// the director turns intents into prompt strings, the image generator
// recolours the snapshot with a label after a delay, STT emits nothing.
import { compositeMasked, stubVariant } from "../render/snapshot.js";
import type { Director, DirectorInput, GenImage, ImageGen, Stt } from "./types.js";

const STYLES = ["pencil sketch", "clean ink line art", "flat colour concept", "soft painted render"];

export class StubDirector implements Director {
  readonly name = "stub";
  constructor(private priceAud = 0) {}

  async direct(input: DirectorInput) {
    const said = input.intents.map((i) => i.summary).filter(Boolean).join("; ");
    const base = said || "the sketch as drawn";
    const prompts = Array.from({ length: input.n }, (_, k) => `${base} (${STYLES[k % STYLES.length]}, ${input.mode})`);
    return { prompts, costAud: this.priceAud };
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("aborted"));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new Error("aborted"));
    });
  });
}

export class StubImageGen implements ImageGen {
  readonly name = "stub";
  constructor(
    private delayMs = 1000,
    private price = { live: 0, refine: 0, inpaint: 0 },
  ) {}

  generate(req: Parameters<ImageGen["generate"]>[0]): Promise<GenImage>[] {
    return req.prompts.map(async (_p, i) => {
      // stagger slightly so options visibly stream in one by one
      await sleep(this.delayMs + i * 150, req.signal);
      return { image: await stubVariant(req.sketchPng, i, `option ${i + 1}, stub`), costAud: this.price.live };
    });
  }

  async refine(req: Parameters<ImageGen["refine"]>[0]): Promise<GenImage> {
    await sleep(this.delayMs, req.signal);
    return { image: await stubVariant(req.imagePng, 3, "refined, stub"), costAud: this.price.refine };
  }

  async inpaint(req: Parameters<ImageGen["inpaint"]>[0]): Promise<GenImage> {
    await sleep(this.delayMs, req.signal);
    const edited = await stubVariant(req.imagePng, 1, "inpaint, stub");
    return { image: await compositeMasked(req.imagePng, edited, req.maskPng), costAud: this.price.inpaint };
  }
}

export class StubStt implements Stt {
  readonly name = "stub";
  start() {
    return { write: () => {}, end: async () => {} };
  }
}
