// Ink in progress, kept on the server for frames (round 3, local API).
// The hub relays `stroke.progress` to the other clients and used to forget it; the frame renderer
// needs it too. Each message carries only the points added since the last one, so points
// accumulate per session and stroke id. A stroke is dropped when its `stroke.add` arrives or after
// 5 s without an update: the same rule every client follows (web/src/logic/progress.ts).
import { EventEmitter } from "node:events";
import type { Point, Tool } from "../../../shared/src/protocol.js";

export const LIVE_INK_TTL_MS = 5000;
/** Most points kept per live stroke; a longer one keeps its newest points. */
export const LIVE_INK_MAX_POINTS = 20000;

export interface ProgressIn {
  id: string;
  pageId: string;
  tool: Tool;
  color: string;
  width: number;
  points: Point[];
}

export interface LiveStroke extends ProgressIn {
  by?: string;
  updatedAt: number;
}

interface PerSession {
  strokes: Map<string, LiveStroke>;
  done: Set<string>;
}

/**
 * Emits "change" (sessionId, pageId) whenever the live ink of a page changes: points added,
 * a stroke finished, a stroke expired.
 */
export class LiveInk extends EventEmitter {
  private sessions = new Map<string, PerSession>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private now: () => number = Date.now) {
    super();
  }

  private of(sessionId: string): PerSession {
    let s = this.sessions.get(sessionId);
    if (!s) this.sessions.set(sessionId, (s = { strokes: new Map(), done: new Set() }));
    return s;
  }

  /** New points of a stroke in progress. Ignored once its stroke.add has arrived. */
  progress(sessionId: string, m: ProgressIn, by?: string): void {
    const s = this.of(sessionId);
    if (s.done.has(m.id)) return;
    const t = this.now();
    const cur = s.strokes.get(m.id);
    if (cur) {
      cur.points = cur.points.concat(m.points);
      if (cur.points.length > LIVE_INK_MAX_POINTS) cur.points = cur.points.slice(-LIVE_INK_MAX_POINTS);
      cur.updatedAt = t;
    } else {
      const ls: LiveStroke = { id: m.id, pageId: m.pageId, tool: m.tool, color: m.color, width: m.width, points: m.points.slice(-LIVE_INK_MAX_POINTS), updatedAt: t };
      if (by !== undefined) ls.by = by;
      s.strokes.set(m.id, ls);
    }
    this.emit("change", sessionId, m.pageId);
    this.arm();
  }

  /** The stroke.add for this id arrived: the stored stroke replaces the live one. */
  finish(sessionId: string, strokeId: string): void {
    const s = this.of(sessionId);
    const cur = s.strokes.get(strokeId);
    s.strokes.delete(strokeId);
    s.done.add(strokeId);
    if (s.done.size > 500) s.done = new Set([...s.done].slice(-250));
    if (cur) this.emit("change", sessionId, cur.pageId);
  }

  /** Live strokes on a page, dropping any idle for 5 s or more. */
  visible(sessionId: string, pageId: string): LiveStroke[] {
    this.expire();
    const s = this.sessions.get(sessionId);
    if (!s) return [];
    return [...s.strokes.values()].filter((x) => x.pageId === pageId);
  }

  /** A number that changes whenever the live ink of the page changes (frame cache key). */
  version(sessionId: string, pageId: string): string {
    return this.visible(sessionId, pageId)
      .map((x) => `${x.id}:${x.points.length}`)
      .join(",");
  }

  /** Drop strokes idle for the TTL; emits "change" for each page that lost one. */
  expire(): void {
    const t = this.now();
    for (const [sid, s] of this.sessions) {
      const pages = new Set<string>();
      for (const [id, st] of s.strokes) {
        if (t - st.updatedAt >= LIVE_INK_TTL_MS) {
          s.strokes.delete(id);
          pages.add(st.pageId);
        }
      }
      for (const p of pages) this.emit("change", sid, p);
      if (s.strokes.size === 0 && s.done.size === 0) this.sessions.delete(sid);
    }
  }

  /** One timer for the earliest expiry, so a stroke that stops updating disappears from frames. */
  private arm(): void {
    if (this.timer) return;
    let oldest = Infinity;
    for (const s of this.sessions.values()) for (const st of s.strokes.values()) oldest = Math.min(oldest, st.updatedAt);
    if (oldest === Infinity) return;
    const wait = Math.max(0, oldest + LIVE_INK_TTL_MS - this.now()) + 20;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.expire();
      this.arm();
    }, wait);
    this.timer.unref?.();
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
