// Live loop v2 rules (docs/architecture.md, Live loop) with stub providers.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ClientMessage, ServerMessage } from "../../../shared/src/protocol.js";
import { defaultConfig } from "../../src/config.js";
import { BudgetGuard } from "../../src/live/budget.js";
import { slotSeed } from "../../src/live/pages.js";
import { fastPrompt, firstPrompt, inpaintFastPrompt, MOCKUP_TEXT, mockupSafe, RoundRunner, type RoundTimings } from "../../src/live/rounds.js";
import { CLEANUP_SUFFIX } from "../../src/providers/director-haiku.js";
import { decode, encodeJpeg, type Rgba } from "../../src/providers/runpod-composite.js";
import type { Director, DirectorInput, DirectorOutput, GenImage, GenerateRequest, ImageGen, InpaintRequest, RefineRequest } from "../../src/providers/types.js";
import { namesFor } from "../../src/names/store.js";
import { SessionStore } from "../../src/session/store.js";
import { line } from "../helpers.js";
import { tempDir } from "../tmp.js";
import { strings } from "../../src/strings.js";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("condition not met in time");
    await tick(5);
  }
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}

let jpegCache: Buffer | undefined;
async function jpeg(): Promise<Buffer> {
  if (!jpegCache) {
    const img: Rgba = { width: 32, height: 24, data: new Uint8ClampedArray(32 * 24 * 4).fill(200) };
    jpegCache = await encodeJpeg(img, 80);
  }
  return jpegCache;
}

/** Director that records inputs; each call waits for `gate` when set. */
class FakeDirector implements Director {
  readonly name = "fake";
  calls: DirectorInput[] = [];
  gate?: Promise<void>;
  fail?: Error;
  brief = "a test page";
  title?: string;
  /** when set, prompts go out through onPrompt at once and the reply ends only when this resolves */
  stream?: Promise<void>;
  finished = 0;
  async direct(input: DirectorInput): Promise<DirectorOutput> {
    this.calls.push(input);
    if (this.gate) await this.gate;
    if (this.fail) throw this.fail;
    const k = this.calls.length;
    if (this.stream) {
      for (let i = 0; i < input.n; i++) input.onPrompt?.(i, `call ${k} slot ${i}`);
      await this.stream;
    }
    this.finished++;
    return {
      prompts: Array.from({ length: input.n }, (_, i) => `call ${k} slot ${i}`),
      brief: `${this.brief} ${k}`,
      ...(this.title ? { title: `${this.title} ${k}` } : {}),
      intents: input.intents.map((it) => ({ ...it, summary: `model: ${it.id}` })),
      costAud: 0.001,
      usage: { inputTokens: 900, outputTokens: 200 },
    };
  }
}

/** Image generator that records requests; jobs finish after `delayMs` and honour the signal. */
class FakeGen implements ImageGen {
  readonly name = "fake";
  gens: { at: number; req: GenerateRequest }[] = [];
  inpaints: InpaintRequest[] = [];
  constructor(private delayMs = 5) {}
  private job(signal?: AbortSignal, extraMs = 0): Promise<GenImage> {
    return new Promise((ok, fail) => {
      const t = setTimeout(async () => ok({ image: await jpeg(), costAud: 0.0005, gpuMs: 900 }), this.delayMs + extraMs);
      signal?.addEventListener("abort", () => {
        clearTimeout(t);
        fail(Object.assign(new Error("aborted"), { name: "AbortError" }));
      });
    });
  }
  generate(req: GenerateRequest): Promise<GenImage>[] {
    this.gens.push({ at: Date.now(), req });
    return req.prompts.map((_p, i) => this.job(req.signal, i * this.delayMs));
  }
  refine(req: RefineRequest): Promise<GenImage> {
    return this.job(req.signal);
  }
  inpaint(req: InpaintRequest): Promise<GenImage> {
    this.inpaints.push(req);
    return this.job(req.signal);
  }
}

