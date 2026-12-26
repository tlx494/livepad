// Round 8 (Z1): the limit is on a stranger's own money, so it has to count what the providers bill, also for work
// nobody waits for any more, and hold when several designs draw at once. RunPod here is a fake that bills like the
// real one: once it has started on a picture, it is paid for, whoever hung up.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientMessage } from "../../../shared/src/protocol.js";
import { defaultConfig } from "../../src/config.js";
import { BudgetGuard } from "../../src/live/budget.js";
import { RoundRunner } from "../../src/live/rounds.js";
import { HaikuDirector, HAIKU_DEFAULTS, type DirectorCall, type HaikuSettings, type LookCall } from "../../src/providers/director-haiku.js";
import { encodePng } from "../../src/providers/runpod-composite.js";
import { PublicRunpodImageGen, PUBLIC_RUNPOD_DEFAULTS, type PublicRunpodSettings } from "../../src/providers/runpod-public.js";
import { StubDirector } from "../../src/providers/stub.js";
import { SessionStore } from "../../src/session/store.js";
import { line } from "../helpers.js";
import { tempDir } from "../tmp.js";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const png = await encodePng({ width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4).fill(200) });
const USD = 0.02;
const settings: PublicRunpodSettings = { ...PUBLIC_RUNPOD_DEFAULTS, apiKey: "rpa_fake", baseUrl: "https://api.test/v2", usdToAud: 1, pollMs: 5, timeoutMs: 1000, requestTimeoutMs: 500 };

interface FakeOpts {
  ms?: number;
  /** what /runsync answers first */
  first?: "COMPLETED" | "IN_QUEUE" | "IN_PROGRESS";
  cost?: unknown;
  result?: string;
  download?: () => Response;
  refuse?: number;
}
function runpod(o: FakeOpts = {}) {
  const seen = { jobs: 0, cancelled: [] as string[], downloads: [] as string[], hungUp: 0 };
  const doFetch = (async (at: string | URL | Request, init?: RequestInit) => {
    const url = String(at);
    if (!url.startsWith("https://api.test/")) {
      seen.downloads.push(url);
      return o.download?.() ?? new Response(new Uint8Array(png));
    }
    if (url.includes("/cancel/")) {
      seen.cancelled.push(url.split("/").at(-1)!);
      return Response.json({});
    }
    const id = `job-${++seen.jobs}`;
    init?.signal?.addEventListener("abort", () => seen.hungUp++);
    await wait(o.ms ?? 30);
    if (o.refuse) return new Response("no", { status: o.refuse });
    const status = url.endsWith("/runsync") ? (o.first ?? "COMPLETED") : "COMPLETED";
    return Response.json({ id, status, ...(status === "COMPLETED" ? { output: { result: o.result ?? "https://img.test/1.png", ...(o.cost === undefined ? { cost: USD } : o.cost === null ? {} : { cost: o.cost }) } } : {}) });
  }) as typeof fetch;
  return { seen, gen: new PublicRunpodImageGen(settings, { fetch: doFetch }) };
}

function setup(gen: PublicRunpodImageGen, caps = { sessionAud: 3, dayAud: 8 }) {
  const dir = tempDir("lp-spend-");
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: dir });
  const store = new SessionStore(dir);
  const budget = new BudgetGuard(caps, join(dir, "budget-day.json"), () => "2026-12-24");
  const runner = new RoundRunner(cfg, new StubDirector(0), gen, budget);
  let n = 0;
  const design = () => {
    const s = store.create({ title: `D${++n}` });
    s.handle({ v: 1, type: "stroke.add", stroke: line(100, 100, 400, 400, Date.now() - 200, Date.now(), { id: `st_${n}`, pageId: s.state.currentPageId }) } as ClientMessage, "c");
    return s;
  };
  return { dir, store, budget, runner, design };
}
const req = { prompts: ["a"], sketchPng: png, width: 512, height: 512 };
/** what a call that failed says it cost, now or once it is known */
async function owed(p: Promise<unknown>): Promise<number> {
  const e = (await p.then(() => undefined, (x: unknown) => x)) as { costAud?: number; costLater?: Promise<number> } | undefined;
  return e?.costAud ?? (await e?.costLater) ?? 0;
}

