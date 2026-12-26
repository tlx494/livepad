// The Deepgram stream against a fake server that recognises words from the samples themselves.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SttSegment, SttStartOptions } from "../../src/providers/types.js";
import { DeepgramStream, type DeepgramOptions, type Trouble } from "../../src/speech/deepgram.js";
import { FakeDeepgram, sentence, speech, until } from "../stt/fake-deepgram.js";

let fake: FakeDeepgram;
let url: string;
beforeEach(async () => {
  fake = new FakeDeepgram();
  url = await fake.listen();
});
afterEach(() => fake.close());

function open(over: Partial<DeepgramOptions> = {}, opts: SttStartOptions = {}) {
  const partials: SttSegment[] = [];
  const finals: SttSegment[] = [];
  const troubles: Trouble[] = [];
  const logs: string[] = [];
  let ready = 0;
  let cost = 0;
  let billed = 0;
  const s = new DeepgramStream(
    {
      apiKey: "k-secret",
      url,
      model: "nova-3",
      language: "en-AU",
      endpointMs: 300,
      utteranceEndMs: 1000,
      audPerHour: 0.56,
      replayRate: 1000,
      tickMs: 10,
      pingMs: 20,
      watchdogMs: 5000,
      retryMs: 10,
      giveUpMs: 60000,
      contextMs: 20,
      log: (m) => logs.push(m),
      onTrouble: (t) => troubles.push(t),
      onBilled: (s) => (billed += s),
      ...over,
    },
    { onPartial: (x) => partials.push(x), onFinal: (x) => finals.push(x), onReady: () => ready++, onCost: (a) => (cost += a) },
    opts,
  );
  return { s, partials, finals, troubles, logs, ready: () => ready, cost: () => cost, billed: () => billed, text: () => finals.map((f) => f.text).join(" "), words: () => finals.flatMap((f) => f.words) };
}
const feed = (s: DeepgramStream, chunks: Int16Array[]) => chunks.forEach((c) => s.write(c));
const w = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => `w${a + i}`).join(" ");

