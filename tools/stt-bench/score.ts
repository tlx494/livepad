// Scoring for the speech benchmark. Pure: events in, numbers out.
import { median, normalize, pct, wordErrors, type BWord } from "../../stt/bench/metrics.js";

/** atMs = audio time fed when the event arrived (the feed runs at real-time pace) */
export type RunEvent = { kind: "partial"; id: string; atMs: number; text: string } | { kind: "final"; id: string; atMs: number; text: string; words: BWord[] };

const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split(" ");

function numberWords(n: number): string {
  if (n < 20) return ONES[n]!;
  if (n < 100) return TENS[Math.floor(n / 10)]! + (n % 10 ? ` ${ONES[n % 10]}` : "");
  return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` and ${numberWords(n % 100)}` : ""}`;
}

const ORDINALS: Record<string, string> = { "1st": "first", "2nd": "second", "3rd": "third" };

/** Lower-case words; "22" and "twenty-two", "2nd" and "second", "OK" and "okay" count as the same. */
export function comparable(text: string): string[] {
  return normalize(text.replace(/\b\d{1,3}\b/g, (d) => ` ${numberWords(Number(d))} `)).map((w) => (w === "ok" ? "okay" : (ORDINALS[w] ?? w)));
}

function count(hay: string[], needle: string[]): number {
  let n = 0;
  for (let i = 0; needle.length && i + needle.length <= hay.length; i++) if (needle.every((w, k) => hay[i + k] === w)) n++;
  return n;
}

export interface NameScore {
  said: number;
  heard: number;
  missed: string[];
}

export function nameHits(reference: string, hypothesis: string, names: string[]): NameScore {
  const ref = comparable(reference);
  const hyp = comparable(hypothesis);
  const out: NameScore = { said: 0, heard: 0, missed: [] };
  for (const name of names) {
    const n = comparable(name);
    const said = count(ref, n);
    const heard = Math.min(said, count(hyp, n));
    out.said += said;
    out.heard += heard;
    for (let i = heard; i < said; i++) out.missed.push(name);
  }
  return out;
}

export interface RunScore {
  errors: number;
  refWords: number;
  names: NameScore;
  /** per segment: its first partial after its first word began */
  firstLagMs: number[];
  /** per segment: its final after its last word ended */
  finalLagMs: number[];
  hypothesis: string;
}

export function scoreRun(reference: string, events: RunEvent[], names: string[]): RunScore {
  const firstLagMs: number[] = [];
  const finalLagMs: number[] = [];
  const said: string[] = [];
  for (const e of events) {
    if (e.kind !== "final") continue;
    said.push(e.text);
    if (!e.words.length) continue;
    finalLagMs.push(Math.round(e.atMs - e.words[e.words.length - 1]!.t1));
    const p = events.find((x) => x.kind === "partial" && x.id === e.id);
    if (p) firstLagMs.push(Math.round(p.atMs - e.words[0]!.t0));
  }
  const hypothesis = said.join(" ");
  const ref = comparable(reference);
  return { errors: wordErrors(ref, comparable(hypothesis)), refWords: ref.length, names: nameHits(reference, hypothesis, names), firstLagMs, finalLagMs, hypothesis };
}

export interface Summary {
  wer: number;
  nameRate: number;
  said: number;
  heard: number;
  firstLagMedianMs: number;
  finalLagMedianMs: number;
  finalLagP90Ms: number;
}

export function summarise(runs: RunScore[]): Summary {
  const sum = (f: (r: RunScore) => number) => runs.reduce((a, r) => a + f(r), 0);
  const said = sum((r) => r.names.said);
  const heard = sum((r) => r.names.heard);
  const finals = runs.flatMap((r) => r.finalLagMs);
  return {
    wer: sum((r) => r.errors) / Math.max(1, sum((r) => r.refWords)),
    nameRate: said ? heard / said : NaN,
    said,
    heard,
    firstLagMedianMs: median(runs.flatMap((r) => r.firstLagMs)),
    finalLagMedianMs: median(finals),
    finalLagP90Ms: pct(finals, 0.9),
  };
}

/** Price of `runs` passes over the audio. */
export function deepgramCostAud(seconds: number, runs: number, audPerHour: number): number {
  return (seconds / 3600) * runs * audPerHour;
}
