// Speech + pen fusion (docs/architecture.md, Fusion). Pure functions over a
// page's strokes, Examine selections and final transcript segments.
import type { Intent, Segment, Selection, Stroke, Word } from "../../../shared/src/protocol.js";
import type { FusionConfig } from "../config.js";
import { alignEdit } from "./align.js";

function sameWords(words: Word[], tokens: string[]): boolean {
  return words.length === tokens.length && words.every((w, i) => w.w === tokens[i]);
}

export type BBox = [number, number, number, number];

export interface StrokeGroup {
  /** 1-based number, in drawing order; drawn on the boxed snapshot */
  n: number;
  strokeIds: string[];
  bbox: BBox;
  t0: number;
  t1: number;
}

export interface Utterance {
  id: string;
  segmentId: string;
  text: string;
  words: Word[];
  t0: number;
  t1: number;
}

export interface FuseInput {
  strokes: Stroke[];
  selections: Selection[];
  segments: Segment[];
  /** session time "now", for settling; defaults to the newest event time */
  now?: number;
}

export interface FuseResult {
  groups: StrokeGroup[];
  utterances: Utterance[];
  intents: Intent[];
  /** intent ids with nothing new bound for settleMs after their pen and speech ended */
  settled: Set<string>;
}

export function strokeBox(s: Stroke): BBox {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of s.points) {
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
  }
  return [x0, y0, x1, y1];
}

export function polygonBox(poly: { x: number; y: number }[]): BBox {
  return strokeBox({ points: poly.map((p) => ({ ...p, p: 0, t: 0 })) } as Stroke);
}