function setup(delayMs = 5) {
  const dir = tempDir("livepad-r2-");
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: dir });
  const store = new SessionStore(dir);
  const budget = new BudgetGuard({ sessionAud: 3, dayAud: 8 }, join(dir, "budget-day.json"), () => "2026-12-10");
  const director = new FakeDirector();
  const gen = new FakeGen(delayMs);
  const runner = new RoundRunner(cfg, director, gen, budget);
  const s = store.create({ title: "t" });
  const pageId = s.state.currentPageId;
  const out: ServerMessage[] = [];
  s.on("broadcast", (m: ServerMessage) => out.push(m));
  const now = Date.now();
  const add = (id: string, t0 = now, x = 100) =>
    s.handle({ v: 1, type: "stroke.add", stroke: line(x, 100, x + 400, 500, t0, t0 + 400, { id, pageId }) } as ClientMessage, "c");
  const say = (id: string, text: string, t = Date.now()) => s.handle({ v: 1, type: "note.add", id, text, t } as ClientMessage, "c");
  return { cfg, store, budget, runner, director, gen, s, out, add, say, pageId, dir };
}

const timings = (dir: string) =>
  readFileSync(join(dir, "timings.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as RoundTimings);

describe("live loop v2: rounds", () => {
  it("an empty page with no new words starts nothing: clearing a page costs nothing", async () => {
    const { runner, director, gen, s, add, say } = setup();
    add("a");
    await runner.live(s);
    const calls = [director.calls.length, gen.gens.length];
    s.handle({ v: 1, type: "stroke.erase", ids: ["a"] } as ClientMessage, "c");
    expect(s.state.strokes).toHaveLength(0);
    expect(await runner.start(s)).toBeUndefined();
    expect([director.calls.length, gen.gens.length]).toEqual(calls);
    expect(s.state.rounds).toHaveLength(1);
    say("w1", "a red bus"); // words alone are enough
    await runner.live(s);
    expect(s.state.rounds).toHaveLength(2);
  });

  it("stores generated images as JPEG under gens/<roundId>/<optionId>.jpg", async () => {
    const { runner, s, add } = setup();
    add("a");
    await runner.live(s);
    const r = s.state.rounds[0]!;
    for (const o of r.options) {
      expect(o.image).toBe(`gens/${r.id}/${o.id}.jpg`);
      const b = readFileSync(join(s.dir, o.image!));
      expect([b[0], b[1]]).toEqual([0xff, 0xd8]);
    }
  });

  it("every live round sends slot 0 at once: the first with the sketch as drawn, later ones with the previous slot-0 line", async () => {
    const { runner, director, gen, s, add, out, say } = setup();
    add("a");
    say("w1", "a big toothy grin");
    let gate = deferred<void>();
    director.gate = gate.promise;
    const r1 = runner.start(s);
    // first round on the page: no brief yet, slot 0 goes out with a generic prompt and the words so far
    await until(() => s.state.rounds[0]?.options[0]?.status === "ready");
    expect(gen.gens).toHaveLength(1);
    expect(gen.gens[0]!.req.prompts).toEqual([firstPrompt(["a big toothy grin"])]);
    expect(gen.gens[0]!.req.prompts[0]).toMatch(/^The sketch as drawn, as a clean finished image\. It shows: a big toothy grin \(do not write these words in the picture\)\./);
    gate.resolve();
    await (await r1)!.done;
    // a director that does not stream: the other slots go out when its reply ends
    expect(gen.gens.slice(1).map((g) => g.req.prompts)).toEqual([["call 1 slot 1", "call 1 slot 2"]]);

    add("b", Date.now() + 10, 600);
    gate = deferred<void>();
    director.gate = gate.promise;
    const r2 = runner.start(s);
    // fast option: slot 0 goes out with the previous slot-0 prompt and lands before the director answers
    await until(() => s.state.rounds[1]?.options[0]?.status === "ready");
    expect(gen.gens).toHaveLength(3);
    expect(gen.gens[2]!.req.prompts).toEqual([`call 1 slot 0. ${CLEANUP_SUFFIX}`]);
    expect(s.state.rounds[1]!.options[1]!.status).toBe("pending");
    gate.resolve();
    await (await r2)!.done;
    expect(gen.gens.slice(3).map((g) => g.req.prompts)).toEqual([["call 2 slot 1", "call 2 slot 2"]]);
    expect(s.state.rounds[1]!.options.map((o) => o.status)).toEqual(["ready", "ready", "ready"]);
    expect(out.filter((m) => m.type === "option.ready")).toHaveLength(6);
  });

  it("with firstFast off the first round waits for the director (the round-1 behaviour)", async () => {
    const { s, add, store: _store, dir } = setup();
    const cfg = { ...defaultConfig({ LIVEPAD_DATA_DIR: dir, LIVEPAD_FIRST_FAST: "0" }) };
    const director = new FakeDirector();
    const gen = new FakeGen();
    const runner = new RoundRunner(cfg, director, gen, new BudgetGuard({ sessionAud: 3, dayAud: 8 }, join(dir, "b2.json"), () => "2026-12-10"));
    add("a");
    await runner.live(s);
    expect(gen.gens.map((g) => g.req.prompts)).toEqual([["call 1 slot 0", "call 1 slot 1", "call 1 slot 2"]]);
  });

  it("streamed director: each slot goes to the GPU the moment its prompt is complete, before the reply ends", async () => {
    const { runner, director, gen, s, add } = setup();
    add("a");
    await runner.live(s); // round 1 makes the brief
    const gate = deferred<void>();
    director.stream = gate.promise;
    add("b", Date.now() + 10, 600);
    const r = runner.start(s);
    await until(() => gen.gens.length === 5); // round 1 made 2 calls; now slot 0 fast, then slots 1 and 2 from the stream
    expect(director.finished).toBe(1); // the second reply has not ended yet
    expect(gen.gens.slice(3).map((g) => g.req.prompts)).toEqual([["call 2 slot 1"], ["call 2 slot 2"]]);
    gate.resolve();
    await (await r)!.done;
    expect(gen.gens).toHaveLength(5);
    const t = timings(s.dir).at(-1)!;
    expect(t.slotMode).toBe("stream");
    expect(t.sentMs!.every((x) => typeof x === "number")).toBe(true);
  });

  it("batchSlots: the director's slots go out as one batched job", async () => {
    const { s, add, dir } = setup();
    const cfg = defaultConfig({ LIVEPAD_DATA_DIR: dir, LIVEPAD_BATCH_SLOTS: "1" });
    const director = new FakeDirector();
    const gen = new FakeGen();
    const runner = new RoundRunner(cfg, director, gen, new BudgetGuard({ sessionAud: 3, dayAud: 8 }, join(dir, "b3.json"), () => "2026-12-10"));
    add("a");
    await runner.live(s);
    expect(gen.gens.map((g) => [g.req.prompts, !!g.req.batch])).toEqual([
      [[firstPrompt([])], false],
      [["call 1 slot 1", "call 1 slot 2"], true],
    ]);
    expect(s.state.rounds[0]!.options.map((o) => o.status)).toEqual(["ready", "ready", "ready"]);
  });

  it("the fast slot 0 carries the words said since the last round", async () => {
    const { runner, gen, s, add, say } = setup();
    add("a");
    await runner.live(s);
    add("b", Date.now() + 10, 600);
    say("n1", "add a moon");
    await runner.live(s);
    expect(gen.gens[2]!.req.prompts).toEqual([`call 1 slot 0 Change: add a moon (do not write these words in the picture). ${CLEANUP_SUFFIX}`]);
    // no quotation marks: klein writes quoted words into the picture as lettering
    expect(fastPrompt(`a man. ${CLEANUP_SUFFIX}`, ["Add a dog."])).toBe(`a man. Change: add a dog (do not write these words in the picture). ${CLEANUP_SUFFIX}`);
    expect(fastPrompt("a man.", ["A big grin.", "Make it night!"])).toBe("a man. Change: a big grin; make it night (do not write these words in the picture).");
    expect(fastPrompt("a man.", [])).toBe("a man.");
  });

  it("a page or screen mockup's fast prompt leaves out his words (klein lettered them) and asks for grey bars", () => {
    const p = firstPrompt(["landing page for a metronome app with a headline, a sign up button and three feature cards"]);
    expect(p).not.toMatch(/metronome|sign up|headline/i);
    expect(p).toContain("plain grey bars");
    expect(firstPrompt(["a cosy cabin in the snow"])).toContain("cosy cabin");
    expect(firstPrompt(["a coat with big brass buttons and a cafe menu"])).toContain("brass buttons");
    const f = fastPrompt("A dark landing page mockup.", ["make the sign up button orange"]);
    expect(f).toContain("plain grey bars");
  });

  it("a director prompt for a mockup loses the words that name text and gains the grey bars sentence", () => {
    const p = mockupSafe(`A clean landing page for a metronome app: a thick white headline bar, a teal sign up button. ${CLEANUP_SUFFIX}`);
    expect(p).toBe(`A clean landing page for a metronome app: a thick white bar, a teal button. ${MOCKUP_TEXT} ${CLEANUP_SUFFIX}`);
    expect(mockupSafe(p)).toBe(p);
    expect(mockupSafe("a cabin in the snow")).toBe("a cabin in the snow");
  });

  it("the fast inpaint prompt edits the first image and never mentions a marked area (live: klein pasted the whole page there)", () => {
    const p = inpaintFastPrompt(["Make this a big clock face."]);
    expect(p).toBe("In this picture: make this a big clock face (do not write these words in the picture). Keep the rest of the picture as it is, with its style, lighting and perspective.");
    expect(p).not.toMatch(/marked|area/);
  });

  it("a name's picture goes only to the last option: it pulls the layout away from the sketch (r2b namepic sheets)", async () => {
    const { runner, gen, s, add, say, cfg } = setup();
    s.handle({ v: 1, type: "session.update", project: "market" } as ClientMessage, "c");
    namesFor(cfg).set("market", "Reedmen", "reed giants with basket heads");
    await namesFor(cfg).setImage("market", "Reedmen", await jpeg());
    add("a");
    say("n1", "a Reedman far off");
    await runner.live(s);
    await until(() => gen.gens.reduce((a, g) => a + g.req.prompts.length, 0) === 3);
    const bySlot = new Map<string, boolean>();
    for (const g of gen.gens) for (const p of g.req.prompts) bySlot.set(p, !!g.req.namePngs?.length);
    const slots = [...bySlot.entries()];
    expect(slots.filter(([, pic]) => pic).map(([p]) => p)).toEqual(["call 1 slot 2"]);
    expect(slots).toHaveLength(3);
  });

  it("the fast prompts carry the looks of the names said, since the image model does not know them", () => {
    const names = [
      { name: "Meg Berry", looks: "a baker in a white coat with a tall paper hat" },
      { name: "Reedmen", looks: "reed giants with basket heads" },
      { name: "Nobody" },
    ];
    expect(firstPrompt(["Meg Berry with her cart"], names)).toBe(
      `The sketch as drawn, as a clean finished image. It shows: Meg Berry with her cart (do not write these words in the picture). Meg Berry is a baker in a white coat with a tall paper hat. ${CLEANUP_SUFFIX}`,
    );
    expect(fastPrompt("a plain.", ["a Reedman walks by"], names)).toBe(
      "a plain. Change: a Reedman walks by (do not write these words in the picture). Reedmen are reed giants with basket heads.",
    );
    expect(inpaintFastPrompt(["put Meg Berry here"], names)).toContain("Meg Berry is a baker in a white coat with a tall paper hat.");
    // a name without looks, or not said, adds nothing
    expect(firstPrompt(["Nobody here"], names)).toBe(firstPrompt(["Nobody here"]));
  });

  it("one stable seed per slot per page", async () => {
    const { runner, gen, s, add, pageId } = setup();
    add("a");
    await runner.live(s);
    add("b", Date.now() + 10, 600);
    await runner.live(s);
    const seeds = gen.gens.flatMap((g) => g.req.seeds ?? []);
    const want = [0, 1, 2].map((k) => slotSeed(pageId, k));
    expect(seeds).toEqual([...want, want[0], want[1], want[2]]);
    expect(new Set(want).size).toBe(3);
    expect(slotSeed("pg_other", 0)).not.toBe(want[0]);
  });

  it("keeps the page brief and each slot's prompt for the next director call", async () => {
    const { runner, director, s, add, dir } = setup();
    add("a");
    await runner.live(s);
    add("b", Date.now() + 10, 600);
    await runner.live(s);
    expect(director.calls[0]!.brief).toBeUndefined();
    expect(director.calls[1]!.brief).toBe("a test page 1");
    expect(director.calls[1]!.slotPrompts).toEqual(["call 1 slot 0", "call 1 slot 1", "call 1 slot 2"]);
    // survives a server restart
    const again = new RoundRunner(defaultConfig({ LIVEPAD_DATA_DIR: dir }), director, new FakeGen(), new BudgetGuard({ sessionAud: 3, dayAud: 8 }, join(dir, "b.json")));
    expect(again.pages.get(s.id, s.dir, s.state.currentPageId).brief).toBe("a test page 2");
  });

  it("the director gets only words it has not seen, and an edited segment again", async () => {
    const { runner, director, s, add, say } = setup();
    add("a");
    say("n1", "a big toothy grin");
    await runner.live(s);
    say("n2", "make it darker");
    await runner.live(s);
    expect(director.calls[0]!.newSegments.map((x) => x.text)).toEqual(["a big toothy grin"]);
    expect(director.calls[1]!.newSegments.map((x) => x.text)).toEqual(["make it darker"]);
    s.handle({ v: 1, type: "transcript.edit", segmentId: "n1", text: "a small closed smile" } as ClientMessage, "c");
    await runner.live(s);
    expect(director.calls[2]!.newSegments.map((x) => x.text)).toEqual(["a small closed smile"]);
  });

  it("after a pick, older strokes leave the image input and the intents; slots vary the picked direction", async () => {
    const { runner, director, gen, s, add } = setup();
    add("old", Date.now() - 2000);
    await runner.live(s);
    const picked = s.state.rounds[0]!.options[1]!;
    s.handle({ v: 1, type: "option.pick", optionId: picked.id } as ClientMessage, "c");
    add("new", Date.now() + 50, 600);
    await runner.live(s);
    const call = director.calls[1]!;
    expect(call.intents.flatMap((i) => i.strokeIds)).toEqual(["new"]);
    expect(call.picked).toEqual({ prompt: picked.prompt });
    expect(call.underlayPng).toBeDefined();
    // the generator also gets the picked image as its own reference
    expect(gen.gens.at(-1)!.req.underlayPng).toBeDefined();
  });

  it("inpaint fires on lasso + words over a reference page; a lasso alone stays live", async () => {
    const { runner, gen, s, pageId } = setup();
    // turn the page into a reference page
    const ref = await jpeg();
    const { pushReference } = await import("../../src/live/actions.js");
    const page = await pushReference(s, ref, "render");
    s.handle({ v: 1, type: "page.select", pageId: page.id } as ClientMessage, "c");
    expect(page.id).not.toBe(pageId);
    const t = Date.now();
    const poly = [{ x: 100, y: 100 }, { x: 400, y: 100 }, { x: 400, y: 300 }, { x: 100, y: 300 }];
    s.handle({ v: 1, type: "selection.add", selection: { id: "sel1", pageId: page.id, polygon: poly, t0: t, t1: t + 200 } } as ClientMessage, "c");
    await runner.live(s);
    expect(s.state.rounds.at(-1)!.mode).toBe("live");
    s.handle({ v: 1, type: "selection.add", selection: { id: "sel2", pageId: page.id, polygon: poly, t0: t + 1000, t1: t + 1200 } } as ClientMessage, "c");
    s.handle({ v: 1, type: "note.add", id: "n1", text: "remove the hat", t: t + 1500 } as ClientMessage, "c");
    await runner.live(s);
    const r = s.state.rounds.at(-1)!;
    expect(r.mode).toBe("inpaint");
    expect(gen.inpaints).toHaveLength(r.options.length);
    expect(gen.inpaints[0]!.imagePng.equals(readFileSync(join(s.dir, page.refImage!)))).toBe(true);
    // mask: white inside the lasso, black outside
    const mask = await decode(gen.inpaints[0]!.maskPng);
    const px = (x: number, y: number) => mask.data[(Math.round(y) * mask.width + Math.round(x)) * 4]!;
    const k = mask.width / 1000;
    expect(px(250 * k, 200 * k)).toBe(255);
    expect(px(700 * k, 200 * k)).toBe(0);
    expect(r.options.every((o) => o.status === "ready")).toBe(true);
  });

  it("inpaint option 0 goes out from the words before the director answers; the director writes the rest", async () => {
    const { runner, gen, director, s } = setup();
    const { pushReference } = await import("../../src/live/actions.js");
    const page = await pushReference(s, await jpeg(), "render");
    s.handle({ v: 1, type: "page.select", pageId: page.id } as ClientMessage, "c");
    const t = Date.now();
    const poly = [{ x: 100, y: 100 }, { x: 400, y: 100 }, { x: 400, y: 300 }, { x: 100, y: 300 }];
    s.handle({ v: 1, type: "selection.add", selection: { id: "sel1", pageId: page.id, polygon: poly, t0: t, t1: t + 200 } } as ClientMessage, "c");
    s.handle({ v: 1, type: "note.add", id: "n1", text: "Make it a red hat.", t: t + 500 } as ClientMessage, "c");
    let open!: () => void;
    director.gate = new Promise<void>((ok) => (open = ok));
    const started = runner.start(s);
    for (let i = 0; i < 100 && director.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(director.calls).toHaveLength(1); // the director is still writing
    expect(gen.inpaints).toHaveLength(1);
    expect(gen.inpaints[0]!.prompt).toBe(inpaintFastPrompt(["Make it a red hat."]));
    expect(gen.inpaints[0]!.prompt).toContain("make it a red hat (do not write these words");
    // no sketch reference: with the whole page as a reference, klein drew the page into a small lasso
    expect(gen.inpaints[0]!.sketchPng).toBeUndefined();
    open();
    const r = await started;
    await r!.done;
    expect(r!.round.mode).toBe("inpaint");
    expect(gen.inpaints).toHaveLength(2);
    expect(gen.inpaints[1]!.prompt).toBe("call 1 slot 1");
    expect(gen.inpaints[1]!.sketchPng).toBeDefined();
  });

  it("a newer round cancels the older round's unfinished jobs", async () => {
    const { runner, s, add, out } = setup(150);
    add("a");
    const r1 = await runner.start(s); // commits when slot 0 is ready; slots 1, 2 still running
    expect(r1!.round.options.length).toBe(3);
    add("b", Date.now() + 10, 600);
    const r2 = await runner.start(s);
    await r1!.done;
    await r2!.done;
    const failed = out.filter((m) => m.type === "option.failed" && m.roundId === r1!.round.id);
    expect(failed.length).toBeGreaterThanOrEqual(1);
    expect(failed.every((m) => m.type === "option.failed" && m.reason === "superseded by a newer round")).toBe(true);
    expect(s.state.rounds[1]!.options.every((o) => o.status === "ready")).toBe(true);
  });

  it("a superseded round settles every option even when the provider ignores the abort", async () => {
    const { runner, s, add, out, gen } = setup(150);
    add("a");
    await runner.live(s); // the page has a brief now
    // the next round's slot 1 never finishes and never sees the abort (a hung HTTP request)
    const orig = gen.generate.bind(gen);
    let hang = true;
    gen.generate = (req) => {
      const jobs = orig(req);
      if (hang && req.prompts.length > 1) {
        hang = false;
        jobs[0] = new Promise(() => {});
      }
      return jobs;
    };
    add("b", Date.now() + 10, 600);
    const r1 = await runner.start(s);
    add("c", Date.now() + 20, 300);
    const r2 = await runner.start(s);
    await r2!.done;
    await Promise.race([r1!.done, new Promise((_, no) => setTimeout(() => no(new Error("older round never settled")), 1500))]);
    const settled = out.filter((m) => (m.type === "option.ready" || m.type === "option.failed") && m.roundId === r1!.round.id);
    expect(settled.length).toBe(3);
  });

  it("director failure: a notice, the other slots fail, the fast slot 0 still lands", async () => {
    const { runner, director, s, add, out } = setup();
    add("a");
    await runner.live(s);
    director.fail = new Error("boom");
    add("b", Date.now() + 10, 600);
    await runner.live(s);
    const r = s.state.rounds[1]!;
    expect(r.options.map((o) => o.status)).toEqual(["ready", "failed", "failed"]);
    const notices = out.flatMap((m) => (m.type === "notice" ? [m.text] : []));
    expect(notices).toContain(strings.directorFailed);
    expect(JSON.stringify(out)).not.toContain("boom"); // the raw error stays in the log and timings.json
  });

  it("sends a close-up of the newest intent only when it is small on the page", async () => {
    const { runner, director, s, pageId } = setup();
    const t = Date.now();
    s.handle({ v: 1, type: "stroke.add", stroke: line(50, 50, 950, 650, t, t + 300, { id: "big", pageId }) } as ClientMessage, "c");
    await runner.live(s);
    expect(director.calls[0]!.cropPng).toBeUndefined();
    s.handle({ v: 1, type: "stroke.add", stroke: line(500, 300, 540, 305, t + 5000, t + 5200, { id: "mouth", pageId }) } as ClientMessage, "c");
    await runner.live(s);
    expect(director.calls[1]!.cropPng).toBeDefined();
    expect(director.calls[1]!.cropOf).toBe(`I${director.calls[1]!.intents.length}`);
  });

  it("intent summaries from the director replace the heuristic ones", async () => {
    const { runner, s, add } = setup();
    add("a");
    await runner.live(s);
    expect(s.state.intents[0]!.summary).toMatch(/^model: /);
  });

  it("speech from before the page was shown does not reach its director call", async () => {
    const { runner, director, s, say } = setup();
    say("old", "this belongs to page one", Date.now() - 20000);
    const page2 = { id: "pg_two", aspect: 0.75 };
    s.handle({ v: 1, type: "page.add", page: page2 } as ClientMessage, "c");
    s.handle({ v: 1, type: "page.select", pageId: page2.id } as ClientMessage, "c");
    runner.pageShown(s, page2.id);
    say("new", "a lighthouse at night");
    await runner.live(s);
    expect(director.calls[0]!.newSegments.map((x) => x.id)).toEqual(["new"]);
  });

  it("appends one timings line per round", async () => {
    const { runner, s, add, dir: _dir } = setup();
    add("a");
    await runner.live(s);
    add("b", Date.now() + 10, 600);
    await runner.live(s);
    const lines = timings(s.dir);
    expect(lines).toHaveLength(2);
    const [a, b] = lines;
    expect(a!.fast).toBe(true); // round 2: the first round on a page sends slot 0 at once too
    expect(b!.fast).toBe(true);
    for (const t of lines) {
      expect(t.fireAt).toBeLessThanOrEqual(t.snapshotAt!);
      expect(t.snapshotAt!).toBeLessThanOrEqual(t.directorAt!);
      expect(t.firstOptionAt!).toBeLessThanOrEqual(t.allOptionsAt!);
      expect(t.penUpAt).toBeDefined();
      expect(t.optionMs.every((x) => typeof x === "number")).toBe(true);
      expect(t.gpuMs).toEqual([900, 900, 900]);
      expect(t.director).toMatchObject({ inputTokens: 900, outputTokens: 200, costAud: 0.001 });
    }
    expect(existsSync(join(s.dir, "timings.jsonl"))).toBe(true);
  });
});

describe("titles from the director", () => {
  it("the first reply on a page names an untitled page and an Untitled session; later replies do not", async () => {
    const { store, runner, director } = setup();
    const s = store.create({});
    const pageId = s.state.currentPageId;
    director.title = "Paper lantern";
    s.handle({ v: 1, type: "stroke.add", stroke: line(100, 100, 500, 500, Date.now(), Date.now() + 400, { id: "a", pageId }) } as ClientMessage, "c");
    await (await runner.start(s))!.done;
    expect(s.state.pages[0]!.title).toBe("Paper lantern 1");
    expect(s.state.title).toBe("Paper lantern 1");
    expect(store.list().find((x) => x.id === s.id)!.title).toBe("Paper lantern 1");
    s.handle({ v: 1, type: "stroke.add", stroke: line(150, 100, 500, 500, Date.now(), Date.now() + 400, { id: "b", pageId }) } as ClientMessage, "c");
    await (await runner.start(s))!.done;
    expect(s.state.pages[0]!.title).toBe("Paper lantern 1");
  });

  it("never overwrites a typed page or session title", async () => {
    const { runner, director, s, add, pageId } = setup();
    director.title = "Paper lantern";
    s.handle({ v: 1, type: "page.rename", pageId, title: "Typed" } as ClientMessage, "c");
    add("a");
    await (await runner.start(s))!.done;
    expect(s.state.pages[0]!.title).toBe("Typed");
    expect(s.state.title).toBe("t");
  });
});
