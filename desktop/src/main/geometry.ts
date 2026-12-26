// Window maths for the overlay: snapping to work-area edges, aspect-locked
// sizing and where a new overlay goes. Pure, so it tests without Electron.

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const SNAP_PX = 24;
export const MIN_LONG_SIDE = 240;
export const DEFAULT_LONG_SIDE = 480;
/** test windows on a screen in use: at most this size, bottom-right corner (common.md, Round 3) */
export const TEST_MAX = { width: 480, height: 360 };

/** On the end of a move: an edge within `px` of a work-area edge moves onto it. */
export function snapToEdges(b: Rect, work: Rect, px = SNAP_PX): Rect {
  let { x, y } = b;
  const right = work.x + work.width;
  const bottom = work.y + work.height;
  if (Math.abs(x - work.x) <= px) x = work.x;
  else if (Math.abs(x + b.width - right) <= px) x = right - b.width;
  if (Math.abs(y - work.y) <= px) y = work.y;
  else if (Math.abs(y + b.height - bottom) <= px) y = bottom - b.height;
  return { x, y, width: b.width, height: b.height };
}

/**
 * The size closest to the request that keeps `aspect` (width / height): the
 * request projected onto the aspect line, so a corner drag in any direction
 * grows or shrinks smoothly. The long side is at least `minLong` and the
 * window fits inside `max`.
 */
export function fitAspect(
  req: { width: number; height: number },
  aspect: number,
  max: { width: number; height: number },
  minLong = MIN_LONG_SIDE,
): { width: number; height: number } {
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 1;
  const w0 = Math.max(0, Number.isFinite(req.width) ? req.width : 0);
  const h0 = Math.max(0, Number.isFinite(req.height) ? req.height : 0);
  // scale s with size (a*s, s): least squares onto the request
  let h = (w0 * a + h0) / (a * a + 1);
  // minimum long side
  const minH = a >= 1 ? minLong / a : minLong;
  h = Math.max(h, minH);
  // fit inside max
  const maxH = Math.min(max.height, max.width / a);
  h = Math.min(h, maxH);
  return { width: Math.round(h * a), height: Math.round(h) };
}

/** Keep a rectangle inside the work area (moved, not resized, unless it is bigger). */
export function clampInto(b: Rect, work: Rect): Rect {
  const width = Math.min(b.width, work.width);
  const height = Math.min(b.height, work.height);
  const x = Math.min(Math.max(b.x, work.x), work.x + work.width - width);
  const y = Math.min(Math.max(b.y, work.y), work.y + work.height - height);
  return { x, y, width, height };
}

/** A new overlay: long side DEFAULT_LONG_SIDE at the page's aspect, bottom-right with a margin. */
export function defaultOverlayBounds(aspect: number, work: Rect, margin = SNAP_PX): Rect {
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 1;
  const size = fitAspect(a >= 1 ? { width: DEFAULT_LONG_SIDE, height: DEFAULT_LONG_SIDE / a } : { width: DEFAULT_LONG_SIDE * a, height: DEFAULT_LONG_SIDE }, a, {
    width: work.width - 2 * margin,
    height: work.height - 2 * margin,
  });
  return { x: work.x + work.width - size.width - margin, y: work.y + work.height - size.height - margin, ...size };
}

/** A test instance's window: no bigger than TEST_MAX, in the bottom-right corner of the work area. */
export function testBounds(want: { width: number; height: number }, work: Rect, aspect?: number): Rect {
  let size = { width: Math.min(want.width, TEST_MAX.width), height: Math.min(want.height, TEST_MAX.height) };
  if (aspect) size = fitAspect(size, aspect, TEST_MAX, 0);
  return { x: work.x + work.width - size.width, y: work.y + work.height - size.height, ...size };
}

/** The saved bounds for a display, re-fitted to the page's aspect and kept inside the work area. */
export function restoreBounds(saved: Rect | undefined, aspect: number, work: Rect): Rect {
  if (!saved) return defaultOverlayBounds(aspect, work);
  const size = fitAspect({ width: saved.width, height: saved.height }, aspect, work);
  return clampInto({ x: saved.x, y: saved.y, ...size }, work);
}

/** A rectangle in the overlay's CSS px to physical pixels of its display's frame. */
export function cropRect(rect: Rect, win: Rect, display: Rect, scale: number, frame: { width: number; height: number }): Rect {
  const x = Math.round((win.x - display.x + rect.x) * scale);
  const y = Math.round((win.y - display.y + rect.y) * scale);
  const x2 = Math.round((win.x - display.x + rect.x + rect.width) * scale);
  const y2 = Math.round((win.y - display.y + rect.y + rect.height) * scale);
  const cx = Math.max(0, Math.min(frame.width, x));
  const cy = Math.max(0, Math.min(frame.height, y));
  return { x: cx, y: cy, width: Math.max(0, Math.min(frame.width, x2) - cx), height: Math.max(0, Math.min(frame.height, y2) - cy) };
}
