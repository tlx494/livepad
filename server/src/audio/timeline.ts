import { readFileSync } from "node:fs";

/**
 * Maps offsets into a mic run's audio stream (what STT reports) back to
 * session time, using the session-time stamp of each chunk's first sample.
 */
export class AudioTimeline {
  private chunks: { offsetMs: number; t: number }[] = [];
  private samples = 0;

  constructor(private rate: number) {}

  /** Adds a chunk; returns its offset into the stream in ms. */
  add(t: number, sampleCount: number): number {
    const offsetMs = (this.samples * 1000) / this.rate;
    this.chunks.push({ offsetMs, t });
    this.samples += sampleCount;
    return offsetMs;
  }

  /** Adds a chunk by its known stream offset (when loading saved stamps). */
  addAt(offsetMs: number, t: number): void {
    this.chunks.push({ offsetMs, t });
  }

  toSession(offsetMs: number): number {
    let c = this.chunks[0];
    if (!c) return offsetMs;
    for (const x of this.chunks) {
      if (x.offsetMs <= offsetMs) c = x;
      else break;
    }
    return Math.round(c.t + offsetMs - c.offsetMs);
  }
}

/** The stamps file next to a mic recording (`mic_x.wav` or `mic_x.m4a` -> `mic_x.times.jsonl`). */
export function timesPath(audioPath: string): string {
  return audioPath.replace(/\.(wav|m4a)$/i, "") + ".times.jsonl";
}

/** Reads a stamps file: one `[offsetMs, t, seq]` line per frame. */
export function loadTimeline(path: string, rate = 16000): AudioTimeline {
  const tl = new AudioTimeline(rate);
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const [offsetMs, t] = JSON.parse(line) as [number, number, number];
    tl.addAt(offsetMs, t);
  }
  return tl;
}