afterEach(() => vi.restoreAllMocks());

describe("a picture nobody waits for any more", () => {
  it("is still paid for: the round moved on, the limit counts it", async () => {
    const { gen, seen } = runpod({ ms: 60 });
    const { runner, budget, design } = setup(gen);
    const s = design();
    const r1 = runner.start(s);
    while (seen.jobs < 3) await wait(5); // its pictures are being made
    s.handle({ v: 1, type: "stroke.add", stroke: line(500, 100, 400, 700, Date.now() - 100, Date.now(), { id: "st_more", pageId: s.state.currentPageId }) } as ClientMessage, "c");
    const r2 = await runner.start(s);
    await (await r1)!.done;
    await r2!.done;
    await wait(150);
    expect(s.state.rounds[0]!.options.some((o) => o.status === "failed")).toBe(true);
    expect(seen.jobs).toBeGreaterThan(3);
    expect(s.state.budget.sessionAud).toBeCloseTo(seen.jobs * USD, 5);
    expect(budget.sync(s).dayAud).toBeCloseTo(seen.jobs * USD, 5);
  });

  it("the request is not hung up on, for its answer says what it cost; one still in the queue is cancelled and free", async () => {
    const made = runpod({ ms: 40 });
    const ac = new AbortController();
    const p = made.gen.generate({ ...req, signal: ac.signal })[0]!;
    const t0 = Date.now();
    setTimeout(() => ac.abort(), 10);
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - t0).toBeLessThan(38); // the round goes on at once
    expect(await owed(p)).toBeCloseTo(USD, 5);
    expect(made.seen).toMatchObject({ hungUp: 0, cancelled: [], downloads: [] });

    for (const [first, aud] of [["IN_QUEUE", 0], ["IN_PROGRESS", 0.006]] as const) {
      const queued = runpod({ ms: 40, first });
      const ac2 = new AbortController();
      const q = queued.gen.generate({ ...req, signal: ac2.signal })[0]!;
      setTimeout(() => ac2.abort(), 10);
      expect(await owed(q), first).toBeCloseTo(aud, 5);
      expect(queued.seen.cancelled).toEqual(["job-1"]);
    }
  });

  it("the same when it is let go while its state is asked for", async () => {
    const slow = runpod({ ms: 30, first: "IN_PROGRESS" });
    const ac = new AbortController();
    const p = slow.gen.generate({ ...req, signal: ac.signal })[0]!;
    setTimeout(() => ac.abort(), 50);
    expect(await owed(p)).toBeCloseTo(0.006, 5);
    expect(slow.seen.cancelled).toEqual(["job-1"]);
  });
});

describe("a picture that went wrong", () => {
  it("made and not fetched is paid for; refused is not", async () => {
    expect(await owed(runpod({ download: () => new Response("gone", { status: 404 }) }).gen.generate(req)[0]!)).toBeCloseTo(USD, 5);
    expect(await owed(runpod({ refuse: 401 }).gen.generate(req)[0]!)).toBe(0);
  });

  it("an answer without a price, or with none that can be right, counts at the list price", async () => {
    for (const cost of [null, 0, -5, "free", Number.NaN]) expect((await runpod({ cost }).gen.generate(req)[0]!).costAud, String(cost)).toBeCloseTo(0.006, 5);
  });

  it("a picture is only fetched over https, and not without end", async () => {
    for (const result of ["http://192.168.1.1/admin", "file:///etc/hosts", "nonsense"]) {
      const r = runpod({ result });
      await expect(r.gen.generate(req)[0]!, result).rejects.toThrow(/no picture address/);
      expect(r.seen.downloads).toEqual([]);
    }
    const endless = new ReadableStream<Uint8Array>({ pull: (c) => c.enqueue(new Uint8Array(4 * 1024 * 1024)) });
    await expect(runpod({ download: () => new Response(endless) }).gen.generate(req)[0]!).rejects.toThrow(/too large/);
  });
});

