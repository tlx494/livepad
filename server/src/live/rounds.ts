// One generation round: render, fuse, direct, generate; options stream to
// clients as each finishes. Modes: live (N low-fi options), refine (one
// option at high fidelity), inpaint (Examine lasso + words over the picked
// image or the reference).
//
// Live loop v2 (docs/architecture.md, Live loop):
// - Fast option: when the page already has a brief, slot 0 goes to the image
//   provider at once with the previous slot-0 prompt while the director runs;
//   the other slots follow when it returns. The first round on a page waits.
// - Slots keep one seed per page and the director keeps each slot's line.
// - Strokes at or before the picked option's round are already in the picture:
//   they are left out of the image input and of the director's intents.
// - A newer round cancels the older round's unfinished jobs.
// - Generated images are stored as JPEG; every round appends a timings line.
import { titleFollows } from "../../../shared/src/title.js";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Intent, OpMessage, Option, Page, Round, RoundMode, Segment, Selection, ServerSettings, Steer, Stroke } from "../../../shared/src/protocol.js";
import { PAGE_WIDTH } from "../../../shared/src/protocol.js";

/** The title a new session gets (session/store.ts); the director may replace it. */
import { aiPageKey, pageHasContent, shownUnderlay, strokesForAi } from "../../../shared/src/layers.js";
import { newSteer, steerOf } from "../../../shared/src/steer.js";
import type { Config } from "../config.js";
import { fuse, intentsAsText, type FuseResult } from "../fusion/fusion.js";
import { newId } from "../ids.js";
import { CROP, cropFor, pickTime, renderRegion } from "../mcp/markup.js";
import { decode, encodeJpeg } from "../providers/runpod-composite.js";
import { mentioned, namesFor, type NameEntry } from "../names/store.js";
import type { Director, DirectorInput, DirectorOutput, GenImage, ImageGen, LookOutput, MoodReader, Owed } from "../providers/types.js";
import { notTooLarge } from "../render/open.js";
import { placedPictures } from "../render/placed.js";
import { pageSize, renderMask, renderPage } from "../render/snapshot.js";
import type { Session } from "../session/session.js";
import { strings } from "../strings.js";
import type { BudgetGuard } from "./budget.js";
import { band, body, close, closing, refPlan, variation } from "./amount.js";
import { PageMemories, slotSeed, unseenSegments, type PageMemory } from "./pages.js";
import { addCustom, asks, asksKey, autoChange, mergeReading, onPick, type Ask } from "./steer.js";

/** Options a round can grow to with "One more". */
export const MORE_MAX = 8;

export interface PageContext {
  page: Page;
  fused: FuseResult;
  /** strokes the generator and director count as new (all, or those after the pick) */
  strokes: Stroke[];
  /** what the generator sees: new strokes over the reference / picked image at full strength */
  snapshotPng: Buffer;
  /** new ink over a picture: that picture faded and the ink bold and black, so the lines can be read */
  inkPng?: Buffer;
  /** the same with numbered group boxes and the newest lasso, for the director */
  boxedPng: Buffer;
  cropPng?: Buffer;
  cropOf?: string;
  refPng?: Buffer;
  underlayPng?: Buffer;
  selections: Selection[];
  segments: Segment[];
  /** Round.t of the picked option, if one is the underlay */
  pickedAt?: number;
}

function readIf(path: string | undefined): Buffer | undefined {
  return path && existsSync(path) ? readFileSync(path) : undefined;
}

/**
 * New pen lines over a picture are read afresh each round. The prompts and the brief written before
 * describe the picture without the lines, or with a wrong guess at them, and the model follows them:
 * a plain hat was read as a window frame in 12 of 16 prompts with them, in 3 of 16 without. The picture
 * and the picked prompt hold what went before; `said` is every word since the pick, not only the new ones.
 */
export function freshRead<T extends Omit<DirectorInput, "signal">>(input: T, said: Segment[]): T {
  if (!input.inkPng || input.mode !== "live") return input;
  const { slotPrompts: _prompts, brief: _brief, ...rest } = input;
  return { ...rest, newSegments: said.filter((x) => x.text.trim()) } as T;
}

/** Session-relative image path for an option id, if it has one. */
export function optionImage(s: Session, optionId: string): string | undefined {
  for (const r of s.state.rounds) for (const o of r.options) if (o.id === optionId) return o.image;
  return undefined;
}

function findOption(s: Session, optionId: string): Option | undefined {
  for (const r of s.state.rounds) for (const o of r.options) if (o.id === optionId) return o;
  return undefined;
}

export function genSize(aspect: number, longSide: number) {
  const { w, h } = pageSize(aspect, longSide);
  const r16 = (x: number) => Math.max(16, Math.round(x / 16) * 16);
  return { width: r16(w), height: r16(h) };
}

const isJpeg = (b: Buffer) => b.length > 2 && b[0] === 0xff && b[1] === 0xd8;

/** Generated images are stored as JPEG whatever the provider returned. */
export async function asJpeg(b: Buffer, quality = 90): Promise<Buffer> {
  return isJpeg(b) ? notTooLarge(b) : encodeJpeg(await decode(b), quality);
}

/**
 * "Meg Berry is a baker ..." for each name with looks said in the words: the fast prompts go out
 * before the director, and the image model does not know the project's names.
 */
export function namesLooks(words: string[], names: NameEntry[] = []): string {
  const said = mentioned(words.join(" . "), names.filter((n) => n.looks));
  return said
    .map((n) => {
      const looks = n.looks!.trim().replace(/[.\s]+$/, "");
      const plural = /(men|s)$/i.test(n.name.trim());
      return `${n.name} ${plural ? "are" : "is"} ${looks}.`;
    })
    .join(" ");
}

/** Words that make a page a screen or page mockup, where klein letters any words it is given. */
// (not "button", "menu" or "form" alone: a coat's buttons, a cafe menu, "in the form of")
const MOCKUP_WORDS = /\b(landing page|web ?site|web ?page|home ?page|app screen|phone screen|settings screen|log ?in screen|mockup|wireframe|dashboard|headline|nav(igation)? ?bar|sign ?up|log ?in|input field)s?\b/i;
export function isMockup(text: string): boolean {
  return MOCKUP_WORDS.test(text);
}
export const MOCKUP_TEXT = "Every text area is plain grey bars and lines, with no letters, and buttons are plain coloured shapes.";

/**
 * A mockup prompt as the image model gets it: words that name a text ("headline", "sign up") taken
 * out and the grey bars sentence added. The director is told the same, but still wrote "headline bar"
 * and "sign up button", and klein lettered them (r2b text sheets).
 */
