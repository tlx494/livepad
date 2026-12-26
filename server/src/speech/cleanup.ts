// Speech cleanup, pure part (round 3 C). A language model reads the newest final
// line, with the one or two before it as context, and returns the cleaned text of
// each line it changes: fillers, false starts and self-corrections out ("Ableton
// Live, sorry, Ableton Link" keeps "Ableton Link"), misheard project names fixed.
//
// The model writes text (it is far better at that than at counting word numbers,
// measured in round 3 C), but the server never takes the text on trust: each line
// is diffed word by word against what was said, and the whole answer is dropped
// when any changed run adds content (cleanup.ts `editAddsNothing`).
//
// The raw words with their engine times are never changed: the cleaned text goes
// into Segment.text and fusion aligns it back onto the raw words (segmentWords).

export interface CleanupLine {
  segmentId: string;
  /** the words as the person sees them now (cleaned text of an earlier line, raw words of the new one) */
  words: string[];
}

export interface CleanupRequest {
  /** earlier lines the answer may still change, oldest first (at most two, from the last few seconds) */
  context: CleanupLine[];
  /** the new final line */
  line: CleanupLine;
  /** names and terms of the project, spelled right (names store + glossary) */
  terms: string[];
  /** the names with what each looks like, for context only */
  names?: { name: string; looks?: string }[];
  project?: string;
}

/** One line of the model's answer: label ("L2") and its cleaned text ("" = nothing left). */
export interface LineChange {
  line: string;
  text: string;
}

/** Context lines are L1..Lk, the new line comes last. */
export function lineLabels(req: CleanupRequest): Map<string, CleanupLine> {
  const out = new Map<string, CleanupLine>();
  [...req.context, req.line].forEach((l, i) => out.set(`L${i + 1}`, l));
  return out;
}

/** The user message: labelled lines, the earlier ones apart from the new one. */
export function promptText(req: CleanupRequest): string {
  const labels = [...lineLabels(req)];
  const fmt = ([label, l]: [string, CleanupLine]) => `${label}: ${l.words.join(" ")}`;
  const parts: string[] = [];
  if (req.context.length) {
    parts.push("Earlier lines (said just before; change them only to finish a correction that starts there):");
    parts.push(...labels.slice(0, -1).map(fmt));
    parts.push("");
  }
  parts.push("New line:");
  parts.push(fmt(labels[labels.length - 1]!));
  return parts.join("\n");
}

/** Lower case, letters and digits only: "Link." and "link" are the same word. */
export const wordKey = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length]!;
}

const near = (a: string, b: string, frac: number) => editDistance(a, b) <= Math.max(1, Math.floor(frac * Math.max(a.length, b.length)));

/** Most words a changed run may add over the words it replaces ("lifepad" -> "Live Pad"). */
const MAX_EXTRA_WORDS = 1;
/** Longest run one answer may delete in a row; a false start longer than this is left in. */
export const MAX_DELETE_RUN = 12;

/**
 * True when replacing `span` with `text` adds no content: every new word is one of the span's
 * words (case or punctuation changed), close to one of them or to two of them joined (a misheard
 * word), or part of a project term that sounds like the whole span ("reed mentor" -> "Reedmen").
 */
export function editAddsNothing(span: string[], text: string, terms: string[] = []): boolean {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return span.length <= MAX_DELETE_RUN;
  if (tokens.length > span.length + MAX_EXTRA_WORDS) return false;
  const spanKeys = span.map(wordKey).filter(Boolean);
  const joined = spanKeys.slice(0, -1).map((k, i) => k + spanKeys[i + 1]);
  const spanAll = spanKeys.join("");
  const termKeys = new Set(terms.flatMap((t) => t.split(/\s+/)).map(wordKey).filter(Boolean));
  const textAll = tokens.map(wordKey).join("");
  const soundsLikeSpan = spanAll.length > 0 && near(textAll, spanAll, 0.5);
  return tokens.every((t) => {
    const k = wordKey(t);
    if (!k) return true; // punctuation only
    if (spanKeys.includes(k)) return true;
    if ([...spanKeys, ...joined].some((s) => near(k, s, 0.34))) return true;
    // a project term may stand in for a word or two that sound like it ("Neva" -> "navbar")
    return termKeys.has(k) && (soundsLikeSpan || [...spanKeys, ...joined].some((s) => near(k, s, 0.5)));
  });
}

/** A run of the word diff: old words [i0, i1) became new words [j0, j1). */
export interface DiffRun {
  old: string[];
  new: string[];
}

/**
 * Word diff of `a` against `b` by key, as runs of changed words between matches. On a tie the
 * later copy of a repeated word is the one kept ("Ableton Live, sorry, Ableton Link" keeps the
 * second "Ableton"), the same choice fusion's alignment makes.
 */
