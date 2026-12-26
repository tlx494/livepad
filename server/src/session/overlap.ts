// Round 4 (U): the same words heard twice. When the computer drops while he talks, the phone transcribes
// on from the last line it knows to be finished; the computer, meanwhile, finishes the line it had begun.
// Whichever of the two arrives second loses the words the other already covers.
import type { Segment } from "../../../shared/src/protocol.js";
import { segmentWords } from "../fusion/fusion.js";

/** Lines the phone made itself have ids that start with this (Android: LocalSession.PHONE_SEGMENT_PREFIX). */
export const PHONE_SEGMENT_PREFIX = "segp_";
/** How far from the place the clock gives a cut may move to meet the other line's own word. */
const SNAP_WORDS = 3;

const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
const byPhone = (s: Segment) => s.id.startsWith(PHONE_SEGMENT_PREFIX);

/** The index nearest `at` (at most SNAP_WORDS away) for which `hit` holds, else `at`. */
function snap(at: number, hit: (i: number) => boolean): number {
  for (let d = 0; d <= SNAP_WORDS; d++) for (const i of [at - d, at + d]) if (hit(i)) return i;
  return at;
}

/**
 * `seg` without the words that a spoken line of the other maker (phone or computer) in `known` covers in
 * time. A line with nothing left comes back emptied (`text: ""`, `edited: true`), which every client hides
 * and generation ignores (protocol v1.1). A line nothing overlaps comes back as it is.
 */
export function withoutHeard(seg: Segment, known: Segment[]): Segment {
  if (seg.src === "typed") return seg;
  let words = segmentWords(seg);
  const full = words.length;
  for (const o of known) {
    if (!o.final || o.src === "typed" || o.id === seg.id || byPhone(o) === byPhone(seg) || !o.text.trim()) continue;
    const inside = (w: { t0: number; t1: number }) => (w.t0 + w.t1) / 2 >= o.t0 && (w.t0 + w.t1) / 2 <= o.t1;
    let a = words.findIndex(inside);
    if (a < 0) continue;
    let b = words.length;
    while (!inside(words[b - 1]!)) b--;
    const theirs = segmentWords(o).map((w) => norm(w.w));
    const mine = words.map((w) => norm(w.w));
    // word times can be rough (the phone may give none): meet the other line's first or last word if it is near
    if (a > 0) a = snap(a, (i) => i >= 0 && i < b && mine[i] === theirs[0]);
    if (b < words.length) b = snap(b, (i) => i > a && i <= words.length && mine[i - 1] === theirs[theirs.length - 1]);
    words = [...words.slice(0, a), ...words.slice(b)];
  }
  if (words.length === full) return seg;
  if (words.length === 0) return { ...seg, text: "", words: [], edited: true };
  return {
    ...seg,
    text: words.map((w) => w.w).join(" "),
    words: seg.words.length ? words : [],
    t0: words[0]!.t0,
    t1: words[words.length - 1]!.t1,
  };
}