export function mockupSafe(prompt: string): string {
  if (!isMockup(prompt) || prompt.includes(MOCKUP_TEXT)) return prompt;
  const p = prompt.replace(/\b(headline|heading|title|sign[- ]?up|log[- ]?in)\s+(?=\w)/gi, "");
  const text = body(p);
  return `${text} ${MOCKUP_TEXT} ${p.trim().slice(text.length).trim()}`.trim();
}

/** Slot 0's fast prompt: the previous line with the words said since, before the cleanup sentence. */
export function fastPrompt(previous: string, newWords: string[], names: NameEntry[] = []): string {
  const said = newWords.map((w) => w.trim()).filter(Boolean);
  if (said.length === 0) return previous;
  const base = body(previous);
  // Plain words, no quotation marks: klein renders quoted text as lettering in the picture.
  const change = said.map((w) => w.replace(/[.!?"“”]+/g, "").replace(/^\w/, (c) => c.toLowerCase())).join("; ");
  const looks = namesLooks(said, names);
  const bars = isMockup(`${base} ${change}`) && !base.includes(MOCKUP_TEXT) ? ` ${MOCKUP_TEXT}` : "";
  return `${base} Change: ${change} (do not write these words in the picture).${looks ? ` ${looks}` : ""}${bars} ${previous.trim().slice(base.length).trim()}`.trim();
}

/**
 * Option 0 of an inpaint round, sent as soon as the words about the lasso end, while the director
 * writes the others: the words, applied inside the marked area.
 */
export function inpaintFastPrompt(newWords: string[], names: NameEntry[] = []): string {
  const change = newWords.map((w) => w.trim().replace(/[.!?"“”]+/g, "").replace(/^\w/, (c) => c.toLowerCase())).filter(Boolean).join("; ");
  const looks = namesLooks(newWords, names);
  // No "marked area": the crop carries no mark, and with that wording klein drew the whole page
  // (the sketch reference) into the lasso (r2b live run, 2026-12-11).
  return `In this picture: ${change} (do not write these words in the picture).${looks ? ` ${looks}` : ""} Keep the rest of the picture as it is, with its style, lighting and perspective.`;
}

/**
 * Slot 0 of the first round on a page, sent at once while the director writes the others: there is
 * no brief yet, so the prompt is the sketch as drawn plus the words said so far (unquoted: klein
 * letters quoted words into the picture).
 */
export function firstPrompt(words: string[], names: NameEntry[] = [], amount = 0): string {
  const said = words.map((w) => w.trim().replace(/[.!?"“”]+$/g, "").replace(/["“”]/g, "")).filter(Boolean);
  // a page or screen: his words left out, since klein lettered them in (r2b text sheet, 3 of 3)
  if (isMockup(said.join(" "))) return `The sketch as drawn, as a clean finished interface mockup. ${MOCKUP_TEXT} ${closing(amount)}`;
  // the first look did not answer in time: still a picture, not a tidy copy
  const base = band(amount) === "same" ? "The sketch as drawn, as a clean finished image." : "What this drawing stands for, real and alive, in a place of its own, with depth, weather and warm natural light, film photograph.";
  const what = said.length ? ` It shows: ${said.join("; ")} (do not write these words in the picture).` : "";
  const looks = namesLooks(said, names);
  return `${base}${what}${looks ? ` ${looks}` : ""} ${closing(amount)}`;
}

/** Inpaint fires by itself: the newest intent has a selection and words, and the page has an image to edit. */
export function wantsInpaint(intents: Intent[], hasImage: boolean): boolean {
  const last = intents[intents.length - 1];
  return hasImage && !!last?.selectionId && last.segmentIds.length > 0;
}

/** One line of data/<session>/timings.jsonl (Builder H reads these). Times are epoch ms. */
export interface RoundTimings {
  roundId: string;
  pageId: string;
  mode: RoundMode;
  fast: boolean;
  n: number;
  /** end of the newest stroke on the page, if any (pen lift) */
  penUpAt?: number;
  fireAt: number;
  snapshotAt?: number;
  directorAt?: number;
  firstOptionAt?: number;
  allOptionsAt?: number;
  /** per slot: ms from fire to ready, null if it failed or was cancelled */
  optionMs: (number | null)[];
  /** GPU execution time the provider reported per slot */
  gpuMs: (number | null)[];
  director?: { ms: number; inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; firstTextMs?: number; costAud: number; error?: string };
  /** per slot: ms from fire to the moment its job was sent to the image provider */
  sentMs?: (number | null)[];
  /** round 5 G: how much to change, and who decided it */
  amount?: number;
  amountBy?: "him" | "director" | "look";
  /** the first look behind option 0: ms, what came of it */
  look?: { ms: number; ok: boolean; costAud: number; error?: string };
  /** the first look had been asked this many ms before the round started (while he paused) */
  lookAhead?: number;
  /** names whose reference pictures went to the generator this round */
  names?: string[];
  /** how the director's slots went out: "stream" (each as its prompt completed), "batch" (one job), "after" (when the reply ended) */
  slotMode?: string;
  /** "One more": a single option added to this round later */
  more?: boolean;
  imageCostAud: number;
  failed: number;
}

/** Rejects with an AbortError when the signal fires (never resolves otherwise). */
function rejectOnAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, fail) => {
    const err = () => fail(Object.assign(new Error("aborted"), { name: "AbortError" }));
    if (signal.aborted) err();
    else signal.addEventListener("abort", err, { once: true });
  });
}

export class RoundRunner {
  private settingsGet: (() => ServerSettings) | undefined;

  /**
   * The director's title: names the page if it has no title, and the design for as long as its title
   * follows what it shows (round 6). The first page speaks for the design. A typed title is never overwritten.
   */
  nameFromDirector(s: Session, pageId: string, title: string): void {
    const page = s.state.pages.find((p) => p.id === pageId);
    if (page && !(page.title ?? "").trim()) s.record({ v: 1, type: "op", op: { v: 1, type: "page.rename", pageId, title }, rev: 0, by: "server" });
    if (!titleFollows(s.state) || s.state.title === title) return;
    if (s.state.autoTitle && s.state.pages[0]?.id !== pageId) return;
    s.record({ v: 1, type: "op", op: { v: 1, type: "session.update", title, autoTitle: true }, rev: 0, by: "server" });
  }

  /** Server settings (options per live round); read when each round starts. */
  useSettings(get: () => ServerSettings): void {
    this.settingsGet = get;
  }

  readonly pages = new PageMemories();
  private inflight = new Map<string, AbortController>();
  private providerGen = 0;

  constructor(
    private cfg: Config,
    private director: Director,
    private imageGen: ImageGen,
    private budget: BudgetGuard,
    private mood?: MoodReader,
  ) {}

  /** False when this computer has no image generator or no director: no rounds, no readings, no placeholders. */
  available = true;

  /** Swap providers without restarting: cancels every running round and pending first look cleanly. */
  setProviders(next: { director: Director; imageGen: ImageGen; mood?: MoodReader; available: boolean }): void {
    this.providerGen++;
    for (const ac of [...this.inflight.values(), ...this.extras.values()]) ac.abort();
    this.inflight.clear();
    this.extras.clear();
    for (const g of this.glances.values()) g.ac.abort();
    this.glances.clear();
    this.director = next.director;
    this.imageGen = next.imageGen;
    this.mood = next.mood;
    this.available = next.available;
  }

  /** The page's sliders (an untouched row until something has looked at the page). */
  steer(s: Session, pageId: string): Steer {
    return steerOf(s.state, pageId) ?? newSteer(pageId);
  }

  /** Store and broadcast the page's sliders, if they changed. */
  setSteer(s: Session, next: Steer): void {
    if (next === steerOf(s.state, next.pageId)) return;
    s.record({ v: 1, type: "steer", steer: next });
  }

  memory(s: Session, pageId: string): PageMemory {
    return this.pages.get(s.id, s.dir, pageId);
  }

  /** The page became the current one; speech from before belongs elsewhere. */
  pageShown(s: Session, pageId: string, t = Date.now()): void {
    const mem = this.pages.get(s.id, s.dir, pageId);
    mem.since = t;
    this.pages.save(s.id, s.dir);
  }

  async context(s: Session, pageId = s.state.currentPageId): Promise<PageContext> {
    const page = s.state.pages.find((p) => p.id === pageId) ?? s.state.pages[0]!;
    const shown = shownUnderlay(page);
    const pickedAt = shown ? pickTime(s.state, page.id) : undefined;
    const mem = this.pages.get(s.id, s.dir, page.id);
    const after = pickedAt ?? (mem.since !== undefined ? mem.since - this.cfg.fusion.speechBeforePenMs : -Infinity);
    // Visible ink that is not already in the picked picture (shared/src/layers.ts).
    const strokes = strokesForAi(s.state, page.id);
    const selections = s.state.selections.filter((x) => x.pageId === page.id && (pickedAt === undefined || x.t1 > pickedAt));
    const segments = s.state.segments.filter((x) => x.final && x.t1 >= after);
    const fused = fuse({ strokes, selections, segments, now: Date.now() }, this.cfg.fusion);
    const refPng = readIf(page.refImage && join(s.dir, page.refImage));
    const under = shown && optionImage(s, shown.optionId);
    const underlayPng = readIf(under && join(s.dir, under));
    const common = {
      page,
      strokes,
      images: placedPictures(s, page.id),
      longSide: this.cfg.snapshotLongSide,
      ...(refPng ? { refPng } : {}),
      // the generator and the director see the picked image at full strength, not the display opacity
      ...(underlayPng ? { underlayPng, underlayOpacity: 1 } : {}),
    };
    const recentLasso = selections.slice(-1).map((x) => x.polygon);
    const [snapshotPng, boxedPng] = await Promise.all([
      renderPage(common),
      renderPage({ ...common, boxes: fused.groups.slice(-9), lassos: recentLasso }),
    ]);
    const ctx: PageContext = { page, fused, strokes, snapshotPng, boxedPng, selections, segments };
    if (pickedAt !== undefined) ctx.pickedAt = pickedAt;
    if (refPng) ctx.refPng = refPng;
    if (underlayPng) ctx.underlayPng = underlayPng;
    const picture = underlayPng ?? refPng;
    if (picture && strokes.length) {
      const bold = strokes.map((x) => ({ ...x, color: "#111111", width: Math.max(x.width, 9) }));
      ctx.inkPng = await renderPage({ page, strokes: bold, longSide: 512, underlayPng: picture, underlayOpacity: 0.3 });
    }

    // close-up of the newest intent when it is small on the page
    const newest = fused.intents[fused.intents.length - 1];
    const pageH = PAGE_WIDTH / page.aspect;
    const rect = newest?.bbox ? cropFor(newest.bbox, pageH, { ...CROP, coverMax: this.cfg.director.cropCoverMax }) : null;
    if (rect) {
      ctx.cropPng = await renderRegion({
        page,
        strokes,
        images: common.images,
        rect,
        scale: this.cfg.director.cropLongSide / Math.max(rect.w, rect.h),
        ...(refPng ? { refPng } : {}),
        ...(underlayPng ? { underlayPng, underlayOpacity: 1 } : {}),
      });
      ctx.cropOf = `I${fused.intents.length}`;
    }
    return ctx;
  }

  private save(s: Session, rel: string, bytes: Buffer): string {
    const abs = join(s.dir, rel);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, bytes);
    return rel;
  }

  private startRound(s: Session, pageId: string, mode: RoundMode, n: number): Round {
    const id = newId("rd");
    const round: Round = {
      id,
      pageId,
      mode,
      t: Date.now(),
      options: Array.from({ length: n }, (_, slot) => ({ id: newId("op"), roundId: id, slot, status: "pending" as const, source: "gen" as const })),
    };
    s.record({ v: 1, type: "round.started", round });
    return round;
  }

  /**
   * A picture is owed from the moment it was asked for, also when the round has moved on and nobody waits for it.
   * Until its price is known, the list price is set aside, so that other rounds and designs see it.
   */
  private pay(s: Session, mode: RoundMode, job: Promise<GenImage>, tm: RoundTimings): void {
    const release = this.budget.hold(s, this.imageGen.priceAud?.(mode) ?? 0);
    job
      .then((img) => img.costAud, (e: Owed) => e?.costAud ?? e?.costLater ?? 0)
      .then((aud) => {
        release();
        tm.imageCostAud += aud;
        this.budget.charge(s, aud);
      })
      // the design can be gone by now; its cost is in the day's record before the design hears of it
      .catch((e: unknown) => (release(), console.error(`a picture's cost was not written down: ${String((e as Error)?.message ?? e)}`)));
  }

  /** Store one finished option as JPEG and tell clients; failures become option.failed. */
  private async settle(s: Session, round: Round, slot: number, job: Promise<GenImage>, prompt: string | undefined, tm: RoundTimings, signal?: AbortSignal, made?: Option["steer"]): Promise<void> {
    this.pay(s, round.mode, job, tm);
    const opt = round.options.find((o) => o.slot === slot)!;
    try {
      // a superseded round settles at once, even if the provider's request does not notice the abort
      const img = await (signal ? Promise.race([job, rejectOnAbort(signal)]) : job);
      const rel = this.save(s, `gens/${round.id}/${opt.id}.jpg`, await asJpeg(img.image));
      const ready: Option = { id: opt.id, roundId: round.id, slot, status: "ready", image: rel, source: "gen" };
      if (prompt) ready.prompt = prompt;
      if (made) ready.steer = made;
      s.record({ v: 1, type: "option.ready", roundId: round.id, option: ready });
      const now = Date.now();
      tm.optionMs[slot] = now - tm.fireAt;
      tm.gpuMs[slot] = img.gpuMs ?? null;
      tm.firstOptionAt ??= now;
    } catch (e) {
      tm.failed++;
      const reason = (e as Error)?.name === "AbortError" ? strings.optionSuperseded : String((e as Error)?.message ?? e);
      s.record({ v: 1, type: "option.failed", roundId: round.id, optionId: opt.id, reason });
    }
  }

  private writeTimings(s: Session, tm: RoundTimings): void {
    appendFileSync(join(s.dir, "timings.jsonl"), JSON.stringify(tm) + "\n");
  }

  /** Cancel the unfinished jobs of the session's previous live or inpaint round. */
  cancelInFlight(s: Session): void {
    this.inflight.get(s.id)?.abort();
    this.extras.get(s.id)?.abort();
    this.extras.delete(s.id);
  }

  /** Live round, resolved when every option has settled. */
  async live(s: Session): Promise<void> {
    const r = await this.start(s);
    await r?.done;
  }

  /**
   * Start a live (or auto-inpaint) round on the current page. Resolves once the round has
   * committed: the director has answered and the first option has settled. The returned
   * `done` resolves when every option has; a newer round cancels whatever is still running.
   */
  /**
   * Everything a round needs before it spends anything: the page context, the mode (live or
   * auto inpaint), the slot count and the director's input. The director eval calls this too.
   */
  async prepare(s: Session): Promise<{ ctx: PageContext; mode: RoundMode; n: number; input: Omit<DirectorInput, "signal">; names: NameEntry[]; namePics: { name: string; png: Buffer }[] }> {
    const ctx = await this.context(s);
    const mem = this.pages.get(s.id, s.dir, ctx.page.id);
    const image = ctx.underlayPng ?? ctx.refPng;
    const lasso = ctx.selections[ctx.selections.length - 1];
    const mode: RoundMode = image && lasso && wantsInpaint(ctx.fused.intents, true) ? "inpaint" : "live";
    // live rounds take the option count from the server settings (2-4); inpaint keeps its own
    const n = mode === "live" && this.settingsGet ? this.settingsGet().options : this.cfg.optionsPerRound[mode];
    const names = namesFor(this.cfg).list(s.state.project);
    const picked = shownUnderlay(ctx.page);
    const pickedPrompt = picked && findOption(s, picked.optionId)?.prompt;
    const st = this.steer(s, ctx.page.id);
    const asked = mode === "live" ? asks(st.sliders) : [];
    const own = mode === "live" && (st.change.locked || mem.holdChange);
    const samePick = (mem.roundPick ?? null) === (picked?.optionId ?? null);
    const input: Omit<DirectorInput, "signal"> = {
      mode,
      ...(own ? { amount: st.change.value } : mode === "live" && mem.amount !== undefined && samePick ? { lastAmount: mem.amount } : {}),
      ...(asked.length ? { asks: asked } : {}),
      snapshotPng: ctx.snapshotPng,
      boxedPng: ctx.boxedPng,
      ...(ctx.inkPng ? { inkPng: ctx.inkPng } : {}),
      ...(ctx.cropPng ? { cropPng: ctx.cropPng, cropOf: ctx.cropOf! } : {}),
      ...(ctx.refPng ? { referencePng: ctx.refPng } : {}),
      ...(ctx.underlayPng ? { underlayPng: ctx.underlayPng } : {}),
      intents: ctx.fused.intents,
      intentsText: intentsAsText(ctx.fused),
      newSegments: unseenSegments(ctx.segments, mem),
      ...(mem.brief ? { brief: mem.brief } : {}),
      ...(s.state.autoTitle ? { title: s.state.title } : {}),
      // the project's names, each with its look when known (the image model does not know the names)
      ...(names.length ? { names: names.map((x) => (x.looks ? { name: x.name, looks: x.looks } : { name: x.name })) } : {}),
      ...(s.state.project ? { project: s.state.project } : {}),
      ...(mem.slotPrompts.length ? { slotPrompts: mem.slotPrompts.slice(0, n) } : {}),
      ...(picked ? { picked: pickedPrompt ? { prompt: pickedPrompt } : {} } : {}),
      n,
    };
    return { ctx, mode, n, input, names, namePics: this.namePictures(s, names, input) };
  }

  /**
   * Pictures of names said in this round's new words or named in the page brief, at most
   * cfg.names.maxRefs (they go to the generator after the sketch, the underlay and the reference).
   */
  namePictures(s: Session, names: NameEntry[], input: Pick<DirectorInput, "newSegments" | "brief">): { name: string; png: Buffer }[] {
    const withPic = names.filter((x) => x.image);
    if (!withPic.length || this.cfg.names.maxRefs <= 0) return [];
    const text = [...input.newSegments.map((x) => x.text), input.brief ?? ""].join(" . ");
    const store = namesFor(this.cfg);
    const out: { name: string; png: Buffer }[] = [];
    for (const n of mentioned(text, withPic)) {
      const p = store.imagePath(s.state.project, n.name);
      const png = readIf(p);
      if (png) out.push({ name: n.name, png });
      if (out.length >= this.cfg.names.maxRefs) break;
    }
    return out;
  }

  async start(s: Session): Promise<{ round: Round; done: Promise<void>; directed: Promise<void> } | undefined> {
    const fireAt = Date.now();
    if (!this.budget.canSpend(s)) {
      this.budget.sync(s);
      return undefined;
    }
    if (!this.available) return undefined;
    const gen = this.providerGen;
    const { ctx, mode, n, input, names, namePics } = await this.prepare(s);
    if (gen !== this.providerGen || !this.available || !this.budget.canSpend(s)) return undefined;
    // a page just cleared: no ink, no outline, no new words, so nothing to make options of (and nothing to pay for)
    const something = pageHasContent(s.state, ctx.page.id) || ctx.selections.length > 0;
    if (!something && !input.newSegments.some((x) => x.text.trim())) return undefined;
    const snapshotAt = Date.now();
    this.save(s, `snapshots/${s.state.rev}.png`, ctx.snapshotPng);
    s.record({ v: 1, type: "intents", intents: ctx.fused.intents });

    const mem = this.pages.get(s.id, s.dir, ctx.page.id);
    const image = ctx.underlayPng ?? ctx.refPng;
    const lasso = ctx.selections[ctx.selections.length - 1];
    // Slot 0 goes out at once on every live round: with the page's last slot-0 line and the new
    // words, or on the first round of a page with the sketch as drawn and the words so far.
    const said0 = input.newSegments.map((x) => x.text).filter((t) => t.trim());
    const fastInpaint = mode === "inpaint" && this.cfg.live.inpaintFast && said0.length > 0;
    const fast = (mode === "live" && (!!mem.brief || this.cfg.live.firstFast)) || fastInpaint;

    this.cancelInFlight(s);
    const ac = new AbortController();
    this.inflight.set(s.id, ac);
    const round = this.startRound(s, ctx.page.id, mode, n);
    const penUpAt = Math.max(-Infinity, ...ctx.strokes.map((x) => x.points.at(-1)?.t ?? -Infinity));
    const tm: RoundTimings = {
      roundId: round.id,
      pageId: ctx.page.id,
      mode,
      fast,
      n,
      ...(Number.isFinite(penUpAt) ? { penUpAt } : {}),
      fireAt,
      snapshotAt,
      optionMs: Array(n).fill(null),
      gpuMs: Array(n).fill(null),
      sentMs: Array(n).fill(null),
      imageCostAud: 0,
      failed: 0,
    };
    const size = genSize(ctx.page.aspect, this.cfg.genLongSide[mode]);
    const seeds = Array.from({ length: n }, (_, k) => slotSeed(ctx.page.id, k));
    const genReq = {
      sketchPng: ctx.snapshotPng,
      ...(ctx.underlayPng ? { underlayPng: ctx.underlayPng } : {}),
      ...(ctx.refPng ? { referencePng: ctx.refPng } : {}),
      ...(namePics.length ? { namePngs: namePics.map((x) => x.png) } : {}),
      ...size,
      signal: ac.signal,
    };
    if (namePics.length) tm.names = namePics.map((x) => x.name);
    // name pictures pull an option to the picture's layout, so by default only the last option gets them
    const refSlots = this.cfg.names.refSlots;
    const picFor = (k: number) => namePics.length > 0 && (refSlots === "all" || (refSlots === "all-but-0" ? k > 0 : k === n - 1));
    const onPicture = !!(ctx.underlayPng ?? ctx.refPng);
    /** what this round's options were made with, for Option.steer and the references */
    const st0 = this.steer(s, ctx.page.id);
    // (a director that cannot look does not judge either: then the sketch is kept, as before)
    let amount = input.amount ?? input.lastAmount ?? (!this.director.look ? 0 : onPicture ? 20 : 90);
    const made = (a: number): NonNullable<Option["steer"]> => ({ change: a, sliders: st0.sliders.map(({ low, high, value }) => ({ low, high, value })) });
    const reqFor = (k: number, a: number) => ({ ...genReq, refs: refPlan(a, k, onPicture), ...(picFor(k) ? {} : { namePngs: undefined }) });
    const settled: Promise<void>[] = [];
    let firstSettled!: () => void;
    const first = new Promise<void>((ok) => (firstSettled = ok));
    const track = (p: Promise<void>) => settled.push(p.finally(firstSettled));

    // Round 5 G: the first look. Only new words on a page it knows, with nothing else changed and the
    // picture to stay as it is, skip it: then the last line plus the words says enough, at once.
    const askKey = asksKey(input.asks ?? ([] as Ask[]));
    const pickNow = shownUnderlay(ctx.page)?.optionId ?? null;
    const unchanged = !!mem.brief && askKey === (mem.asksKey ?? "") && pickNow === (mem.roundPick ?? null) && (input.amount === undefined || input.amount === mem.amount);
    const looks = mode === "live" && fast && !!this.director.look && this.cfg.live.firstLook && !(unchanged && said0.length > 0 && band(amount) !== "free" && band(amount) !== "new");
    /** what the first look judged, once it has answered */
    let lookAmount: number | undefined;
    let lookDone: Promise<{ amount: number; prompt: string } | undefined> | undefined;
    // Fast option: slot 0 at once with the page's previous slot-0 line, plus any new words
    // verbatim (the director's fresh reading only reaches slot 0 next round).
    const inpaintMask = mode === "inpaint" ? await renderMask(ctx.page, lasso!.polygon, Math.max(size.width, size.height)) : undefined;
    const inpaintJob = (k: number, prompt: string, withSketch = true) => {
      const job = this.imageGen.inpaint({ prompt, imagePng: image!, maskPng: inpaintMask!, ...(withSketch ? { sketchPng: ctx.snapshotPng } : {}), seed: seeds[k]!, ...size, signal: ac.signal });
      tm.sentMs![k] = Date.now() - fireAt;
      track(this.settle(s, round, k, job, prompt, tm, ac.signal));
    };
    let written!: (prompt: string | undefined) => void;
    /** the first prompt the director writes this round; undefined when it fails */
    const firstWritten = new Promise<string | undefined>((ok) => (written = ok));
    if (fastInpaint) {
      // inpaint option 0 at once from the words about the lasso; the director writes the others
      // without the sketch: given the whole page as a reference, klein drew the page into a small lasso
      inpaintJob(0, inpaintFastPrompt(said0, names), false);
    } else if (fast) {
      const said = input.newSegments.map((x) => x.text);
      const go = (prompt: string, a: number) => {
        if (ac.signal.aborted) return firstSettled();
        const p = mockupSafe(prompt);
        const [job] = this.imageGen.generate({ ...reqFor(0, a), prompts: [p], seeds: [seeds[0]!] });
        tm.sentMs![0] = Date.now() - fireAt;
        track(this.settle(s, round, 0, job!, p, tm, ac.signal, made(a)));
      };
      const plain = () => {
        const prev = mem.slotPrompts[0] ?? mem.brief;
        const p = prev && mem.brief ? close(fastPrompt(prev, said, names), amount, onPicture, !!input.asks?.length) : firstPrompt(said, names, amount);
        const mood = (input.asks ?? []).map((x) => x.say).join("; ");
        return mood && looks ? close(`${body(p)} The mood: ${mood}`, amount, onPicture, true) : p;
      };
      if (!looks) go(plain(), amount);
      else {
        // the first look writes option 0: late or failed, option 0 goes out with what is known
        const t0 = Date.now();
        lookDone = (async () => {
          // often it was asked already, while he paused (glance)
          const ahead = this.glances.get(s.id);
          this.glances.delete(s.id);
          const same = ahead?.key === this.lookKey(s, ctx.page.id, input) ? ahead : undefined;
          if (ahead && !same) ahead.ac.abort();
          if (same) tm.lookAhead = t0 - same.at;
          const answer = same?.answer ?? this.director.look!({ ...freshRead(input, ctx.segments), signal: ac.signal });
          let late = false;
          if (!same) this.payLook(s, answer);
          try {
            const r = await Promise.race([answer, new Promise<never>((_, fail) => setTimeout(() => ((late = true), fail(new Error(`no first look within ${this.cfg.live.lookMs} ms`))), this.cfg.live.lookMs).unref())]);
            tm.look = { ms: Date.now() - t0, ok: true, costAud: r.costAud };
            mem.slotPrompts[0] = r.prompt;
            lookAmount = r.amount;
            go(r.prompt, r.amount);
            return { amount: r.amount, prompt: r.prompt };
          } catch (e) {
            tm.look = { ms: Date.now() - t0, ok: false, costAud: 0, error: late ? "late" : String((e as Error)?.message ?? e) };
            // new ink on a picture: only the director can say what the lines are, so borrow its first prompt
            const p = (input.inkPng && (await firstWritten)) || plain();
            mem.slotPrompts[0] = p;
            go(p, amount);
            return undefined;
          }
        })();
      }
    }

    // The director's slots: each goes to the GPU as soon as the streamed reply completes its prompt
    // (or, with batchSlots, all of them in one job once the last one is complete).
    const from = fast ? 1 : 0;
    const sent = new Set<number>();
    const ready: string[] = [];
    const launch = (ks: number[], given: string[]) => {
      if (ac.signal.aborted || !this.budget.canSpend(s)) return;
      const prompts = given.map(mockupSafe);
      ks.forEach((k) => sent.add(k));
      // one request per kind of slot (with or without the name pictures, and how much of the sketch it sees)
      const kind = (k: number) => `${picFor(k)} ${refPlan(amount, k, onPicture).page}`;
      for (const want of new Set(ks.map(kind))) {
        const idx = ks.map((k, i) => i).filter((i) => kind(ks[i]!) === want);
        if (!idx.length) continue;
        const jobs = this.imageGen.generate({ ...reqFor(ks[idx[0]!]!, amount), prompts: idx.map((i) => prompts[i]!), seeds: idx.map((i) => seeds[ks[i]!]!), ...(idx.length > 1 && this.cfg.live.batchSlots ? { batch: true } : {}) });
        const at = Date.now() - fireAt;
        jobs.forEach((job, j) => {
          const k = ks[idx[j]!]!;
          tm.sentMs![k] = at;
          track(this.settle(s, round, k, job, prompts[idx[j]!], tm, ac.signal, made(amount)));
        });
      }
    };
    const rest = () => Array.from({ length: n - from }, (_, i) => from + i).filter((k) => !sent.has(k));
    const onPrompt =
      mode === "live" && this.cfg.live.streamSlots
        ? (k: number, p: string) => {
            if (k < from || k >= n || sent.has(k)) return;
            written(p);
            ready[k] = p;
            if (!this.cfg.live.batchSlots) return launch([k], [p]);
            const ks = rest();
            if (ks.every((j) => ready[j] !== undefined)) launch(ks, ks.map((j) => ready[j]!));
          }
        : undefined;
    tm.slotMode = mode !== "live" ? mode : this.cfg.live.streamSlots ? (this.cfg.live.batchSlots ? "stream+batch" : "stream") : this.cfg.live.batchSlots ? "batch" : "after";

    /** the director's amount, as soon as its reply holds it: the references of its options and the slider follow it */
    let judgedAs: number | undefined;
    const judged = (a: number) => {
      if (mode !== "live" || judgedAs !== undefined || ac.signal.aborted) return;
      // round 6: the director clings to the amount of the rounds before; what he just asked for needs the larger one
      if (onPicture && said0.length > 0 && lookAmount !== undefined) a = Math.max(a, lookAmount);
      judgedAs = amount = input.amount ?? a;
      tm.amount = amount;
      tm.amountBy = input.amount !== undefined ? "him" : "director";
      if (input.amount === undefined) this.setSteer(s, autoChange(this.steer(s, ctx.page.id), a, !!mem.holdChange));
    };

    const newSegments = input.newSegments;
    // The director runs on after start() resolves at the first option: words that arrive meanwhile
    // start the next round, which cancels what is left of this one (decision 5).
    const directed = (async () => {
      const dirStart = Date.now();
      let dir: DirectorOutput | undefined;
      try {
        dir = await this.director.direct({ ...freshRead(input, ctx.segments), signal: ac.signal, ...(looks ? { from: 1 } : {}), ...(onPrompt ? { onPrompt, onAmount: judged } : {}) });
        if (dir.amount !== undefined) judged(dir.amount);
      } catch (e) {
        const cost = (e as { costAud?: number }).costAud ?? 0;
        this.budget.charge(s, cost);
        tm.director = { ms: Date.now() - dirStart, costAud: cost, error: String((e as Error)?.message ?? e) };
      }
      tm.directorAt = Date.now();
      written(dir?.prompts.find(Boolean));

      if (dir) {
        this.budget.charge(s, dir.costAud);
        tm.director = {
          ms: tm.directorAt - dirStart,
          costAud: dir.costAud,
          ...(dir.usage ? { inputTokens: dir.usage.inputTokens, outputTokens: dir.usage.outputTokens } : {}),
          ...(dir.usage?.cacheReadTokens ? { cacheReadTokens: dir.usage.cacheReadTokens } : {}),
          ...(dir.usage?.cacheWriteTokens ? { cacheWriteTokens: dir.usage.cacheWriteTokens } : {}),
          ...(dir.usage?.firstTextMs !== undefined ? { firstTextMs: dir.usage.firstTextMs } : {}),
        };
        if (dir.intents) s.record({ v: 1, type: "intents", intents: dir.intents });
        if (dir.title) this.nameFromDirector(s, ctx.page.id, dir.title);
        if (dir.brief) mem.brief = dir.brief;
        dir.prompts.forEach((p, k) => p && (mem.slotPrompts[k] = p));
        if (mode === "live") {
          mem.amount = amount;
          mem.asksKey = askKey;
          mem.roundPick = pickNow;
        }
        for (const seg of newSegments) mem.seen[seg.id] = seg.text;
        this.pages.save(s.id, s.dir);
      }

      const seen = await lookDone;
      if (!dir && seen !== undefined && !ac.signal.aborted && input.amount === undefined) {
        amount = judgedAs ?? seen.amount;
        tm.amount = amount;
        tm.amountBy = "look";
        this.setSteer(s, autoChange(this.steer(s, ctx.page.id), amount, !!mem.holdChange));
      }
      if (!dir && seen && mode === "live" && !ac.signal.aborted && this.budget.canSpend(s)) {
        // no director this time, but the first look read the page: the other options are its picture taken other ways
        console.error(`round ${round.id}: director failed, options made from the first look: ${tm.director?.error ?? "no reply"}`);
        const ks = rest();
        if (ks.length) launch(ks, ks.map((k) => variation(seen.prompt, k, amount, onPicture, !!input.asks?.length)));
      } else if (!dir || !this.budget.canSpend(s) || ac.signal.aborted) {
        const reason = dir || ac.signal.aborted ? strings.optionSuperseded : strings.directorFailed;
        for (let k = from; k < n; k++) {
          if (sent.has(k)) continue;
          tm.failed++;
          s.record({ v: 1, type: "option.failed", roundId: round.id, optionId: round.options[k]!.id, reason });
        }
        // the error itself is in timings.json and the log; it means nothing to the person drawing
        if (!dir && !ac.signal.aborted) {
          console.error(`round ${round.id}: director failed: ${tm.director?.error ?? "no reply"}`);
          s.record({ v: 1, type: "notice", level: "warn", text: strings.directorFailed });
        }
        if (!fast && sent.size === 0) firstSettled();
      } else if (mode === "inpaint") {
        for (let k = from; k < n; k++) inpaintJob(k, dir.prompts[k]!);
      } else {
        // whatever the stream did not already send (a director that does not stream, a short reply)
        const ks = rest();
        if (ks.length) launch(ks, ks.map((k) => dir.prompts[k]!));
      }
    })().catch((e) => {
      this.report(s, e);
      firstSettled();
    });

    const done = directed.then(() => Promise.all(settled)).then(() => {
      tm.allOptionsAt = Date.now();
      this.writeTimings(s, tm);
      // his amount counted for this round; a round cut short did not use it up. If he has moved it again since, that one waits.
      if (input.amount !== undefined && !ac.signal.aborted && this.steer(s, ctx.page.id).change.value === input.amount) {
        mem.holdChange = false;
        this.pages.save(s.id, s.dir);
      }
      if (this.inflight.get(s.id) === ac) this.inflight.delete(s.id);
    });
    await first;
    return { round, done, directed };
  }

  // ---- The first look, ahead of the round (round 5 G) ----

  private glances = new Map<string, { key: string; at: number; ac: AbortController; answer: Promise<LookOutput> }>();

  private lookKey(s: Session, pageId: string, input: Pick<DirectorInput, "amount" | "asks" | "newSegments">): string {
    return JSON.stringify([pageId, aiPageKey(s.state, pageId), input.amount, asksKey(input.asks ?? []), input.newSegments.map((x) => x.text)]);
  }

  private payLook(s: Session, answer: Promise<LookOutput>): void {
    answer.then(
      (r) => this.budget.charge(s, r.costAud),
      (e) => this.budget.charge(s, (e as { costAud?: number })?.costAud ?? 0),
    );
  }

  /**
   * He lifted the pen a moment ago: ask for the first look now, so the round that starts when he has been still
   * for penIdleMs has option 0's prompt at hand. If he draws on, the answer is thrown away (about A$0.0001).
   */
  async glance(s: Session): Promise<void> {
    if (!this.available || !this.director.look || !this.cfg.live.firstLook || !this.budget.canSpend(s)) return;
    const { ctx, mode, input } = await this.prepare(s);
    if (mode !== "live" || !pageHasContent(s.state, ctx.page.id)) return;
    const key = this.lookKey(s, ctx.page.id, input);
    const was = this.glances.get(s.id);
    if (was?.key === key) return;
    was?.ac.abort();
    const ac = new AbortController();
    const answer = this.director.look({ ...freshRead(input, ctx.segments), signal: ac.signal });
    this.payLook(s, answer);
    this.glances.set(s.id, { key, at: Date.now(), ac, answer });
  }

  // ---- The sliders (round 5 G) ----

  /** An option was picked (or the pick cleared): his settings are in the picture now, and the amount is judged again. */
  picked(s: Session, pageId: string, optionId: string | null): void {
    const mem = this.memory(s, pageId);
    if ((mem.pickedId ?? null) === optionId) return; // the same one again: only its strength changed
    mem.pickedId = optionId;
    mem.freshPick = true;
    if (optionId !== null && steerOf(s.state, pageId)) this.setSteer(s, onPick(this.steer(s, pageId)));
    this.pages.save(s.id, s.dir);
  }

  /** After one of his slider ops: remembers what it means for the next rounds. True when the picture should change. */
  steerChanged(s: Session, op: Extract<OpMessage, { type: "steer.set" | "steer.reset" | "steer.use" | "steer.remove" }>): boolean {
    const mem = this.memory(s, op.pageId);
    const st = this.steer(s, op.pageId);
    if (op.type === "steer.set" && op.change !== undefined) mem.holdChange = true;
    if (op.type === "steer.reset" && op.id === "change") mem.holdChange = false;
    const ends = (id: string) => [...st.menu, ...st.sliders].find((x) => x.id === id);
    const out = op.type === "steer.remove" ? ends(op.id) : op.type === "steer.use" && op.replace ? ends(op.replace) : undefined;
    if (out) mem.removed = [...(mem.removed ?? []), { low: out.low, high: out.high }].slice(-12);
    const back = op.type === "steer.use" ? ends(op.menuId) : undefined;
    if (back) mem.removed = (mem.removed ?? []).filter((x) => x.low !== back.low || x.high !== back.high);
    this.pages.save(s.id, s.dir);
    if (op.type === "steer.set" || op.type === "steer.reset") return true;
    // a slider that was pulling on the picture left the row
    return asksKey(asks(st.sliders)) !== (mem.asksKey ?? "");
  }

  // ---- The mood reading (round 5 G) ----

  private readings = new Map<string, { again: boolean }>();

  /** What the page was when it was read: the same page is not read twice. */
  private readKey(s: Session, ctx: PageContext): string {
    const said = ctx.segments.filter((x) => x.text.trim()).map((x) => x.text);
    return JSON.stringify([aiPageKey(s.state, ctx.page.id), said.length, said.at(-1) ?? ""]);
  }

  private async moodInput(s: Session, pageId: string) {
    const ctx = await this.context(s, pageId);
    const mem = this.memory(s, pageId);
    const st = this.steer(s, pageId);
    const input = {
      snapshotPng: ctx.snapshotPng,
      words: ctx.segments.map((x) => x.text.trim()).filter(Boolean),
      ...(mem.brief ? { brief: mem.brief } : {}),
      sliders: st.sliders.map((x) => ({ id: x.id, low: x.low, high: x.high, value: x.value, fixed: x.locked || x.touched })),
      menu: st.menu.map((x) => ({ low: x.low, high: x.high })),
    };
    return { ctx, mem, input };
  }

  /**
   * Read the page's mood and let the rules decide what reaches the row. Never throws; a failed reading leaves the
   * row as it was. One at a time per page; `force` reads a page that has not changed (a slider from the menu).
   */
  async readMood(s: Session, pageId = s.state.currentPageId, force = false): Promise<void> {
    if (!this.mood || !this.available || !this.budget.canSpend(s)) return;
    const key = `${s.id}/${pageId}`;
    const running = this.readings.get(key);
    if (running) {
      running.again = true;
      return;
    }
    const me = { again: false };
    this.readings.set(key, me);
    try {
      const { ctx, mem, input } = await this.moodInput(s, pageId);
      const page = this.readKey(s, ctx);
      const blank = !pageHasContent(s.state, pageId) && !input.words.length;
      if (blank || (!force && page === mem.readKey)) return;
      this.setSteer(s, { ...this.steer(s, pageId), reading: true });
      const r = await this.mood.read(input);
      this.budget.charge(s, r.costAud);
      // the row as it is now: he may have moved or locked something while the model was looking
      this.setSteer(s, mergeReading(this.steer(s, pageId), r, { newId: () => newId("sl"), removed: mem.removed ?? [], swaps: mem.freshPick ? 3 : 1 }));
      mem.readKey = page;
      mem.freshPick = false;
      this.pages.save(s.id, s.dir);
    } catch (e) {
      this.budget.charge(s, (e as { costAud?: number }).costAud ?? 0);
      console.error(`mood reading failed: ${String((e as Error)?.message ?? e)}`);
      const st = this.steer(s, pageId);
      if (st.reading) {
        const { reading: _gone, ...rest } = st;
        this.setSteer(s, rest);
      }
    } finally {
      this.readings.delete(key);
      if (me.again) void this.readMood(s, pageId);
    }
  }

  /** A slider in his own words: the AI gives it two ends; without an answer he is told and nothing is added. */
  async customSlider(s: Session, pageId: string, id: string, text: string): Promise<void> {
    if (!this.mood || !this.available || !text.trim() || !this.budget.canSpend(s)) return;
    try {
      const { input } = await this.moodInput(s, pageId);
      const r = await this.mood.custom(text.trim(), input);
      this.budget.charge(s, r.costAud);
      this.setSteer(s, addCustom(this.steer(s, pageId), id, r));
    } catch (e) {
      this.budget.charge(s, (e as { costAud?: number }).costAud ?? 0);
      console.error(`custom slider failed: ${String((e as Error)?.message ?? e)}`);
      s.record({ v: 1, type: "notice", level: "warn", text: strings.sliderFailed });
    }
  }

  private extras = new Map<string, AbortController>();

  /** "One more": another option in the newest round of the open page, from what that round was made of. The others stay. */
  async more(s: Session): Promise<void> {
    if (!this.available) return;
    if (!this.budget.canSpend(s)) {
      this.budget.sync(s);
      return;
    }
    const pageId = s.state.currentPageId;
    const newest = () => s.state.rounds.filter((r) => r.pageId === pageId).at(-1);
    const was = newest();
    const ctx = await this.context(s, pageId);
    const now = newest();
    const from = now?.options.find((o) => o.prompt && o.status === "ready");
    // a newer round began while the page was drawn: its options are the news
    if (!now || now.id !== was?.id || !from?.prompt || now.options.length >= MORE_MAX || !this.budget.canSpend(s)) return;
    const slot = Math.max(...now.options.map((o) => o.slot)) + 1;
    const opt: Option = { id: newId("op"), roundId: now.id, slot, status: "pending", source: "gen" };
    const round: Round = { ...now, options: [...now.options, opt] };
    s.record({ v: 1, type: "round.started", round });
    const onPicture = !!(ctx.underlayPng ?? ctx.refPng);
    const steer = this.steer(s, pageId);
    const amount = from.steer?.change ?? steer.change.value;
    const prompt = variation(from.prompt, slot, amount, onPicture, asks(steer.sliders).length > 0);
    const ac = this.extras.get(s.id) ?? new AbortController();
    this.extras.set(s.id, ac);
    const tm: RoundTimings = { roundId: now.id, pageId, mode: now.mode, fast: false, n: 1, more: true, fireAt: Date.now(), optionMs: [], gpuMs: [], imageCostAud: 0, failed: 0 };
    const [job] = this.imageGen.generate({
      sketchPng: ctx.snapshotPng,
      ...(ctx.underlayPng ? { underlayPng: ctx.underlayPng } : {}),
      ...(ctx.refPng ? { referencePng: ctx.refPng } : {}),
      ...genSize(ctx.page.aspect, this.cfg.genLongSide.live),
      refs: refPlan(amount, slot, onPicture),
      prompts: [prompt],
      seeds: [slotSeed(pageId, slot)],
      signal: ac.signal,
    });
    await this.settle(s, round, slot, job!, prompt, tm, ac.signal, { change: amount, sliders: steer.sliders.map(({ low, high, value }) => ({ low, high, value })) });
    this.writeTimings(s, tm);
  }

  /** High-fidelity round from one option. */
  async refine(s: Session, optionId: string): Promise<void> {
    const rel = optionImage(s, optionId);
    if (!rel || !this.budget.canSpend(s)) {
      this.budget.sync(s);
      return;
    }
    const ctx = await this.context(s);
    // others may have been asked for meanwhile
    if (!this.budget.canSpend(s)) return;
    const opt = findOption(s, optionId);
    const prompt = opt?.prompt ?? "refine this image, keep the composition";
    const round = this.startRound(s, ctx.page.id, "refine", 1);
    const size = genSize(ctx.page.aspect, this.cfg.genLongSide.refine);
    const tm: RoundTimings = { roundId: round.id, pageId: ctx.page.id, mode: "refine", fast: false, n: 1, fireAt: round.t, optionMs: [null], gpuMs: [null], imageCostAud: 0, failed: 0 };
    const job = this.imageGen.refine({ prompt, imagePng: readFileSync(join(s.dir, rel)), sketchPng: ctx.snapshotPng, ...size });
    await this.settle(s, round, 0, job, prompt, tm);
    tm.allOptionsAt = Date.now();
    this.writeTimings(s, tm);
  }

  report(s: Session, e: unknown): void {
    console.error(`round failed: ${String((e as Error)?.stack ?? e)}`);
    s.record({ v: 1, type: "notice", level: "warn", text: strings.roundFailed });
  }
}

