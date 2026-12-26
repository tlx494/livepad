// Badges tie a group of ink on the page to the transcript line said with it
// (Mac view). Pure mapping from session state; the UI only positions them.
import type { Intent, SessionState, Stroke } from "../../../shared/src/protocol.js";

export interface StrokeBadge {
  n: number;
  intentId: string;
  /** top-left of the strokes' bounding box, page units */
  x: number;
  y: number;
}

export interface BadgeMap {
  /** badges to draw on the page, by number */
  strokes: StrokeBadge[];
  /** segment id -> badge numbers said with it; [] = an empty badge (words with no ink) */
  segments: Map<string, number[]>;
}

function firstT(s: Stroke): number {
  return s.points[0]?.t ?? Number.POSITIVE_INFINITY;
}

/**
 * Numbers every intent that has both ink on `pageId` and words, in order of
 * its first stroke. A pen-only or speech-only intent gets no number; a final
 * segment that belongs to no numbered intent gets an empty badge.
 */
export function badgeMap(state: Pick<SessionState, "strokes" | "segments" | "intents">, pageId: string): BadgeMap {
  const byId = new Map(state.strokes.map((s) => [s.id, s]));
  const numbered: { intent: Intent; strokes: Stroke[]; t: number }[] = [];
  for (const intent of state.intents) {
    if (intent.segmentIds.length === 0) continue;
    const strokes = intent.strokeIds.map((id) => byId.get(id)).filter((s): s is Stroke => !!s && s.pageId === pageId);
    if (strokes.length === 0) continue;
    numbered.push({ intent, strokes, t: Math.min(...strokes.map(firstT)) });
  }
  numbered.sort((a, b) => a.t - b.t);
  const out: BadgeMap = { strokes: [], segments: new Map() };
  for (const seg of state.segments) if (seg.final && seg.text) out.segments.set(seg.id, []);
  numbered.forEach(({ intent, strokes }, i) => {
    const n = i + 1;
    let x = Number.POSITIVE_INFINITY;
    let y = Number.POSITIVE_INFINITY;
    for (const s of strokes) for (const p of s.points) {
      x = Math.min(x, p.x);
      y = Math.min(y, p.y);
    }
    out.strokes.push({ n, intentId: intent.id, x, y });
    for (const sid of intent.segmentIds) {
      const list = out.segments.get(sid);
      if (list && !list.includes(n)) list.push(n);
    }
  });
  return out;
}

/** The session's first event: earliest stroke point or final segment start. */
export function sessionStart(state: Pick<SessionState, "strokes" | "segments">): number | undefined {
  let t = Number.POSITIVE_INFINITY;
  for (const s of state.strokes) t = Math.min(t, firstT(s));
  for (const g of state.segments) if (g.final) t = Math.min(t, g.t0);
  return Number.isFinite(t) ? t : undefined;
}

/** `m:ss` from the session's first event (voice.md: timecode). */
export function timecode(t: number, start: number): string {
  const secs = Math.max(0, Math.floor((t - start) / 1000));
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
}
