// Provider interfaces. Real providers (RunPod image gen, STT, director model)
// plug in behind these; stubs live in ./stub.ts. Every call reports its cost
// in AUD so the budget guard can count spend per call.
import type { Intent, RoundMode, Segment, Word } from "../../../shared/src/protocol.js";

// ---- Director: snapshot + intents -> option prompts ----

export interface DirectorInput {
  mode: RoundMode;
  /** clean snapshot PNG: strokes since the last pick over the reference / picked image, ~1092 px */
  snapshotPng: Buffer;
  /** with a picture under new ink: the picture faded and the ink bold and black */
  inkPng?: Buffer;
  /** same snapshot with numbered stroke-group boxes (G1, G2) and the Examine lasso dashed */
  boxedPng: Buffer;
  /** close-up of the newest intent when its box is small on the page (about under 15 %) */
  cropPng?: Buffer;
  /** label of the intent the crop shows ("I4") */
  cropOf?: string;
  referencePng?: Buffer;
  underlayPng?: Buffer;
  intents: Intent[];
  /** intents as text with times and open/settled state (fusion.intentsAsText); labels I1..In match `intents` */
  intentsText: string;
  /** final segments that are new or changed since the previous director call on this page, oldest first */
  newSegments: Segment[];
  /** round 6: the design's title now, when the AI gave it */
  title?: string;
  /** the page brief the previous call wrote, if any */
  brief?: string;
  /** the project's names and terms, spelled right */
  glossary?: string[];
  /** the prompt each slot had in the previous round on this page (index = slot), so slots keep their line */
  slotPrompts?: string[];
  /** set when an option is picked as the page's underlay: every slot becomes a small variation on it */
  picked?: { prompt?: string };
  /** number of option prompts wanted (slots 0..n-1) */
  n: number;
  /** the session's project (website mockups get grey bars for text) */
  project?: string;
  /** the project's names with what each looks like, if known (names/), for the prompts */
  names?: { name: string; looks?: string }[];
  /** how much to change, 0..100, when he set or locked it (round 5 G); absent = the director judges it by looking */
  amount?: number;
  /** what the amount was last round, so an unchanged page keeps it */
  lastAmount?: number;
  /** what the mood sliders ask of the picture, in words with their strength */
  asks?: { low: string; high: string; value: number; say: string }[];
  /** 1 = option 0 is already being made from the first look: write the others only (prompts[0] comes back empty) */
  from?: number;
  /** called with the amount as soon as the reply holds it, before the first onPrompt */
  onAmount?: (amount: number) => void;
  /** called once per slot as soon as its prompt is complete (streamed replies), before direct() resolves */
  onPrompt?: (slot: number, prompt: string) => void;
  signal?: AbortSignal;
}

export interface DirectorOutput {
  /** one prompt per slot, length n */
  prompts: string[];
  /** how much to change, as the director judged it (or the one it was given) */
  amount?: number;
  /** at most 40 words: what the page is and its style; kept per page for the next call */
  brief?: string;
  /** intents with summaries rewritten by the model, if it did */
  intents?: Intent[];
  /** 2 to 4 words naming the page, on the first call on a page */
  title?: string;
  costAud: number;
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number; firstTextMs?: number };
}

export interface Director {
  readonly name: string;
  direct(input: DirectorInput): Promise<DirectorOutput>;
  /**
   * The first look (round 5 G): one quick small call that writes option 0 alone, so the first picture of a round
   * is a real reading of the drawing and still comes at once. Rejects when it fails or runs late.
   */
  look?(input: DirectorInput): Promise<LookOutput>;
}

export interface LookOutput {
  prompt: string;
  amount: number;
  costAud: number;
}

// ---- Mood reading: the sliders ----

export interface MoodInput {
  /** the page as the image model gets it: ink over the picked picture */
  snapshotPng: Buffer;
  /** what he has said and typed on this page, oldest first */
  words: string[];
  /** the director's line on what the page is */
  brief?: string;
  sliders: { id: string; low: string; high: string; value: number; fixed: boolean }[];
  menu: { low: string; high: string }[];
  signal?: AbortSignal;
}

/** Raw answer; live/steer.ts decides what of it reaches the row. */
export interface MoodReading {
  mood: string;
  sliders: { id?: string; low: string; high: string; value: number }[];
  menu: { low: string; high: string }[];
}

export interface MoodReader {
  readonly name: string;
  read(input: MoodInput): Promise<MoodReading & { costAud: number }>;
  /** two ends for a slider he typed ("more like a 70s poster") and where the picture stands on it now */
  custom(text: string, input: MoodInput): Promise<{ low: string; high: string; value: number; costAud: number }>;
}

/**
 * What a paid call that failed or was let go still costs: `costAud` when it is known, `costLater` when the provider
 * has yet to say. Any error of a provider may carry one of them.
 */
