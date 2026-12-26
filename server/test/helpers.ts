import type { Segment, Selection, Stroke, Word } from "../../shared/src/protocol.js";

let n = 0;
/** A straight stroke from (x0,y0) to (x1,y1) drawn between t0 and t1 (ms). */
export function line(x0: number, y0: number, x1: number, y1: number, t0: number, t1: number, opts: Partial<Stroke> = {}): Stroke {
  const steps = 10;
  const points = Array.from({ length: steps + 1 }, (_, i) => ({
    x: x0 + ((x1 - x0) * i) / steps,
    y: y0 + ((y1 - y0) * i) / steps,
    p: 0.5,
    t: Math.round(t0 + ((t1 - t0) * i) / steps),
  }));
  return { id: opts.id ?? `st_${++n}`, pageId: opts.pageId ?? "pg_1", tool: opts.tool ?? "pen", color: opts.color ?? "#111111", width: opts.width ?? 3, points };
}

/** A circle outline drawn between t0 and t1. */
export function circle(cx: number, cy: number, r: number, t0: number, t1: number, id?: string): Stroke {
  const steps = 24;
  const points = Array.from({ length: steps + 1 }, (_, i) => ({
    x: cx + r * Math.cos((2 * Math.PI * i) / steps),
    y: cy + r * Math.sin((2 * Math.PI * i) / steps),
    p: 0.6,
    t: Math.round(t0 + ((t1 - t0) * i) / steps),
  }));
  return { id: id ?? `st_${++n}`, pageId: "pg_1", tool: "pen", color: "#111111", width: 3, points };
}

/** A final segment whose words are spoken back to back starting at t0, each wordMs long with gapMs between. */
export function said(id: string, text: string, t0: number, wordMs = 250, gapMs = 60): Segment {
  const words: Word[] = [];
  let t = t0;
  for (const w of text.split(" ")) {
    words.push({ w, t0: t, t1: t + wordMs });
    t += wordMs + gapMs;
  }
  return { id, text, words, final: true, t0, t1: words[words.length - 1]!.t1 };
}

export function lasso(id: string, x0: number, y0: number, x1: number, y1: number, t0: number, t1: number): Selection {
  return { id, pageId: "pg_1", polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], t0, t1 };
}
