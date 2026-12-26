// Packs an RGBA frame of (2 * cols) by (4 * rows) pixels into a Raster's cells:
// one braille character per cell, its eight dots set where there is ink, the
// dots coloured by the cell's ink and the cell's background the paper.
// Pure, so it tests without a terminal.

export const BRAILLE_BLANK = 0x2800
/** The terminal's own colour, for cells outside the page. */
export const DEFAULT_COLOR = 0x01000000

// Dot bit for the pixel at (dx, dy) inside a 2 by 4 cell (Unicode braille order).
const DOT: readonly (readonly number[])[] = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
]

export type BrailleOptions = {
  /** alpha at or above which a pixel is on the page (0..255) */
  minAlpha?: number
  /** colour distance from the paper above which a pixel is ink (0..441) */
  inkDistance?: number
}

export type Packed = {
  /** cols * rows triplets [codePoint, fg, bg] */
  words: Uint32Array
  /** the paper colour found, 0xRRGGBB, or undefined for an empty frame */
  paper: number | undefined
  /** how many cells hold at least one ink dot */
  inkCells: number
}

function rgb(r: number, g: number, b: number): number {
  return ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff)
}

/** The most common opaque colour, quantised to 4 bits a channel: the paper. */
export function findPaper(px: Uint8Array, minAlpha = 128): number | undefined {
  const counts = new Map<number, { n: number; r: number; g: number; b: number }>()
  let best: { n: number; r: number; g: number; b: number } | undefined
  for (let i = 0; i + 3 < px.length; i += 4) {
    if ((px[i + 3] ?? 0) < minAlpha) continue
    const r = px[i] ?? 0
    const g = px[i + 1] ?? 0
    const b = px[i + 2] ?? 0
    const k = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
    let c = counts.get(k)
    if (c === undefined) {
      c = { n: 0, r: 0, g: 0, b: 0 }
      counts.set(k, c)
    }
    c.n++
    c.r += r
    c.g += g
    c.b += b
    if (best === undefined || c.n > best.n) best = c
  }
  if (best === undefined) return undefined
  return rgb(Math.round(best.r / best.n), Math.round(best.g / best.n), Math.round(best.b / best.n))
}

export function packBraille(
  px: Uint8Array,
  cols: number,
  rows: number,
  opts: BrailleOptions = {},
): Packed {
  const minAlpha = opts.minAlpha ?? 96
  const inkDistance = opts.inkDistance ?? 60
  const w = cols * 2
  const words = new Uint32Array(cols * rows * 3)
  const paper = findPaper(px, minAlpha)
  const pr = paper === undefined ? 255 : (paper >> 16) & 0xff
  const pg = paper === undefined ? 255 : (paper >> 8) & 0xff
  const pb = paper === undefined ? 255 : paper & 0xff
  let inkCells = 0
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      let bits = 0
      let onPage = 0
      let sr = 0
      let sg = 0
      let sb = 0
      let inks = 0
      for (let dy = 0; dy < 4; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const i = ((cy * 4 + dy) * w + (cx * 2 + dx)) * 4
          const a = px[i + 3] ?? 0
          if (a < minAlpha) continue
          onPage++
          const r = px[i] ?? 0
          const g = px[i + 1] ?? 0
          const b = px[i + 2] ?? 0
          const d = Math.sqrt((r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2)
          if (d > inkDistance) {
            bits |= DOT[dy]?.[dx] ?? 0
            sr += r
            sg += g
            sb += b
            inks++
          }
        }
      }
      const o = (cy * cols + cx) * 3
      words[o] = BRAILLE_BLANK + bits
      words[o + 1] = inks > 0 ? rgb(Math.round(sr / inks), Math.round(sg / inks), Math.round(sb / inks)) : DEFAULT_COLOR
      words[o + 2] = onPage > 0 && paper !== undefined ? paper : DEFAULT_COLOR
      if (inks > 0) inkCells++
    }
  }
  return { words, paper, inkCells }
}

/** A Raster of blank cells in the terminal's colours, for a box with no frame yet. */
export function blankCells(cols: number, rows: number): Uint32Array {
  const words = new Uint32Array(cols * rows * 3)
  for (let i = 0; i < cols * rows; i++) {
    words[i * 3] = 0x20
    words[i * 3 + 1] = DEFAULT_COLOR
    words[i * 3 + 2] = DEFAULT_COLOR
  }
  return words
}

/** Raster `cells`: little-endian u32 triplets, standard padded base64. */
export function cellsToBase64(words: Uint32Array): string {
  const bytes = new Uint8Array(words.length * 4)
  for (let i = 0; i < words.length; i++) {
    const v = words[i] ?? 0
    bytes[i * 4] = v & 0xff
    bytes[i * 4 + 1] = (v >>> 8) & 0xff
    bytes[i * 4 + 2] = (v >>> 16) & 0xff
    bytes[i * 4 + 3] = (v >>> 24) & 0xff
  }
  return bytesToBase64(bytes)
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Standard padded base64 (no reliance on toBase64 being present). */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = ''
  let i = 0
  for (; i + 2 < bytes.length; i += 3) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!
  }
  const rest = bytes.length - i
  if (rest === 1) {
    const n = (bytes[i] ?? 0) << 16
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + '=='
  } else if (rest === 2) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8)
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + '='
  }
  return out
}

const B64_INDEX: Int16Array = (() => {
  const t = new Int16Array(128).fill(-1)
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i
  t['-'.charCodeAt(0)] = 62
  t['_'.charCodeAt(0)] = 63
  return t
})()

export function base64ToBytes(s: string): Uint8Array {
  const clean = s.replace(/[^A-Za-z0-9+/\-_]/g, '')
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let o = 0
  let buf = 0
  let bits = 0
  for (let i = 0; i < clean.length; i++) {
    const v = B64_INDEX[clean.charCodeAt(i)] ?? -1
    if (v < 0) continue
    buf = (buf << 6) | v
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[o++] = (buf >> bits) & 0xff
    }
  }
  return out.subarray(0, o)
}

/** Joins base64 pieces that each decode by themselves into one base64 string. */
export function joinBase64(pieces: readonly string[]): string {
  if (pieces.length === 1) return pieces[0] ?? ''
  const parts = pieces.map(base64ToBytes)
  const total = parts.reduce((n, p) => n + p.length, 0)
  const all = new Uint8Array(total)
  let o = 0
  for (const p of parts) {
    all.set(p, o)
    o += p.length
  }
  return bytesToBase64(all)
}

/** Decoded size of a padded base64 string, in bytes. */
export function base64Size(s: string): number {
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0
  return Math.floor((s.length * 3) / 4) - pad
}
