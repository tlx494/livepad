import type { Stroke, Tool } from "../../../shared/src/protocol.js";

/** Builds a protocol stroke from pointer samples (page units, session time). */
export class StrokeBuilder {
  private points: Stroke["points"] = [];
  constructor(
    readonly pageId: string,
    readonly tool: Tool,
    readonly color: string,
    readonly width: number,
  ) {}

  /** Mouse and finger have no real pressure: use 0.5. Points closer than minDist page units to the last are dropped. */
  add(p: { x: number; y: number }, pressure: number, t: number, pointerType: string, minDist = 0.5): void {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(t)) return;
    const last = this.points[this.points.length - 1];
    if (last && Math.hypot(p.x - last.x, p.y - last.y) < minDist) return;
    const pr = pointerType !== "pen" || !(pressure > 0) ? 0.5 : pressure;
    this.points.push({ x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100, p: Math.round(pr * 1000) / 1000, t: Math.round(t) });
  }

  get length(): number {
    return this.points.length;
  }

  get current(): Stroke["points"] {
    return this.points;
  }

  finish(id: string): Stroke {
    return { id, pageId: this.pageId, tool: this.tool, color: this.color, width: this.width, points: this.points };
  }
}

export interface StrokeRun {
  width: number;
  /** first and last point of the run; a run starts at the point the one before it ended on */
  from: number;
  to: number;
}

/**
 * A pen line as runs of one width. Drawing each segment by itself paints every joint twice, which shows as
 * a row of dots along a thin line; inside a run the joints are painted once.
 */
export function strokeRuns(pts: Stroke["points"], width: number, minPressureWidth: number): StrokeRun[] {
  const step = Math.max(0.25, width * 0.06);
  const runs: StrokeRun[] = [];
  for (let i = 1; i < pts.length; i++) {
    const p = (pts[i - 1]!.p + pts[i]!.p) / 2;
    const w = Math.max(0.3, width * (minPressureWidth + (1 - minPressureWidth) * p));
    const last = runs.at(-1);
    if (last && Math.abs(last.width - w) < step) last.to = i;
    else runs.push({ width: w, from: i - 1, to: i });
  }
  return runs;
}