describe("DeepgramStream", () => {
  it("sends the key as a Token header and the first keyterms in the query", async () => {
    const r = open({}, { hints: ["Reedmen"] });
    await until(() => r.ready() === 1);
    expect(fake.conns[0]!.auth).toBe("Token k-secret");
    expect(fake.conns[0]!.query.getAll("keyterm")).toEqual(["Reedmen"]);
    expect(r.s.ready).toBe(true);
    await r.s.end();
  });

  it("shows partials that grow across is_final pieces, then one final with the same id and word times", async () => {
    const r = open();
    // nine words back to back are 1.8 s, so the fake closes a piece mid-sentence
    feed(r.s, [...speech(0, 0), ...sentence(1, 9)]);
    await until(() => r.finals.length === 1);
    expect(r.finals[0]!.text).toBe(w(1, 9));
    expect(r.finals[0]!.words[0]).toEqual({ w: "w1", t0: 200, t1: 400 });
    expect(r.finals[0]!.words[8]).toEqual({ w: "w9", t0: 1800, t1: 2000 });
    expect(r.partials.at(-1)!.text).toBe(w(1, 9));
    expect(new Set([...r.partials, ...r.finals].map((x) => x.id)).size).toBe(1);
    feed(r.s, sentence(10, 11));
    await until(() => r.finals.length === 2);
    expect(r.finals[1]!.id).not.toBe(r.finals[0]!.id);
    await r.s.end();
    expect(r.finals).toHaveLength(2);
  });

  it("keeps audio written before the connection opens", async () => {
    const r = open();
    feed(r.s, sentence(1, 3));
    await r.s.end();
    expect(r.text()).toBe(w(1, 3));
  });

  it("closes with CloseStream and delivers the words still in flight", async () => {
    const r = open();
    feed(r.s, speech(1, 1, 2, 2));
    await r.s.end();
    expect(r.text()).toBe("w1 w2");
    expect(fake.conns[0]!.texts.at(-1)!.type).toBe("CloseStream");
  });

  it("ends an utterance on UtteranceEnd when speech_final never comes", async () => {
    fake.behaviour.noSpeechFinal = true;
    const r = open();
    feed(r.s, sentence(1, 2));
    await until(() => r.finals.length === 1);
    expect(r.text()).toBe("w1 w2");
    await r.s.end();
  });

  it("cuts a long unbroken talk into finals instead of holding it until he pauses", async () => {
    const r = open({ maxSegmentMs: 3000 });
    const long: number[] = [];
    for (let n = 1; n <= 40; n++) long.push(n, n);
    feed(r.s, speech(...long));
    await until(() => r.finals.length >= 2);
    await r.s.end();
    expect(r.text()).toBe(w(1, 40));
  });

  it("fixes near misses of the names in partials and finals", async () => {
    const r = open({}, { hints: ["W1 w2x"] });
    feed(r.s, sentence(1, 2));
    await until(() => r.finals.length === 1);
    expect(r.text()).toBe("W1 w2x");
    await r.s.end();
  });

  describe("keep-alive", () => {
    it("sends KeepAlive as text while no audio comes, and none while it does", async () => {
      const r = open({ keepAliveMs: 40 });
      await until(() => r.ready() === 1);
      await until(() => fake.conns[0]!.texts.filter((t) => t.type === "KeepAlive").length >= 2);
      const n = fake.conns[0]!.texts.filter((t) => t.type === "KeepAlive").length;
      for (let i = 0; i < 12; i++) {
        feed(r.s, speech(0));
        await new Promise((ok) => setTimeout(ok, 10));
      }
      expect(fake.conns[0]!.texts.filter((t) => t.type === "KeepAlive").length).toBeLessThanOrEqual(n + 1);
      await r.s.end();
    });

    it("asks for the words in flight when the audio stops mid-sentence", async () => {
      const r = open({ finalizeIdleMs: 50 });
      feed(r.s, speech(1, 1, 2, 2));
      await until(() => r.finals.length === 1);
      expect(r.text()).toBe("w1 w2");
      expect(fake.conns[0]!.texts.filter((t) => t.type === "Finalize")).toHaveLength(1);
      await r.s.end();
    });
  });

  describe("keyterms", () => {
    it("replaces the list mid-stream when it changes, without reconnecting", async () => {
      let terms = ["Reedmen"];
      const r = open({}, { live: () => ({ hints: terms, keyterms: terms }) });
      await until(() => r.ready() === 1);
      expect(fake.conns[0]!.query.getAll("keyterm")).toEqual(["Reedmen"]);
      await new Promise((ok) => setTimeout(ok, 60));
      expect(fake.conns[0]!.texts.filter((t) => t.type === "Configure")).toEqual([]);
      terms = ["Reedmen", "Lamplighter"];
      await until(() => fake.conns[0]!.texts.some((t) => t.type === "Configure"));
      expect(fake.conns[0]!.texts.find((t) => t.type === "Configure")!.keyterms).toEqual(["Reedmen", "Lamplighter"]);
      await new Promise((ok) => setTimeout(ok, 60));
      expect(fake.conns[0]!.texts.filter((t) => t.type === "Configure")).toHaveLength(1);
      expect(fake.conns).toHaveLength(1);
      await r.s.end();
    });

    it("sends a shorter list when Deepgram says the list is over its limit", async () => {
      const many = Array.from({ length: 60 }, (_, i) => `term number ${i}`);
      let terms: string[] = [];
      fake.behaviour.configureFailure = (k) => (k.length > 20 ? "CONFIGURE_KEYTERM_LIMIT_EXCEEDED" : undefined);
      const r = open({}, { live: () => ({ hints: [], keyterms: terms }) });
      await until(() => r.ready() === 1);
      terms = many;
      await until(() => fake.conns[0]!.texts.some((t) => t.type === "Configure" && t.keyterms!.length <= 20 && t.keyterms!.length > 0));
      await r.s.end();
    });

    it("connects with a shorter list when the first one is refused as too long", async () => {
      fake.behaviour.refuse = (_n, q) => (q.getAll("keyterm").length > 20 ? { status: 400, error: "Keyterm limit exceeded. The maximum number of tokens across all keyterms is 500." } : undefined);
      const r = open({}, { hints: Array.from({ length: 60 }, (_, i) => `term number ${i}`) });
      feed(r.s, sentence(1, 2));
      await r.s.end();
      expect(r.text()).toBe("w1 w2");
      expect(r.troubles).toEqual([]);
    });
  });

  describe("reconnect", () => {
    it("replays from the last final after a cut: no word lost, none twice, times on the run's clock", async () => {
      fake.behaviour.cutAfterMs = (n) => (n === 0 ? 2500 : undefined);
      const r = open();
      feed(r.s, [...sentence(1, 5), ...sentence(6, 12), ...sentence(13, 15)]);
      await r.s.end();
      expect(fake.conns).toHaveLength(2);
      expect(r.words().map((x) => x.w).join(" ")).toBe(w(1, 15));
      // w13 starts after 5 words + pause + 7 words + pause = 3000 ms
      expect(r.words().find((x) => x.w === "w13")).toEqual({ w: "w13", t0: 3000, t1: 3200 });
      expect(fake.conns[1]!.audioMs).toBeLessThan(3900);
      expect(r.troubles).toEqual([]);
    });

    it("notices a silent drop by the missing pongs and recovers", async () => {
      fake.behaviour.freezeAfterMs = (n) => (n === 0 ? 1700 : undefined);
      const r = open({ watchdogMs: 150 });
      feed(r.s, [...sentence(1, 5), ...sentence(6, 9)]);
      await until(() => r.finals.map((f) => f.text).join(" ") === w(1, 9));
      expect(fake.conns).toHaveLength(2);
      await r.s.end();
    });

    it("takes audio written while the line is down", async () => {
      fake.behaviour.cutAfterMs = (n) => (n === 0 ? 1300 : undefined);
      fake.behaviour.refuse = (n) => (n === 1 || n === 2 ? { status: 503, error: "busy" } : undefined);
      const r = open();
      feed(r.s, sentence(1, 5));
      await until(() => fake.attempts >= 2);
      feed(r.s, sentence(6, 8));
      await r.s.end();
      expect(r.text()).toBe(w(1, 8));
      expect(fake.attempts).toBe(4);
    });

    it("carries the current keyterms to the new connection", async () => {
      let terms = ["Reedmen"];
      const r = open({}, { live: () => ({ hints: [], keyterms: terms }) });
      await until(() => r.ready() === 1);
      terms = ["Gardener"];
      await until(() => fake.conns[0]!.texts.some((t) => t.type === "Configure"));
      fake.conns[0]!.ws.terminate();
      await until(() => fake.conns.length === 2);
      expect(fake.conns[1]!.query.getAll("keyterm")).toEqual(["Gardener"]);
      await r.s.end();
    });

    it("sends a backlog no faster than the replay rate", async () => {
      const r = open({ replayRate: 10, burstMs: 500 });
      await until(() => r.ready() === 1);
      feed(r.s, speech(...Array<number>(40).fill(0)));
      await new Promise((ok) => setTimeout(ok, 100));
      // 500 ms at once, then at most 10x real time
      expect(fake.conns[0]!.audioMs).toBeGreaterThanOrEqual(500);
      expect(fake.conns[0]!.audioMs).toBeLessThan(2600);
      await until(() => fake.conns[0]!.audioMs === 4000);
      await r.s.end();
    });
  });

  describe("trouble", () => {
    it.each([
      [401, "rejected"],
      [403, "rejected"],
      [402, "credit"],
      [400, "refused"],
    ] as const)("reports HTTP %i as %s at once, without retrying", async (status, want) => {
      fake.behaviour.refuse = () => ({ status, error: "no" });
      const r = open();
      await until(() => r.troubles.length === 1);
      expect(r.troubles).toEqual([want]);
      await new Promise((ok) => setTimeout(ok, 60));
      expect(fake.attempts).toBe(1);
      await r.s.end();
    });

    it("reports unreachable once after giveUpMs and hands over the audio that has no final yet", async () => {
      fake.behaviour.cutAfterMs = () => 1300; // w1..w5 and the pause are final, then every line drops
      fake.behaviour.refuse = (n) => (n > 0 ? { status: 503, error: "down" } : undefined);
      const r = open({ giveUpMs: 150 });
      feed(r.s, sentence(1, 5));
      await until(() => r.finals.length === 1);
      feed(r.s, sentence(6, 7));
      await until(() => r.troubles.length === 1);
      expect(r.troubles).toEqual(["unreachable"]);
      const h = r.s.handOver();
      expect(h.offsetMs).toBe(1300);
      expect(h.audio.reduce((a, c) => a + c.length, 0)).toBe(7 * 1600);
      expect(h.carryId).toBeUndefined();
      const n = fake.attempts;
      await new Promise((ok) => setTimeout(ok, 60));
      expect(fake.attempts).toBe(n);
      await r.s.end();
    });

    it("hands over the id of a partial on screen, and first settles the words that are final", async () => {
      const r = open();
      feed(r.s, speech(1, 1, 2, 2));
      await until(() => r.partials.at(-1)?.text === "w1 w2");
      expect(r.s.handOver().carryId).toBe(r.partials[0]!.id);
      const r2 = open();
      feed(r2.s, speech(1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6));
      await until(() => r2.partials.at(-1)?.text === w(1, 6));
      const h = r2.s.handOver();
      expect(r2.text()).toBe(w(1, 5)); // the first second is final on Deepgram's side
      expect(h.carryId).toBeUndefined();
      expect(h.offsetMs).toBe(1000);
    });

    it("never writes the key or the names to the log", async () => {
      fake.behaviour.refuse = (n) => (n < 2 ? { status: 503, error: "down k-secret" } : undefined);
      const r = open({}, { hints: ["Reedmen"] });
      await until(() => r.ready() === 1);
      await r.s.end();
      expect(r.logs.length).toBeGreaterThan(0);
      expect(r.logs.join("\n")).not.toMatch(/k-secret|Reedmen/);
    });

    it("ends in bounded time with the last partial when the line never comes back", async () => {
      fake.behaviour.cutAfterMs = () => 400;
      fake.behaviour.refuse = (n) => (n > 0 ? { status: 503, error: "down" } : undefined);
      const r = open({ endWaitMs: 100 });
      feed(r.s, speech(1, 1, 2, 2));
      await until(() => r.partials.at(-1)?.text === "w1 w2");
      await r.s.end();
      expect(r.text()).toBe("w1 w2");
    });
  });

  it("counts the cost of the audio it sent", async () => {
    const r = open({ audPerHour: 3600 });
    feed(r.s, sentence(1, 2));
    await r.s.end();
    expect(r.cost()).toBeCloseTo(0.7, 5);
    expect(r.billed()).toBeCloseTo(0.7, 5); // seconds
  });
});
