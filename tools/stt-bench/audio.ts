// Recordings for the speech benchmark: pairs each with its reference text and turns any
// format into 16 kHz mono PCM. WAV is read here; the rest goes through afconvert (macOS) or ffmpeg.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";

const RATE = 16000;
const AUDIO = new Set([".wav", ".m4a", ".aiff", ".aif", ".mp3", ".flac", ".caf", ".ogg", ".webm"]);

export interface Recording {
  name: string;
  path: string;
  text: string;
}

/** `<name>.wav` (or m4a, aiff...) with `<name>.txt` beside it. */
export function findRecordings(dir: string): { pairs: Recording[]; noText: string[] } {
  const files = readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => f.name)
    .sort();
  const pairs: Recording[] = [];
  const noText: string[] = [];
  for (const f of files) {
    const ext = extname(f).toLowerCase();
    if (!AUDIO.has(ext)) continue;
    const txt = f.slice(0, -ext.length) + ".txt";
    if (files.includes(txt)) pairs.push({ name: f, path: join(dir, f), text: readFileSync(join(dir, txt), "utf8").trim() });
    else noText.push(f);
  }
  return { pairs, noText };
}

export interface Wav {
  rate: number;
  channels: number;
  pcm: Int16Array;
}

export function parseWav(b: Buffer): Wav | null {
  if (b.length < 44 || b.toString("latin1", 0, 4) !== "RIFF" || b.toString("latin1", 8, 12) !== "WAVE") return null;
  let rate = 0;
  let channels = 0;
  for (let p = 12; p + 8 <= b.length; ) {
    const id = b.toString("latin1", p, p + 4);
    const size = b.readUInt32LE(p + 4);
    const at = p + 8;
    if (id === "fmt ") {
      const format = b.readUInt16LE(at);
      if ((format !== 1 && format !== 0xfffe) || b.readUInt16LE(at + 14) !== 16) return null;
      channels = b.readUInt16LE(at + 2);
      rate = b.readUInt32LE(at + 4);
    }
    if (id === "data") {
      if (!rate || !channels) return null;
      const n = Math.floor(Math.min(size, b.length - at) / 2);
      const pcm = new Int16Array(n);
      for (let i = 0; i < n; i++) pcm[i] = b.readInt16LE(at + i * 2);
      return { rate, channels, pcm };
    }
    p = at + size + (size % 2);
  }
  return null;
}

export function toMono16k(w: Wav): Int16Array {
  const frames = Math.floor(w.pcm.length / w.channels);
  const step = w.rate / RATE;
  const out = new Int16Array(Math.floor(frames / step));
  for (let i = 0; i < out.length; i++) {
    // the mean of the source samples one output sample covers
    const a = Math.floor(i * step);
    const z = Math.max(a + 1, Math.floor((i + 1) * step));
    let sum = 0;
    for (let f = a; f < z; f++) for (let c = 0; c < w.channels; c++) sum += w.pcm[f * w.channels + c]!;
    out[i] = Math.round(sum / ((z - a) * w.channels));
  }
  return out;
}

export function loadPcm(path: string): Int16Array {
  if (extname(path).toLowerCase() === ".wav") {
    const w = parseWav(readFileSync(path));
    if (w) return toMono16k(w);
  }
  const dir = mkdtempSync(join(tmpdir(), "livepad-sttbench-"));
  const out = join(dir, "a.wav");
  try {
    if (process.platform === "darwin") execFileSync("/usr/bin/afconvert", ["-f", "WAVE", "-d", `LEI16@${RATE}`, "-c", "1", path, out], { stdio: "pipe" });
    else execFileSync("ffmpeg", ["-v", "error", "-i", path, "-ar", String(RATE), "-ac", "1", "-c:a", "pcm_s16le", out], { stdio: "pipe" });
    const w = parseWav(readFileSync(out));
    if (!w) throw new Error("no PCM came out");
    return toMono16k(w);
  } catch (e) {
    throw new Error(`cannot read ${path}${process.platform === "darwin" ? "" : " (ffmpeg must be installed for anything but 16-bit WAV)"}: ${(e as Error).message.split("\n")[0]}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
