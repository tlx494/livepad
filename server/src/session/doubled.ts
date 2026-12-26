// Round 6: the phone and the computer can listen at once. When both hear the same voice, the words are kept
// once. Two people saying different things into the two mics both keep all their words.
import type { Segment } from "../../../shared/src/protocol.js";
import { segmentWords } from "../fusion/fusion.js";

/** how far apart the two devices' clocks and speech-to-text may put the same word */
export const NEAR_MS = 2500;
/** this much of the shorter line must be in the other one, in the same order */
const SHARE = 0.6;
/** fewer words than this in common can be chance ("yes"): the line is kept once, but no mic is turned off for it */
const SURE_WORDS = 4;

const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Indexes into `a` of the longest run of words that `b` has too, in order (the two may hear some words differently). */
function common(a: string[], b: string[]): number[] {
  const len = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) len[i]![j] = a[i] === b[j] ? len[i + 1]![j + 1]! + 1 : Math.max(len[i + 1]![j]!, len[i]![j + 1]!);
  const out: number[] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) {
      out.push(i++);
      j++;
    } else if (len[i + 1]![j]! >= len[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

export interface Doubled {
  segment: Segment;
  /** the same voice was in both mics, beyond chance */
  sure: boolean;
}

/** `seg` without the words another mic already gave. `others`: finished lines from other mics, as they were heard. */
export function withoutDoubled(seg: Segment, others: Segment[]): Doubled {
  let words = segmentWords(seg);
  const full = words.length;
  let sure = false;
  for (const o of others) {
    const near = (w: { t0: number; t1: number }, s: { t0: number; t1: number }) => w.t1 >= s.t0 - NEAR_MS && w.t0 <= s.t1 + NEAR_MS;
    const at = words.map((w, i) => ({ w, i })).filter((x) => near(x.w, o) && norm(x.w.w));
    const theirs = segmentWords(o).filter((w) => near(w, seg) && norm(w.w));
    if (!at.length || !theirs.length) continue;
    const hit = common(at.map((x) => norm(x.w.w)), theirs.map((w) => norm(w.w)));
    if (!hit.length || hit.length < SHARE * Math.min(at.length, theirs.length)) continue;
    sure ||= hit.length >= SURE_WORDS;
    const from = at[hit[0]!]!.i;
    const to = at[hit[hit.length - 1]!]!.i;
    // a word or two left at either end is the same line heard a little differently
    const a = from <= 2 && hit.length >= SURE_WORDS ? 0 : from;
    const b = words.length - 1 - to <= 2 && hit.length >= SURE_WORDS ? words.length : to + 1;
    words = [...words.slice(0, a), ...words.slice(b)];
    if (!words.length) break;
  }
  if (words.length === full) return { segment: seg, sure };
  if (!words.length) return { segment: { ...seg, text: "", words: [], edited: true }, sure };
  return { segment: { ...seg, text: words.map((w) => w.w).join(" "), words, t0: words[0]!.t0, t1: words[words.length - 1]!.t1 }, sure };
}