export interface Owed {
  costAud?: number;
  costLater?: Promise<number>;
}

// ---- Image generation ----

export interface GenImage {
  /** JPEG or PNG bytes (the round runner stores JPEG) */
  image: Buffer;
  costAud: number;
  /** GPU time the provider reported for this image, if it knows */
  gpuMs?: number;
}

export interface GenerateRequest {
  /** one image per prompt */
  prompts: string[];
  /** the page as drawn (clean snapshot PNG) */
  sketchPng: Buffer;
  /** the picked option under the strokes, if any */
  underlayPng?: Buffer;
  /** Claude's pushed reference image for this page, if any */
  referencePng?: Buffer;
  /**
   * Round 5 G: what the model gets to look at (live/amount.ts). page: long side the sketch is sent at, 0 = not at
   * all; picture: the underlay and reference go along on their own. Absent: everything at full reference size.
   */
  refs?: { page: number; picture: boolean };
  /** pictures of names mentioned this round (names/), after the other references */
  namePngs?: Buffer[] | undefined;
  /** one seed per prompt (stable per slot per page), if the provider takes seeds */
  seeds?: number[];
  /** output size in px */
  width: number;
  height: number;
  /** the caller cancels through this; a provider must not let one call cancel another that has a signal */
  signal?: AbortSignal;
  /** several prompts in one GPU job (results arrive together) instead of one job per prompt */
  batch?: boolean;
}

export interface RefineRequest {
  prompt: string;
  /** the option being refined */
  imagePng: Buffer;
  /** current strokes over it */
  sketchPng: Buffer;
  width: number;
  height: number;
  signal?: AbortSignal;
}

export interface InpaintRequest {
  prompt: string;
  /** the current high-fidelity image (picked underlay) */
  imagePng: Buffer;
  /** same size; white = may change, black = keep. Result must keep black pixels identical. */
  maskPng: Buffer;
  /** the page's sketch as a second reference (left out for inpaint option 0, see rounds.ts) */
  sketchPng?: Buffer;
  seed?: number;
  width: number;
  height: number;
  signal?: AbortSignal;
}

export type GpuState = "cold" | "warming" | "ready";

export interface ImageGen {
  readonly name: string;
  /** One promise per prompt, so options can stream to clients as each finishes. */
  generate(req: GenerateRequest): Promise<GenImage>[];
  refine(req: RefineRequest): Promise<GenImage>;
  inpaint(req: InpaintRequest): Promise<GenImage>;
  /** Providers on a GPU that scales to zero: start a worker ahead of the first round. */
  warm?(): Promise<void>;
  readonly state?: GpuState;
  onState?(cb: (s: GpuState) => void): () => void;
  /** list price of one picture in a round of this kind, in AUD; absent when the GPU's time is what costs */
  priceAud?(mode: RoundMode): number;
  /** spend (warm time) accrued since the last drain, in AUD */
  drainCostAud?(): number;
  /** allow a second GPU worker (settings.secondGpu) or go back to one */
  setWorkers?(n: 1 | 2): Promise<void>;
  /** cancel any in-flight generation jobs (provider reload or shutdown) */
  cancelAll?(): void;
}

// ---- Speech to text (streaming) ----

/** Word times here are ms offsets into the audio stream; the mic run maps them to session time. */
export interface SttSegment {
  id: string;
  text: string;
  words: Word[];
  final: boolean;
}

export interface SttCallbacks {
  onPartial(seg: SttSegment): void;
  onFinal(seg: SttSegment): void;
  onError?(e: unknown): void;
  /** the engine has loaded its model; audio written before this is buffered */
  onReady?(): void;
  /** one plain line for the person, e.g. that another engine took over */
  onNotice?(text: string): void;
  /** spend since the last call, in AUD (engines that bill) */
  onCost?(aud: number): void;
}

export interface SttContext {
  /** the project's names: recognised words that nearly match one are corrected to it */
  hints: string[];
  /** everything worth expecting, most important first; helps recognition only */
  keyterms: string[];
}

export interface SttStartOptions {
  /** names and terms to bias recognition towards (the session project's glossary) */
  hints?: string[];
  /** the same, read again while the run goes on, for engines that can change them mid-stream */
  live?: () => SttContext;
}

export interface SttStream {
  /** 16 kHz mono PCM, in order */
  write(pcm: Int16Array): void;
  end(): Promise<void>;
  /** false until the engine is ready; engines with nothing to load may omit it */
  readonly ready?: boolean;
}

export interface Stt {
  readonly name: string;
  /** false while nothing here can turn speech into words (round 5 G); absent = judged by the name */
  readonly available?: boolean;
  /** hears when `available` changes while the server runs */
  onAvailable?(cb: (available: boolean) => void): void;
  start(cb: SttCallbacks, opts?: SttStartOptions): SttStream;
}
