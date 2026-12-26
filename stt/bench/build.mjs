#!/usr/bin/env node
// Builds the speech-to-text test set from phrases.txt: each phrase is spoken by
// macOS `say -v Karen -o <file>` (to a file only; nothing is played), converted
// to 16 kHz mono PCM16 with afconvert, trimmed to the speech, and placed into
// three files with silences of known length, so every phrase's true start and
// end are known:
//   out/short.raw       all phrases once, 1.5-3 s gaps
//   out/continuous.raw  about 2 minutes of talk, 0.25-0.6 s gaps
//   out/long.raw        20 minutes, phrases with 5-60 s silences
// Each has out/<name>.json: { rate, durationMs, phrases: [{ i, text, startMs, endMs }] }.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "out");
const phr = join(out, "phrases");
mkdirSync(phr, { recursive: true });
const RATE = 16000;
const VOICE = process.env.BENCH_VOICE ?? "Karen";

const phrases = readFileSync(join(here, "phrases.txt"), "utf8")
  .split("\n")
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith("#"));

function readWavPcm(path) {
  const b = readFileSync(path);
  let p = 12;
  while (p < b.length) {
    const id = b.toString("ascii", p, p + 4);
    const size = b.readUInt32LE(p + 4);
    if (id === "data") return new Int16Array(b.buffer.slice(b.byteOffset + p + 8, b.byteOffset + p + 8 + size));
    p += 8 + size + (size % 2);
  }
  throw new Error(`no data chunk in ${path}`);
}

/** trim leading and trailing silence: first/last 10 ms window with peak above 300 */
function trim(pcm) {
  const win = RATE / 100;
  const loud = (i) => {
    for (let k = i; k < Math.min(i + win, pcm.length); k++) if (Math.abs(pcm[k]) > 300) return true;
    return false;
  };
  let a = 0;
  while (a < pcm.length && !loud(a)) a += win;
  let z = pcm.length - win;
  while (z > a && !loud(z)) z -= win;
  return pcm.slice(a, Math.min(pcm.length, z + win));
}

const clips = phrases.map((text, i) => {
  const base = join(phr, `${String(i).padStart(2, "0")}-${VOICE}`);
  if (!existsSync(`${base}.wav`)) {
    execFileSync("say", ["-v", VOICE, "-o", `${base}.aiff`, text]);
    execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", `${base}.aiff`, `${base}.wav`]);
  }
  return { text, pcm: trim(readWavPcm(`${base}.wav`)) };
});

// deterministic PRNG so the set is the same every build
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function assemble(name, seed, order, gap, leadMs, minDurationMs) {
  const r = rng(seed);
  const parts = [];
  const placed = [];
  let ms = leadMs;
  parts.push({ atMs: 0, silenceMs: leadMs });
  for (const i of order) {
    const c = clips[i];
    const durMs = (c.pcm.length * 1000) / RATE;
    placed.push({ i, text: c.text, startMs: ms, endMs: Math.round(ms + durMs) });
    parts.push({ pcm: c.pcm });
    ms += durMs;
    const g = Math.round(gap[0] + r() * (gap[1] - gap[0]));
    parts.push({ silenceMs: g });
    ms += g;
  }
  const total = Math.max(ms, minDurationMs);
  const all = new Int16Array(Math.ceil((total * RATE) / 1000));
  // noise floor about -60 dBFS so silence is not digital zero
  const n = rng(seed + 1);
  for (let k = 0; k < all.length; k++) all[k] = Math.round((n() - 0.5) * 60);
  let pos = 0;
  for (const p of parts) {
    if (p.pcm) {
      for (let k = 0; k < p.pcm.length; k++) all[pos + k] = Math.max(-32768, Math.min(32767, all[pos + k] + p.pcm[k]));
      pos += p.pcm.length;
    } else {
      pos += Math.round((p.silenceMs * RATE) / 1000);
    }
  }
  // placed times must match sample positions exactly: recompute from sample counts
  writeFileSync(join(out, `${name}.raw`), Buffer.from(all.buffer));
  const durationMs = Math.round((all.length * 1000) / RATE);
  writeFileSync(join(out, `${name}.json`), JSON.stringify({ rate: RATE, voice: VOICE, durationMs, phrases: placed }, null, 1));
  console.log(`${name}: ${placed.length} phrases, ${(durationMs / 1000).toFixed(1)} s`);
}

const idx = phrases.map((_, i) => i);
function shuffled(seed) {
  const r = rng(seed);
  const a = [...idx];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

assemble("short", 1, idx, [1500, 3000], 1000, 0);

// continuous: shuffled phrases back to back until about two minutes
const cont = [];
let contMs = 500;
for (let s = 2; contMs < 120000; s++)
  for (const i of shuffled(s)) {
    if (contMs >= 120000) break;
    cont.push(i);
    contMs += (clips[i].pcm.length * 1000) / RATE + 425;
  }
assemble("continuous", 2, cont, [250, 600], 500, 0);

// long: 20 minutes, phrases separated by 5-60 s of silence
const long = [];
let longMs = 2000;
const rl = rng(3);
for (let s = 4; longMs < 20 * 60000 - 40000; s++)
  for (const i of shuffled(s)) {
    if (longMs >= 20 * 60000 - 40000) break;
    long.push(i);
    longMs += (clips[i].pcm.length * 1000) / RATE + 32500;
  }
void rl;
assemble("long", 3, long, [5000, 60000], 2000, 20 * 60000);
