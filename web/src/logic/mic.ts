// What the mic button says: why it did not start, how loud it hears, and when it hears nothing.
// The silence rule is Android's core/MicMonitor.kt: 5 s under the level of an empty room.

export type MicTrouble = "denied" | "none" | "busy";

/** The reason behind a failed getUserMedia, from the error's name. */
export function micTrouble(e: unknown): MicTrouble {
  const name = (e as { name?: string } | null)?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError") return "denied";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "none";
  return "busy";
}

/** RMS level 0..1. */
export function micLevel(chunk: Float32Array): number {
  if (chunk.length === 0) return 0;
  let sum = 0;
  for (const v of chunk) sum += v * v;
  return Math.min(1, Math.sqrt(sum / chunk.length));
}

/**
 * What the line beside the mic says (decision 15: the mic never pretends). "words": words came in the last
 * few seconds. "hearing": sound, words on their way. "noWords": sound for 6 s with no word. "silent": nothing
 * at all for 5 s. "listening": on, and quiet like a person who is thinking.
 */
export type Hearing = "listening" | "hearing" | "words" | "noWords" | "silent";

export class HearingWatch {
  private start: number | null = null;
  /** the last level above an empty room's */
  private notZeroAt = 0;
  private soundAt = Number.NEGATIVE_INFINITY;
  /** when the sound that has had no words yet began */
  private soundSince: number | null = null;
  private wordsAt = Number.NEGATIVE_INFINITY;

  constructor(private t = { sound: 0.012, nearZero: 0.002, silentMs: 5000, noWordsMs: 6000, wordsMs: 4000, gapMs: 1500 }) {}

  onLevel(level: number, now: number): void {
    if (this.start === null) this.start = this.notZeroAt = now;
    if (level >= this.t.nearZero) this.notZeroAt = now;
    if (level < this.t.sound) return;
    // a pause ends a stretch of sound: coughs a minute apart are not six seconds of talking
    if (this.soundSince === null || now - this.soundAt > this.t.gapMs) this.soundSince = now;
    this.soundAt = now;
  }

  onWords(now: number): void {
    this.wordsAt = now;
    this.soundSince = null;
  }

  state(now: number): Hearing {
    if (now - this.wordsAt < this.t.wordsMs) return "words";
    const loud = now - this.soundAt <= this.t.gapMs;
    if (loud && this.soundSince !== null && now - this.soundSince >= this.t.noWordsMs) return "noWords";
    if (loud) return "hearing";
    return this.start !== null && now - this.notZeroAt >= this.t.silentMs ? "silent" : "listening";
  }
}