describe("several at once", () => {
  it("twenty designs that start together stay under the day's limit", async () => {
    const { gen, seen } = runpod({ ms: 40 });
    const { runner, budget, design } = setup(gen, { sessionAud: 3, dayAud: 0.1 });
    const all = Array.from({ length: 20 }, design);
    await Promise.all(all.map((s) => runner.live(s)));
    await wait(100);
    const spent = budget.sync(all[0]!).dayAud;
    expect(spent).toBeCloseTo(seen.jobs * USD, 5);
    // what is asked for at once is set aside at the list price (0.006 here); the fake bills more than the list
    expect(seen.jobs).toBeLessThanOrEqual(Math.ceil(0.1 / 0.006) + 2);
  });

  it("a hundred Refines sent at once stop at the design's limit", async () => {
    const { gen, seen } = runpod({ ms: 40, cost: 0.014 });
    const { runner, design } = setup(gen, { sessionAud: 0.12, dayAud: 8 });
    const s = design();
    await runner.live(s);
    const before = seen.jobs;
    const id = s.state.rounds[0]!.options.find((o) => o.status === "ready")!.id;
    await Promise.all(Array.from({ length: 100 }, () => runner.refine(s, id)));
    await wait(50);
    expect(seen.jobs - before).toBeLessThanOrEqual(6);
    expect(s.state.budget.sessionAud).toBeLessThanOrEqual(0.12 + 0.014);
  });
});

describe("the reader of the page", () => {
  const haiku: HaikuSettings = { ...HAIKU_DEFAULTS, apiKey: "sk-fake", timeoutMs: 40, usdPerMTok: { input: 1, output: 5 }, usdToAud: 1 };
  const input = { mode: "live" as const, snapshotPng: png, boxedPng: png, intents: [], intentsText: "", newSegments: [], n: 3 };
  const hang: DirectorCall = (_r, o) => new Promise((_ok, fail) => o.signal.addEventListener("abort", () => fail(new Error("aborted"))));
  const hangLook: LookCall = (_b, signal) => new Promise((_ok, fail) => signal.addEventListener("abort", () => fail(new Error("aborted"))));

  it("cut off or too late, what it read is counted all the same", async () => {
    const d = new HaikuDirector(haiku, hang, hangLook);
    expect(await owed(d.direct(input))).toBeGreaterThan(0.001);
    const ac = new AbortController();
    const p = d.direct({ ...input, signal: ac.signal });
    setTimeout(() => ac.abort(), 5);
    expect(await owed(p)).toBeGreaterThan(0.001);
    expect(await owed(d.look(input))).toBeGreaterThan(0.0001);
    // never sent, never billed; refused, the same
    expect(await owed(d.direct({ ...input, signal: AbortSignal.abort() }))).toBe(0);
    expect(await owed(new HaikuDirector(haiku, async () => { throw new Error("401"); }).direct(input))).toBe(0);
  });

  it("counts what the last full answer said its question came to", async () => {
    let n = 0;
    const d = new HaikuDirector(haiku, (r, o) => (n++ ? hang(r, o) : Promise.resolve({ text: '{"change":50,"options":[{"prompt":"a"},{"prompt":"b"},{"prompt":"c"}],"brief":"x"}', usage: { input_tokens: 9000, output_tokens: 100 }, stopReason: "end_turn" })));
    await d.direct(input).catch(() => {});
    expect(await owed(d.direct(input))).toBeCloseTo(0.009, 5);
  });
});

describe("the day's record", () => {
  it("damaged, it does not keep the server from starting", () => {
    const dir = tempDir("lp-day-");
    const file = join(dir, "budget-day.json");
    for (const junk of ["", "{", "null", '{"date":5}', '{"date":"2026-12-24","aud":"x"}']) {
      writeFileSync(file, junk);
      const s = new SessionStore(dir).create({});
      const g = new BudgetGuard({ sessionAud: 1, dayAud: 1 }, file, () => "2026-12-24");
      expect(g.canSpend(s), junk).toBe(true);
      expect(g.charge(s, 1.1).dayAud, junk).toBeCloseTo(1.1);
      expect(g.canSpend(s), junk).toBe(false);
    }
  });
});
