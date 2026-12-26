import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findRecordings, parseWav, toMono16k } from "../../../tools/stt-bench/audio.js";
import { comparable, deepgramCostAud, nameHits, scoreRun, summarise, type RunEvent } from "../../../tools/stt-bench/score.js";
import { tempDir } from "../tmp.js";

function wav(rate: number, channels: number, samples: number[]): Buffer {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + samples.length * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * channels * 2, 28);
  b.writeUInt16LE(channels * 2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((s, i) => b.writeInt16LE(s, 44 + i * 2));
  return b;
}

describe("audio", () => {
  it("reads a 16 kHz mono WAV as it is", () => {
    const w = parseWav(wav(16000, 1, [1, 2, 3]))!;
    expect([...toMono16k(w)]).toEqual([1, 2, 3]);
  });
  it("mixes stereo down and resamples", () => {
    const w = parseWav(wav(32000, 2, [100, 300, 100, 300, 0, 0, 0, 200]))!;
    expect([...toMono16k(w)]).toEqual([200, 50]);
  });
  it("is null for what is not 16-bit PCM WAV", () => {
    expect(parseWav(Buffer.from("not a wav at all, sorry"))).toBeNull();
  });
  it("pairs recordings with their text and names the ones without", () => {
    const d = tempDir("livepad-sb-");
    for (const f of ["a.wav", "a.txt", "b.m4a", "b.txt", "c.aiff", "names.txt", "notes.md"]) writeFileSync(join(d, f), f);
    mkdirSync(join(d, "sub.wav"));
    const r = findRecordings(d);
    expect(r.pairs.map((p) => p.name)).toEqual(["a.wav", "b.m4a"]);
    expect(r.pairs[0]!.text).toBe("a.txt");
    expect(r.noText).toEqual(["c.aiff"]);
  });
});

describe("score", () => {
  it("compares words, not how an engine writes them", () => {
    expect(comparable("OK, 22 metres: twenty-two!")).toEqual(["okay", "twenty", "two", "metres", "twenty", "two"]);
    expect(comparable("the 2nd one")).toEqual(["the", "second", "one"]);
    expect(comparable("105 and 7")).toEqual(["one", "hundred", "and", "five", "and", "seven"]);
  });
  it("counts each said name once per time it was said", () => {
    expect(nameHits("Meg Berry and Meg Berry and the Reedmen", "meg berry and mag berry and the reed men", ["Meg Berry", "Reedmen", "Gardener"])).toEqual({
      said: 3,
      heard: 1,
      missed: ["Meg Berry", "Reedmen"],
    });
  });
  it("scores one run: errors, names, first-words lag and final lag", () => {
    const events: RunEvent[] = [
      { kind: "partial", id: "a", atMs: 900, text: "make" },
      { kind: "partial", id: "a", atMs: 1200, text: "make it" },
      { kind: "final", id: "a", atMs: 1900, text: "Make it red.", words: [{ w: "Make", t0: 400, t1: 600 }, { w: "it", t0: 600, t1: 700 }, { w: "red.", t0: 700, t1: 1300 }] },
    ];
    expect(scoreRun("make it blue", events, [])).toMatchObject({ errors: 1, refWords: 3, firstLagMs: [500], finalLagMs: [600] });
  });
  it("adds files up by words, so a long recording counts for more", () => {
    const run = (errors: number, refWords: number) => ({ errors, refWords, names: { said: 1, heard: 1, missed: [] }, firstLagMs: [100], finalLagMs: [200], hypothesis: "" });
    const s = summarise([run(1, 10), run(0, 90)]);
    expect(s.wer).toBeCloseTo(0.01, 6);
    expect(s.nameRate).toBe(1);
    expect(s.finalLagMedianMs).toBe(200);
  });
  it("knows the price before it starts", () => {
    expect(deepgramCostAud(3600, 2, 0.556)).toBeCloseTo(1.112, 6);
  });
});
