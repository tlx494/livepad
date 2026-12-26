import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compressAudio, deleteOldAudio, repairWavHeader, sweepAudio } from "../../src/audio/archive.js";
import { WavWriter } from "../../src/audio/wav.js";
import { tempDir } from "../tmp.js";

const DAY = 24 * 3600 * 1000;

function wav(path: string, samples = 16000): void {
  const w = new WavWriter(path, 16000);
  const pcm = new Int16Array(samples);
  for (let i = 0; i < samples; i++) pcm[i] = Math.round(8000 * Math.sin(i / 10));
  w.write(pcm);
  w.close();
}

describe("audio archive", () => {
  it("compresses a WAV to AAC next to it and removes the WAV", async () => {
    const dir = tempDir("livepad-arch-");
    const p = join(dir, "mic_1.wav");
    wav(p);
    const calls: string[][] = [];
    const out = await compressAudio(p, async (args) => {
      calls.push(args);
      writeFileSync(args.at(-1)!, "aac");
    });
    expect(out).toBe(join(dir, "mic_1.m4a"));
    expect(calls[0]).toEqual(["-f", "m4af", "-d", "aac", "-b", "32000", p, join(dir, "mic_1.m4a")]);
    expect(existsSync(p)).toBe(false);
  });

  it("keeps the WAV when the converter fails", async () => {
    const dir = tempDir("livepad-arch-");
    const p = join(dir, "mic_1.wav");
    wav(p);
    const out = await compressAudio(p, async () => {
      throw new Error("no afconvert");
    });
    expect(out).toBeUndefined();
    expect(existsSync(p)).toBe(true);
  });

  it.runIf(process.platform === "darwin")("really converts with afconvert (macOS)", async () => {
    const dir = tempDir("livepad-arch-");
    const p = join(dir, "mic_1.wav");
    wav(p, 48000);
    const out = await compressAudio(p);
    expect(out && statSync(out).size).toBeGreaterThan(1000);
    expect(statSync(out!).size).toBeLessThan(96044 / 3);
  });

  it("repairs the size fields of a WAV left open by a crash", () => {
    const dir = tempDir("livepad-arch-");
    const p = join(dir, "mic_1.wav");
    const b = Buffer.alloc(44 + 6400);
    b.write("RIFF", 0, "ascii");
    b.write("WAVE", 8, "ascii");
    b.write("data", 36, "ascii");
    writeFileSync(p, b);
    repairWavHeader(p);
    const r = readFileSync(p);
    expect(r.readUInt32LE(4)).toBe(36 + 6400);
    expect(r.readUInt32LE(40)).toBe(6400);
  });

  it("on start: deletes session audio older than 30 days and compresses WAVs left behind", async () => {
    const data = tempDir("livepad-arch-");
    const now = Date.now();
    const a = join(data, "ses_old", "audio");
    const b = join(data, "ses_new", "audio");
    mkdirSync(a, { recursive: true });
    mkdirSync(b, { recursive: true });
    writeFileSync(join(a, "mic_1.m4a"), "x");
    writeFileSync(join(a, "mic_1.times.jsonl"), "[0,1,0]\n");
    wav(join(a, "mic_2.wav"));
    for (const f of ["mic_1.m4a", "mic_1.times.jsonl", "mic_2.wav"]) utimesSync(join(a, f), (now - 31 * DAY) / 1000, (now - 31 * DAY) / 1000);
    wav(join(b, "mic_3.wav"));
    utimesSync(join(b, "mic_3.wav"), (now - 3600_000) / 1000, (now - 3600_000) / 1000);
    writeFileSync(join(b, "mic_3.times.jsonl"), "[0,1,0]\n");
    wav(join(b, "mic_4.wav")); // being written by a run that began after start: left alone
    utimesSync(join(b, "mic_4.wav"), (now + 1000) / 1000, (now + 1000) / 1000);
    const converted: string[] = [];
    const r = await sweepAudio(data, now, async (args) => {
      converted.push(args.at(-2)!);
      writeFileSync(args.at(-1)!, "aac");
    });
    expect(existsSync(join(a, "mic_1.m4a"))).toBe(false);
    expect(existsSync(join(a, "mic_1.times.jsonl"))).toBe(false);
    expect(existsSync(join(a, "mic_2.wav"))).toBe(false);
    expect(converted).toEqual([join(b, "mic_3.wav")]);
    expect(existsSync(join(b, "mic_3.m4a"))).toBe(true);
    expect(existsSync(join(b, "mic_3.times.jsonl"))).toBe(true);
    expect(r).toEqual({ deleted: 3, compressed: 1 });
  });
});

describe("sound older than 30 days, on a server that is never restarted (round 8 Z1)", () => {
  const day = 24 * 3600 * 1000;
  const sound = (dir: string, name: string, ageDays: number, now: number) => {
    mkdirSync(join(dir, "audio"), { recursive: true });
    const f = join(dir, "audio", name);
    writeFileSync(f, "x");
    utimesSync(f, new Date(now - ageDays * day), new Date(now - ageDays * day));
    return f;
  };

  it("goes from the designs and from the trash; a recording under way is not touched", () => {
    const root = tempDir("livepad-old-");
    const now = Date.now();
    const old = [sound(join(root, "ses_a"), "1.m4a", 31, now), sound(join(root, ".trash", "ses_b-1"), "1.wav", 31, now)];
    const kept = [sound(join(root, "ses_a"), "2.wav", 0, now), sound(join(root, ".trash", "ses_b-1"), "2.m4a", 29, now)];
    expect(deleteOldAudio(root, now)).toBe(2);
    expect(old.map(existsSync)).toEqual([false, false]);
    expect(kept.map((f) => readFileSync(f, "utf8"))).toEqual(["x", "x"]);
  });
});
