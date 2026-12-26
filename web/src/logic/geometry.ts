import type { Stroke } from "../../../shared/src/protocol.js";

type P = { x: number; y: number };

export function pointInPolygon(p: P, poly: P[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function segDist(p: P, a: P, b: P): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Ids of strokes on pageId that pass within radius (page units, plus half the stroke width) of p. */
export function hitStrokes(strokes: Stroke[], pageId: string, p: P, radius: number): string[] {
  const out: string[] = [];
  for (const s of strokes) {
    if (s.pageId !== pageId) continue;
    const r = radius + s.width / 2;
    const pts = s.points;
    const hit = pts.length === 1 ? Math.hypot(p.x - pts[0]!.x, p.y - pts[0]!.y) <= r : pts.some((q, i) => i > 0 && segDist(p, pts[i - 1]!, q) <= r);
    if (hit) out.push(s.id);
  }
  return out;
}
