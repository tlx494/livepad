// How many pixels to ask the server for. Pure.
//
// A picture's bytes ride in the pane's tree, which holds at most 2 MiB of
// Image bytes in all, so the long side is capped and the cap comes down when a
// frame comes back too big (a page under a photograph compresses badly).

export const TREE_IMAGE_LIMIT = 2 * 1024 * 1024
/** what the page picture may take of the tree, leaving room for the options */
export const PAGE_BUDGET = Math.floor(1.6 * 1024 * 1024)
export const DEFAULT_LONG_CAP = 1280
export const MIN_LONG_CAP = 320
/** a cell's pixels when the terminal says none (tmux) */
export const DEFAULT_CELL = { width: 8, height: 16 } as const

export type Box = { cols: number; rows: number }
export type Px = { w: number; h: number }
export type CellPixels = { width: number; height: number }

const clampSide = (v: number) => Math.max(16, Math.min(2048, Math.round(v)))

/** Pixels for an Image over `box`, in proportion to its cells, long side capped. */
export function pixelSize(box: Box, cell: CellPixels | undefined, longCap = DEFAULT_LONG_CAP): Px {
  const c = cell !== undefined && cell.width > 0 && cell.height > 0 ? cell : DEFAULT_CELL
  let w = box.cols * c.width
  let h = box.rows * c.height
  const long = Math.max(w, h)
  if (long > longCap) {
    w = (w * longCap) / long
    h = (h * longCap) / long
  }
  return { w: clampSide(w), h: clampSide(h) }
}

/** Pixels for braille: two dots across and four down per cell. */
export function brailleSize(box: Box): Px {
  return { w: Math.min(2048, box.cols * 2), h: Math.min(2048, box.rows * 4) }
}

/**
 * The next long-side cap after a frame of `bytes` came back at `long` pixels:
 * the same while it fits the budget, else scaled down by the square root of
 * the overshoot with a 10 % margin.
 */
export function nextLongCap(long: number, bytes: number, cap: number): number {
  if (bytes <= PAGE_BUDGET) return cap
  const scaled = Math.floor(long * Math.sqrt(PAGE_BUDGET / bytes) * 0.9)
  return Math.max(MIN_LONG_CAP, Math.min(cap, scaled))
}

/** The worst a PNG of w by h can be: raw RGBA plus the filter byte per row. */
export function worstPngBytes(px: Px): number {
  return px.w * px.h * 4 + px.h
}
