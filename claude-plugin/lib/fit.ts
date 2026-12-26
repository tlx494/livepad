// The fit the server uses for a frame (review section 3): the page, 1000 units
// wide and 1000 / aspect tall, scaled to fit inside w by h pixels and centred.
// The pane maps pointer pixels back to page units through the same numbers.

export const PAGE_WIDTH = 1000

export type Fit = {
  /** pixels per page unit */
  scale: number
  /** left edge of the page in frame pixels */
  offsetX: number
  /** top edge of the page in frame pixels */
  offsetY: number
  /** page height in page units */
  pageHeight: number
}

export type Pt = { x: number; y: number }

export function fitPage(aspect: number, w: number, h: number): Fit {
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 0.75
  const pageHeight = PAGE_WIDTH / a
  const scale = Math.min(w / PAGE_WIDTH, h / pageHeight)
  return {
    scale,
    offsetX: (w - PAGE_WIDTH * scale) / 2,
    offsetY: (h - pageHeight * scale) / 2,
    pageHeight,
  }
}

/** Frame pixels to page units (may fall outside the page). */
export function toPage(fit: Fit, px: number, py: number): Pt {
  return { x: (px - fit.offsetX) / fit.scale, y: (py - fit.offsetY) / fit.scale }
}

/** Page units to frame pixels. */
export function toFrame(fit: Fit, x: number, y: number): Pt {
  return { x: x * fit.scale + fit.offsetX, y: y * fit.scale + fit.offsetY }
}

/**
 * A pointer position in the region's cells (the fine position where the
 * terminal reports pixels, else the cell's centre) to frame pixels, for a frame
 * of w by h pixels drawn over cols by rows cells.
 */
export function cellToFrame(
  cx: number,
  cy: number,
  cols: number,
  rows: number,
  w: number,
  h: number,
): Pt {
  return { x: (cx * w) / Math.max(1, cols), y: (cy * h) / Math.max(1, rows) }
}

/** Keeps a point on the page, so a drag past the edge draws along it. */
export function clampToPage(fit: Fit, p: Pt): Pt {
  return {
    x: Math.min(PAGE_WIDTH, Math.max(0, p.x)),
    y: Math.min(fit.pageHeight, Math.max(0, p.y)),
  }
}

/** Rounds page units to one decimal, as the web client sends them. */
export function round1(v: number): number {
  return Math.round(v * 10) / 10
}
