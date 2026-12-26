// A drag in the pane turned into protocol messages: `stroke.progress` at most
// 20 a second while the button is down, then one `stroke.add`; an Examine drag
// becomes one `selection.add`; an eraser drag the ids it crossed. Pure.

import { type Fit, type Pt, cellToFrame, clampToPage, round1, toPage } from './fit'

export const PROGRESS_MS = 50
export const PRESSURE = 0.5
export const INK = '#1C1C1E'
export const WIDTH = 4

export type Point = { x: number; y: number; p: number; t: number }

export type Mapping = { fit: Fit; cols: number; rows: number; w: number; h: number }

/** A pointer position in region cells to a point on the page. */
export function cellToPage(m: Mapping, cx: number, cy: number): Pt {
  const f = cellToFrame(cx, cy, m.cols, m.rows, m.w, m.h)
  const p = clampToPage(m.fit, toPage(m.fit, f.x, f.y))
  return { x: round1(p.x), y: round1(p.y) }
}

export type Msg = Record<string, unknown> & { v: 1; type: string }

export type PenStep = { msgs: Msg[]; retryInMs?: number }

export class PenStroke {
  private sent = 0
  private lastAt = Number.NEGATIVE_INFINITY
  private points: Point[] = []
  private isDone = false

  constructor(
    readonly id: string,
    readonly pageId: string,
    readonly color = INK,
    readonly width = WIDTH,
  ) {}

  get length(): number {
    return this.points.length
  }

  /** Takes every point so far (the module posts the whole drag each time). */
  update(points: readonly Point[], now: number, done: boolean): PenStep {
    if (this.isDone) return { msgs: [] }
    if (points.length >= this.points.length) this.points = points.slice()
    const msgs: Msg[] = []
    const fresh = this.points.length - this.sent
    const due = now - this.lastAt >= PROGRESS_MS
    if (fresh > 0 && (due || done)) {
      msgs.push(this.progress(this.points.slice(this.sent)))
      this.sent = this.points.length
      this.lastAt = now
    }
    if (done) {
      this.isDone = true
      if (this.points.length > 0) {
        msgs.push({
          v: 1,
          type: 'stroke.add',
          stroke: { id: this.id, pageId: this.pageId, tool: 'pen', color: this.color, width: this.width, points: this.points },
        })
      }
      return { msgs }
    }
    if (fresh > 0 && !due) return { msgs, retryInMs: Math.max(1, Math.ceil(PROGRESS_MS - (now - this.lastAt))) }
    return { msgs }
  }

  /** Sends what is left once the throttle allows, for a timer to call. */
  flush(now: number): PenStep {
    return this.update(this.points, now, false)
  }

  private progress(points: Point[]): Msg {
    return { v: 1, type: 'stroke.progress', id: this.id, pageId: this.pageId, tool: 'pen', color: this.color, width: this.width, points }
  }
}

export function lassoMessage(id: string, pageId: string, polygon: readonly Pt[], t0: number, t1: number): Msg | undefined {
  if (polygon.length < 3) return undefined
  return { v: 1, type: 'selection.add', selection: { id, pageId, polygon: polygon.map((p) => ({ x: p.x, y: p.y })), t0, t1 } }
}

export type StrokeShape = { id: string; width: number; points: readonly { x: number; y: number }[] }

function segDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = dx * dx + dy * dy
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len))
  const x = a.x + t * dx - p.x
  const y = a.y + t * dy - p.y
  return Math.sqrt(x * x + y * y)
}

function cross(o: Pt, a: Pt, b: Pt): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
}

/** Distance between segments ab and cd (0 when they cross). */
function segSegDist(a: Pt, b: Pt, c: Pt, d: Pt): number {
  const d1 = cross(c, d, a)
  const d2 = cross(c, d, b)
  const d3 = cross(a, b, c)
  const d4 = cross(a, b, d)
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0
  return Math.min(segDist(a, c, d), segDist(b, c, d), segDist(c, a, b), segDist(d, a, b))
}

/**
 * The ids of strokes the eraser path passes within `radius` page units of. The path is taken as
 * line segments between its samples: the pane samples once per cell, far apart on a fast drag.
 */
export function strokesHit(strokes: readonly StrokeShape[], path: readonly Pt[], radius: number): string[] {
  const hit: string[] = []
  const segs: [Pt, Pt][] = path.length === 1 ? [[path[0]!, path[0]!]] : path.slice(1).map((q, i) => [path[i]!, q])
  for (const s of strokes) {
    const r = radius + s.width / 2
    const pts = s.points
    const parts: [Pt, Pt][] = pts.length === 1 ? [[pts[0]!, pts[0]!]] : pts.slice(1).map((q, i) => [pts[i]!, q])
    if (segs.some(([a, b]) => parts.some(([c, d]) => segSegDist(a, b, c, d) <= r))) hit.push(s.id)
  }
  return hit
}

/** An id like the web client's: prefix, underscore, eight base-36 characters. */
export function newId(prefix: string): string {
  const b = crypto.getRandomValues(new Uint8Array(8))
  return `${prefix}_${Array.from(b, (x) => (x % 36).toString(36)).join('')}`
}