export function union(a: BBox | undefined, b: BBox): BBox {
  if (!a) return [...b] as BBox;
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

function boxGap(a: BBox, b: BBox): number {
  const dx = Math.max(0, a[0] - b[2], b[0] - a[2]);
  const dy = Math.max(0, a[1] - b[3], b[1] - a[3]);
  return Math.hypot(dx, dy);
}

function diag(b: BBox): number {
  return Math.hypot(b[2] - b[0], b[3] - b[1]);
}

function span(s: Stroke): [number, number] {
  return [s.points[0]!.t, s.points[s.points.length - 1]!.t];
}

/** Strokes in drawing order; a stroke joins the previous group if close in time and space. */
export function groupStrokes(strokes: Stroke[], cfg: FusionConfig): StrokeGroup[] {
  const sorted = strokes.filter((s) => s.points.length > 0).sort((a, b) => span(a)[0] - span(b)[0]);
  const groups: StrokeGroup[] = [];
  for (const s of sorted) {
    const [t0, t1] = span(s);
    const box = strokeBox(s);
    const last = groups[groups.length - 1];
    const near = last && Math.max(cfg.groupNearMinUnits, cfg.groupNearDiagFrac * diag(last.bbox));
    if (last && near !== undefined && t0 - last.t1 < cfg.groupGapMs && boxGap(last.bbox, box) <= near) {
      last.strokeIds.push(s.id);
      last.bbox = union(last.bbox, box);
      last.t1 = Math.max(last.t1, t1);
    } else {
      groups.push({ n: groups.length + 1, strokeIds: [s.id], bbox: box, t0, t1 });
    }
  }
  return groups;
}

/**
 * Word timings for a segment. Unedited speech uses the engine's words; when speech cleanup has
 * changed the text (fillers and self-corrections out, names fixed) the text is aligned back onto
 * the raw words, so removed words drop out and kept words keep their raw times (round 3 C).
 * Edited text keeps times when the word count matches, else spreads evenly.
 */
export function segmentWords(seg: Segment): Word[] {
  const tokens = seg.text.split(/\s+/).filter(Boolean);
  if (!seg.edited && seg.words.length > 0) {
    if (sameWords(seg.words, tokens)) return seg.words;
    return alignEdit(seg.words, seg.text, seg.t0);
  }
  if (seg.words.length === tokens.length && seg.words.length > 0) {
    return seg.words.map((w, i) => ({ ...w, w: tokens[i]! }));
  }
  const dur = Math.max(1, seg.t1 - seg.t0);
  return tokens.map((w, i) => ({
    w,
    t0: Math.round(seg.t0 + (dur * i) / tokens.length),
    t1: Math.round(seg.t0 + (dur * (i + 1)) / tokens.length),
  }));
}

export function splitUtterances(segments: Segment[], cfg: FusionConfig): Utterance[] {
  const out: Utterance[] = [];
  for (const seg of segments) {
    if (!seg.final) continue;
    // an emptied segment (transcript.edit with empty text) is out of use (protocol v1.1)
    if (seg.edited && seg.text.trim() === "") continue;
    const words = segmentWords(seg);
    if (words.length === 0) continue;
    const pieces: Word[][] = [[words[0]!]];
    for (let i = 1; i < words.length; i++) {
      if (words[i]!.t0 - words[i - 1]!.t1 >= cfg.utterancePauseMs) pieces.push([]);
      pieces[pieces.length - 1]!.push(words[i]!);
    }
    pieces.forEach((ws, k) => {
      out.push({
        id: pieces.length === 1 ? seg.id : `${seg.id}#${k}`,
        segmentId: seg.id,
        text: ws.map((w) => w.w).join(" "),
        words: ws,
        t0: ws[0]!.t0,
        t1: ws[ws.length - 1]!.t1,
      });
    });
  }
  return out.sort((a, b) => a.t0 - b.t0);
}

const clean = (w: string) => w.toLowerCase().replace(/[^a-z']/g, "");

function overlap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

/**
 * Binds utterances to stroke groups and Examine selections by timing first
 * (docs/research-voice-timing.md, Fusion algorithm); deictic words only add
 * to the score or split an utterance that points at several groups.
 */
export function fuse(input: FuseInput, cfg: FusionConfig): FuseResult {
  const groups = groupStrokes(input.strokes, cfg);
  const utterances = splitUtterances(input.segments, cfg);
  const selections = [...input.selections].sort((a, b) => a.t0 - b.t0);
  const deictic = new Set(cfg.deicticWords);
  const newest = groups[groups.length - 1];
  const claimed = new Set<StrokeGroup>();
  const timed: { t: number; end: number; intent: Intent }[] = [];

  for (const u of utterances) {
    const pointers = u.words.filter((w) => deictic.has(clean(w.w))).map((w) => (w.t0 + w.t1) / 2);

    // Examine first: lasso active during the utterance or closed within examineBindMs before it.
    let sel = [...selections].reverse().find((s) => u.t0 <= s.t1 + cfg.examineBindMs && u.t1 >= s.t0);

    let bound: StrokeGroup[] = [];
    if (!sel) {
      const candidates = groups.filter(
        (g) => u.t0 <= g.t1 + cfg.speechAfterPenMs && u.t1 >= g.t0 - cfg.speechBeforePenMs,
      );
      const dur = Math.max(1, u.t1 - u.t0);
      const score = (g: StrokeGroup) => {
        let sc = overlap(u.t0, u.t1, g.t0, g.t1) / dur;
        const lag = u.t0 - g.t1;
        if (lag >= 0 && lag <= 3000) sc += 0.5;
        sc += pointers.filter((t) => t >= g.t0 - 500 && t <= g.t1 + 3000).length;
        if (g === newest) sc += 0.25;
        return sc;
      };
      if (pointers.length >= 2 && candidates.length >= 2) {
        // "make this longer and this one red": each pointer takes the group drawn closest before it.
        const set = new Set<StrokeGroup>();
        for (const t of pointers) {
          const before = candidates.filter((g) => g.t0 <= t);
          const g = before.length ? before.reduce((a, b) => (b.t1 > a.t1 ? b : a)) : candidates[0]!;
          set.add(g);
        }
        bound = candidates.filter((g) => set.has(g));
      } else if (candidates.length > 0) {
        const scores = candidates.map(score);
        const best = Math.max(...scores);
        bound = candidates.filter((_, i) => Math.abs(scores[i]! - best) < 1e-9);
      }
    }

    if (!sel && bound.length === 0) {
      // Leftover speech: the last lasso if it closed recently and no strokes came after it.
      const prev = [...selections].reverse().find((s) => s.t1 <= u.t0);
      if (prev && u.t0 - prev.t1 <= cfg.examineLeftoverMs && !groups.some((g) => g.t0 > prev.t1 && g.t0 < u.t0)) sel = prev;
    }

    let bbox: BBox | undefined;
    let end = u.t1;
    for (const g of bound) {
      bbox = union(bbox, g.bbox);
      claimed.add(g);
      end = Math.max(end, g.t1);
    }
    if (sel) {
      bbox = union(bbox, polygonBox(sel.polygon));
      end = Math.max(end, sel.t1);
    }

    const hasPen = bound.length > 0 || sel !== undefined;
    const where = [...bound.map((g) => `group ${g.n}`), ...(sel ? ["the Examine selection"] : [])].join(" and ");
    const intent: Intent = {
      id: `in_${u.id}`,
      kind: hasPen ? "speech+pen" : "speech-only",
      strokeIds: bound.flatMap((g) => g.strokeIds),
      segmentIds: [u.segmentId],
      summary: hasPen ? `"${u.text}" about ${where}` : `"${u.text}" (no pen)`,
    };
    if (sel) intent.selectionId = sel.id;
    if (bbox) intent.bbox = bbox;
    timed.push({ t: Math.min(u.t0, ...bound.map((g) => g.t0)), end, intent });
  }

  for (const g of groups) {
    if (claimed.has(g)) continue;
    timed.push({
      t: g.t0,
      end: g.t1,
      intent: {
        id: `in_${g.strokeIds[0]}`,
        kind: "pen-only",
        strokeIds: g.strokeIds,
        segmentIds: [],
        bbox: g.bbox,
        summary: `group ${g.n} drawn, nothing said`,
      },
    });
  }

  const latest = Math.max(
    -Infinity,
    ...groups.map((g) => g.t1),
    ...utterances.map((u) => u.t1),
    ...selections.map((s) => s.t1),
  );
  const now = input.now ?? latest;
  // An intent settles when nothing has bound to it for settleMs after its pen and speech ended.
  const settled = new Set(timed.filter((x) => now - x.end >= cfg.settleMs).map((x) => x.intent.id));

  timed.sort((a, b) => a.t - b.t);
  const intents = timed.slice(-cfg.maxIntents).map((x) => x.intent);
  return { groups, utterances, intents, settled };
}

/** Intents as text for the director, with times relative to the first event. */
export function intentsAsText(r: FuseResult): string {
  if (r.intents.length === 0) return "No strokes or speech yet.";
  const t0 = Math.min(...r.groups.map((g) => g.t0), ...r.utterances.map((u) => u.t0));
  const sec = (t: number) => `${((t - t0) / 1000).toFixed(1)}s`;
  const lines = r.intents.map((i, k) => {
    const g = r.groups.filter((x) => x.strokeIds.some((id) => i.strokeIds.includes(id)));
    const u = r.utterances.filter((x) => i.segmentIds.includes(x.segmentId));
    const when = [...g.map((x) => `pen ${sec(x.t0)}-${sec(x.t1)}`), ...u.map((x) => `speech ${sec(x.t0)}-${sec(x.t1)}`)].join(", ");
    const box = i.bbox ? ` box [${i.bbox.map((v) => Math.round(v)).join(", ")}]` : "";
    const state = r.settled.has(i.id) ? "settled" : "open";
    return `I${k + 1} ${state} ${i.kind}: ${i.summary ?? ""} (${when})${box}`;
  });
  return lines.join("\n");
}
