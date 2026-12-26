import { describe, expect, it } from "vitest";
import { assignWords, normalize, score, wordErrors, type BenchEvent } from "../../../stt/bench/metrics.js";

describe("bench metrics", () => {
  it("normalizes text to lowercase words without punctuation", () => {
    expect(normalize("Make the Reedmen taller. Yes, exactly!")).toEqual(["make", "the", "reedmen", "taller", "yes", "exactly"]);
    expect(normalize("don't")).toEqual(["don't"]);
  });

  it("counts word edits", () => {
    expect(wordErrors(["a", "b", "c"], ["a", "b", "c"])).toBe(0);
    expect(wordErrors(["a", "b", "c"], ["a", "x", "c"])).toBe(1);
    expect(wordErrors(["a", "b", "c"], ["a", "c"])).toBe(1);
    expect(wordErrors(["a", "b"], ["a", "b", "c", "d"])).toBe(2);
  });

  it("assigns final words to the nearest phrase by time", () => {
    const phrases = [
      { i: 0, text: "a b", startMs: 1000, endMs: 2000 },
      { i: 1, text: "c", startMs: 5000, endMs: 6000 },
    ];
    const words = [
      { w: "a", t0: 980, t1: 1500 },
      { w: "b", t0: 1500, t1: 2100 },
      { w: "c", t0: 4900, t1: 6000 },
    ];
    expect(assignWords(phrases, words).map((p) => p.map((w) => w.w))).toEqual([["a", "b"], ["c"]]);
  });

  it("scores WER, lags, start error and glossary hits", () => {
    const manifest = {
      rate: 16000,
      durationMs: 10000,
      phrases: [
        { i: 0, text: "make the Reedmen taller", startMs: 1000, endMs: 2000 },
        { i: 1, text: "move this over here", startMs: 5000, endMs: 6000 },
      ],
    };
    const ev: BenchEvent[] = [
      { kind: "partial", atMs: 1500, text: "make the" },
      { kind: "partial", atMs: 2300, text: "make the reed men taller" },
      { kind: "final", atMs: 2900, text: "make the reed men taller", words: [
        { w: "make", t0: 1100, t1: 1300 }, { w: "the", t0: 1300, t1: 1400 }, { w: "reed", t0: 1400, t1: 1600 },
        { w: "men", t0: 1600, t1: 1700 }, { w: "taller", t0: 1700, t1: 2000 } ] },
      { kind: "partial", atMs: 6400, text: "move this over here" },
      { kind: "final", atMs: 7000, text: "Move this over here.", words: [
        { w: "Move", t0: 4950, t1: 5200 }, { w: "this", t0: 5200, t1: 5400 }, { w: "over", t0: 5400, t1: 5700 }, { w: "here.", t0: 5700, t1: 6000 } ] },
    ];
    const s = score(manifest, ev, ["Reedmen", "Meg Berry"]);
    // ref 8 words; hyp "make the reed men taller move this over here": 1 sub + 1 ins = 2
    expect(s.wer).toBeCloseTo(2 / 8);
    expect(s.partialLagMs).toEqual([300, 400]);
    expect(s.finalLagMs).toEqual([900, 1000]);
    expect(s.startErrMs).toEqual([100, 50]);
    expect(s.glossary).toEqual({ hits: 0, total: 1, misses: ["Reedmen -> make the reed men taller"] });
    expect(s.missedPartials).toBe(0);
  });
});