export function diffRuns(a: string[], b: string[]): DiffRun[] {
  const ka = a.map(wordKey);
  const kb = b.map(wordKey);
  const n = a.length;
  const m = b.length;
  const d: number[][] = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: m + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  // a substitution costs 1 only between words that sound alike; otherwise it is a delete plus an insert
  const sub = (x: string, y: string) => (x === y ? 0 : near(x, y, 0.5) ? 1 : 2);
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) d[i]![j] = Math.min(d[i - 1]![j - 1]! + sub(ka[i - 1]!, kb[j - 1]!), d[i - 1]![j]! + 1, d[i]![j - 1]! + 1);
  const runs: DiffRun[] = [];
  let cur: DiffRun | undefined;
  let i = n;
  let j = m;
  const take = (o?: string, w?: string) => {
    cur ??= { old: [], new: [] };
    if (o !== undefined) cur.old.unshift(o);
    if (w !== undefined) cur.new.unshift(w);
  };
  const close = () => {
    if (cur) runs.unshift(cur);
    cur = undefined;
  };
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && ka[i - 1] === kb[j - 1] && d[i]![j] === d[i - 1]![j - 1]) {
      close();
      i--;
      j--;
    } else if (i > 0 && j > 0 && ka[i - 1] !== kb[j - 1] && d[i]![j] === d[i - 1]![j - 1]! + sub(ka[i - 1]!, kb[j - 1]!)) {
      take(a[--i], b[--j]);
    } else if (i > 0 && d[i]![j] === d[i - 1]![j]! + 1) {
      take(a[--i]);
    } else {
      take(undefined, b[--j]);
    }
  }
  close();
  return runs;
}

export interface ApplyResult {
  /** new words per segment id, only for lines that changed */
  changed: Map<string, string[]>;
  /** why the answer was dropped, when it was (then `changed` is empty) */
  rejected?: string;
}

/**
 * Check the model's lines and turn them into new words per segment. All or nothing: one line
 * that adds content, names an unknown label or deletes too long a run drops the whole answer,
 * so a correction is never applied to one line and missed in the other.
 */
export function applyChanges(req: CleanupRequest, changes: LineChange[], terms: string[] = req.terms): ApplyResult {
  const labels = lineLabels(req);
  const changed = new Map<string, string[]>();
  const drop = (why: string): ApplyResult => ({ changed: new Map(), rejected: why });
  for (const c of changes) {
    const line = labels.get(c.line);
    if (!line) return drop(`unknown line ${c.line}`);
    const words = tidy((c.text ?? "").split(/\s+/).filter(Boolean));
    for (const run of diffRuns(line.words, words)) {
      if (!editAddsNothing(run.old, run.new.join(" "), terms)) return drop(`adds content: "${run.old.join(" ")}" -> "${run.new.join(" ")}"`);
    }
    if (words.map(wordKey).join(" ") === line.words.map(wordKey).join(" ")) continue; // punctuation or case only
    changed.set(line.segmentId, words);
  }
  return { changed };
}

/** A line does not start or end with a dangling comma once words around it are gone. */
function tidy(words: string[]): string[] {
  const out = [...words];
  if (out.length) out[0] = out[0]!.replace(/^[,;]+/, "");
  if (out.length) out[out.length - 1] = out[out.length - 1]!.replace(/[,;]+$/, "");
  return out.filter(Boolean);
}

// ---- Which lines need the model at all ----

const CUES = new Set(["sorry", "no", "nope", "wait", "actually", "mean", "scratch", "rather", "instead", "correction", "oops"]);
const FILLERS = new Set(["um", "umm", "uh", "uhh", "er", "erm", "ah", "eh", "hmm", "mm", "like", "know", "sort", "kind", "basically", "yeah", "so", "well", "okay", "ok"]);

/**
 * True when a line may hold something to clean: a correction cue or filler word, a repeated word,
 * a false start (a line ending mid-phrase on "the", "a"...), or a word that is close to a project
 * term without being it. Lines with none of these are left as said without a model call (most
 * lines), which saves the call's time and money and cannot change a plain line.
 */
export function needsCleanup(req: CleanupRequest): boolean {
  const words = [...req.context.flatMap((l) => l.words), ...req.line.words];
  const keys = req.line.words.map(wordKey).filter(Boolean);
  if (!keys.length) return false;
  if (keys.some((k) => CUES.has(k) || FILLERS.has(k))) return true;
  // the line before ended on a cue: this line may be what he meant ("the Gardener, no wait" / "the Juggling Woman")
  const before = req.context[req.context.length - 1]?.words.slice(-3).map(wordKey) ?? [];
  if (before.some((k) => CUES.has(k))) return true;
  if (keys.some((k, i) => i > 0 && k === keys[i - 1])) return true;
  // a comma straight after a short function word is a restart: "make the, the lamp"
  if (req.line.words.some((w, i) => /,$/.test(w) && /^(the|a|an|to|of|in|on|and|it|is|with)$/i.test(wordKey(w)) && i < req.line.words.length - 1)) return true;
  const termWords = req.terms.flatMap((t) => t.split(/\s+/)).map(wordKey).filter((k) => k.length >= 4);
  const termJoined = req.terms.map((t) => wordKey(t.replace(/\s+/g, ""))).filter((k) => k.length >= 4);
  const all = words.map(wordKey).filter(Boolean);
  const isTerm = (k: string) => termWords.includes(k) || termJoined.includes(k);
  const close = (k: string, t: string, frac: number) => k !== t && k.length >= 3 && near(k, t, frac);
  // one word that sounds like a term word ("Neva" for "navbar")
  if (all.some((k) => !isTerm(k) && [...termWords, ...termJoined].some((t) => close(k, t, 0.5)))) return true;
  // two words that join into a term ("reed mentor" for "Reedmen"), neither a term word itself
  const pairs = all.slice(0, -1).flatMap((k, i) => (isTerm(k) || isTerm(all[i + 1]!) ? [] : [k + all[i + 1]]));
  return pairs.some((k) => [...termWords, ...termJoined].some((t) => close(k, t, 0.34)));
}
