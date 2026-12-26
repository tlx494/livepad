// Ink in progress from other clients (stroke.progress): points accumulate per
// stroke id, the finished stroke.add replaces it, and one that stops updating
// is dropped after 5 s.
import type { Point, Tool } from "../../../shared/src/protocol.js";

export const PROGRESS_TTL_MS = 5000;

export interface ProgressMsg {
  id: string;
  pageId: string;
  tool: Tool;
  color: string;
  width: number;
  points: Point[];
}

export interface LiveStroke extends ProgressMsg {
  updatedAt: number;
}

export class ProgressStrokes {
  private map = new Map<string, LiveStroke>();
  private done = new Set<string>();

  /** Adds the new points of a stroke.progress; `now` is a local monotonic clock in ms. */
  apply(m: ProgressMsg, now: number): void {
    if (this.done.has(m.id)) return;
    const cur = this.map.get(m.id);
    if (cur) {
      cur.points = cur.points.concat(m.points);
      cur.updatedAt = now;
    } else this.map.set(m.id, { ...m, points: [...m.points], updatedAt: now });
  }

  /** The stroke.add for this id arrived: the real stroke replaces the live one. */
  finish(id: string): void {
    this.map.delete(id);
    this.done.add(id);
    if (this.done.size > 500) this.done = new Set([...this.done].slice(-250));
  }

  /** Live strokes on a page, dropping any idle for 5 s or more. */
  visible(pageId: string, now: number): LiveStroke[] {
    const out: LiveStroke[] = [];
    for (const [id, s] of this.map) {
      if (now - s.updatedAt >= PROGRESS_TTL_MS) this.map.delete(id);
      else if (s.pageId === pageId) out.push(s);
    }
    return out;
  }

  get size(): number {
    return this.map.size;
  }
}

/**
 * Sender side: hands back the points added since the last send, at most once
 * per `intervalMs` (20 a second by default).
 */
export class ProgressSender {
  private sent = 0;
  private lastAt = Number.NEGATIVE_INFINITY;
  constructor(private intervalMs = 50) {}

  reset(): void {
    this.sent = 0;
    this.lastAt = Number.NEGATIVE_INFINITY;
  }

  /** Points to send now, or null when it is too soon or nothing is new. */
  take<P>(points: readonly P[], now: number): P[] | null {
    if (now - this.lastAt < this.intervalMs || points.length <= this.sent) return null;
    const out = points.slice(this.sent);
    this.sent = points.length;
    this.lastAt = now;
    return out;
  }
}
