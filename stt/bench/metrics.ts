// Scoring for the speech-to-text benchmark. Pure functions; the runner
// (run.ts) records events, this turns them into the numbers in the report.

export interface Phrase {
  i: number;
  text: string;
  startMs: number;
  endMs: number;
}

export interface Manifest {
  rate: number;
  durationMs: number;
  phrases: Phrase[];
}

export interface BWord {
  w: string;
  t0: number;
  t1: number;
}

/** atMs = audio time fed so far when the event arrived (the runner feeds at real-time pace) */
export type BenchEvent =
  | { kind: "partial"; atMs: number; text: string }
  | { kind: "final"; atMs: number; text: string; words: BWord[] };

export function normalize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** Levenshtein distance over words (substitutions + deletions + insertions). */
export function wordErrors(ref: string[], hyp: string[]): number {
  let prev = Array.from({ length: hyp.length + 1 }, (_, j) => j);
  for (let i = 1; i <= ref.length; i++) {
    const cur = [i];
    for (let j = 1; j <= hyp.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (ref[i - 1] === hyp[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[hyp.length]!;
}

/** Each word goes to the phrase whose time span is nearest its midpoint. */
export function assignWords(phrases: Phrase[], words: BWord[]): BWord[][] {
  const out: BWord[][] = phrases.map(() => []);
  for (const w of words) {
    const mid = (w.t0 + w.t1) / 2;
    let best = -1;
    let bestD = Infinity;
    phrases.forEach((p, k) => {
      const d = mid < p.startMs ? p.startMs - mid : mid > p.endMs ? mid - p.endMs : 0;
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    });
    if (best >= 0) out[best]!.push(w);
  }
  return out;
}

function containsSeq(hay: string[], needle: string[]): boolean {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let k = 0; k < needle.length; k++) if (hay[i + k] !== needle[k]) continue outer;
    return true;
  }
  return false;
}

export interface Score {
  wer: number;
  refWords: number;
  /** phrase end to the first partial (after the phrase began) holding the phrase's last word */
  partialLagMs: number[];
  missedPartials: number;
  /** phrase end to the final carrying the phrase's last word */
  finalLagMs: number[];
  /** |first word t0 - true phrase start| */
  startErrMs: number[];
  /** signed (first word t0 - true start), to see drift */
  startSignedMs: number[];
  glossary: { hits: number; total: number; misses: string[] };
  hypothesis: string;
}

export function score(m: Manifest, events: BenchEvent[], glossary: string[]): Score {
  const finals = events.filter((e): e is Extract<BenchEvent, { kind: "final" }> => e.kind === "final");
  const partials = events.filter((e): e is Extract<BenchEvent, { kind: "partial" }> => e.kind === "partial");
  const allWords = finals.flatMap((f) => f.words);
  const ref = m.phrases.flatMap((p) => normalize(p.text));
  const hyp = finals.flatMap((f) => normalize(f.text));
  const wer = ref.length ? wordErrors(ref, hyp) / ref.length : 0;

  const byPhrase = assignWords(m.phrases, allWords);
  const partialLagMs: number[] = [];
  const finalLagMs: number[] = [];
  const startErrMs: number[] = [];
  const startSignedMs: number[] = [];
  let missedPartials = 0;
  const gl = { hits: 0, total: 0, misses: [] as string[] };

  m.phrases.forEach((p, k) => {
    const words = byPhrase[k]!;
    const refN = normalize(p.text);
    const last = refN[refN.length - 1]!;
    const next = m.phrases[k + 1]?.startMs ?? Infinity;
    const hit = partials.find((e) => e.atMs >= p.startMs && e.atMs < next + 3000 && normalize(e.text).includes(last));
    if (hit) partialLagMs.push(Math.round(hit.atMs - p.endMs));
    else missedPartials++;

    if (words.length) {
      const lastWord = words.reduce((a, b) => (b.t1 > a.t1 ? b : a));
      const f = finals.find((e) => e.words.includes(lastWord));
      if (f) finalLagMs.push(Math.round(f.atMs - p.endMs));
      const first = words.reduce((a, b) => (b.t0 < a.t0 ? b : a));
      startErrMs.push(Math.round(Math.abs(first.t0 - p.startMs)));
      startSignedMs.push(Math.round(first.t0 - p.startMs));
    }

    const hypN = normalize(words.map((w) => w.w).join(" "));
    for (const g of glossary) {
      const gN = normalize(g);
      if (!containsSeq(refN, gN)) continue;
      gl.total++;
      if (containsSeq(hypN, gN)) gl.hits++;
      else gl.misses.push(`${g} -> ${hypN.join(" ")}`);
    }
  });

  return { wer, refWords: ref.length, partialLagMs, missedPartials, finalLagMs, startErrMs, startSignedMs, glossary: gl, hypothesis: hyp.join(" ") };
}

export function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function pct(xs: number[], q: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
}
