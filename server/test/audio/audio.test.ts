import { existsSync, readFileSync } from "node:fs";
import { tempDir } from "../tmp.js";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { encodeAudioFrame } from "../../../shared/src/audio.js";
import { AudioTimeline, loadTimeline, timesPath } from "../../src/audio/timeline.js";
import { WavWriter } from "../../src/audio/wav.js";
import { MicRun } from "../../src/audio/mic.js";
import type { Stt, SttCallbacks } from "../../src/providers/types.js";

const tmp = () => tempDir("livepad-a-");

describe("WavWriter", () => {
  it("writes a valid 16 kHz mono 16-bit WAV with correct sizes", () => {
    const path = join(tmp(), "a.wav");
    const w = new WavWriter(path, 16000);
    w.write(Int16Array.from([1, 2, 3]));
    w.write(Int16Array.from([-1]));
    w.close();
    const b = readFileSync(path);
    expect(b.toString("ascii", 0, 4)).toBe("RIFF");
    expect(b.toString("ascii", 8, 12)).toBe("WAVE");
    expect(b.readUInt32LE(4)).toBe(36 + 8);
    expect(b.readUInt16LE(22)).toBe(1); // mono
    expect(b.readUInt32LE(24)).toBe(16000);
    expect(b.readUInt16LE(34)).toBe(16);
    expect(b.readUInt32LE(40)).toBe(8);
    expect(b.readInt16LE(44 + 6)).toBe(-1);
  });
});

describe("AudioTimeline", () => {
  it("maps stream offsets to session time using each chunk's stamp", () => {
    const tl = new AudioTimeline(16000);
    tl.add(1000, 1600); // 100 ms at t=1000
    tl.add(1100, 1600);
    tl.add(5000, 1600); // gap: mic paused, next chunk stamped later
    expect(tl.toSession(0)).toBe(1000);
    expect(tl.toSession(150)).toBe(1150);
    expect(tl.toSession(210)).toBe(5010);
    expect(tl.toSession(400)).toBe(5200); // past the end: extrapolate from the last chunk
  });
});

describe("MicRun", () => {
  it("writes frames to a WAV and turns STT word offsets into session-time segments", async () => {
    const dir = tmp();
    let cb!: SttCallbacks;
    const written: number[] = [];
    const stt: Stt = {
      name: "fake",
      start(c) {
        cb = c;
        return { write: (pcm) => written.push(pcm.length), end: async () => {} };
      },
    };
    const finals: { text: string; t0: number; t1: number; words: { t0: number }[] }[] = [];
    const partials: string[] = [];
    const run = new MicRun(join(dir, "run.wav"), stt, {
      partial: (s) => partials.push(s.text),
      final: (s) => finals.push(s),
    });
    run.frame(encodeAudioFrame(50000, 0, new Int16Array(1600)));
    run.frame(encodeAudioFrame(50100, 1, new Int16Array(1600)));
    expect(run.frame(new Uint8Array(4))).toBe(false);
    cb.onPartial({ id: "x", text: "make", words: [{ w: "make", t0: 20, t1: 90 }], final: false });
    cb.onFinal({ id: "x", text: "make it red", words: [{ w: "make", t0: 20, t1: 90 }, { w: "it", t0: 100, t1: 130 }, { w: "red", t0: 140, t1: 190 }], final: true });
    await run.close();
    expect(written).toEqual([1600, 1600]);
    expect(partials).toEqual(["make"]);
    expect(finals[0]).toMatchObject({ text: "make it red", t0: 50020, t1: 50190 });
    expect(finals[0]!.words.map((w) => w.t0)).toEqual([50020, 50100, 50140]);
    expect(readFileSync(join(dir, "run.wav")).readUInt32LE(40)).toBe(6400);
  });

  it("saves each frame's session stamp next to the WAV, so a re-transcription maps to session time", async () => {
    const dir = tmp();
    const stt: Stt = { name: "fake", start: () => ({ write: () => {}, end: async () => {} }) };
    const wav = join(dir, "mic_1.wav");
    const run = new MicRun(wav, stt, { partial() {}, final() {} });
    run.frame(encodeAudioFrame(50000, 0, new Int16Array(1600)));
    run.frame(encodeAudioFrame(50100, 1, new Int16Array(1600)));
    run.frame(encodeAudioFrame(60000, 5, new Int16Array(1600))); // paused, frames lost
    await run.close();
    expect(timesPath(wav)).toBe(join(dir, "mic_1.times.jsonl"));
    expect(existsSync(timesPath(wav))).toBe(true);
    const tl = loadTimeline(timesPath(wav));
    expect(tl.toSession(0)).toBe(50000);
    expect(tl.toSession(150)).toBe(50150);
    expect(tl.toSession(250)).toBe(60050);
    expect(timesPath(join(dir, "mic_1.m4a"))).toBe(join(dir, "mic_1.times.jsonl"));
  });
});
