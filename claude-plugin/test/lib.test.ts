import { expect, test } from 'claude-code/testing'

import { BRAILLE_BLANK, DEFAULT_COLOR, base64ToBytes, bytesToBase64, cellsToBase64, joinBase64, packBraille } from '../lib/braille'
import { PAGE_WIDTH, cellToFrame, fitPage, toFrame, toPage } from '../lib/fit'
import { aud, duration } from '../lib/format'
import { readFocus, readStatus } from '../lib/model'
import { PAGE_BUDGET, brailleSize, nextLongCap, pixelSize } from '../lib/size'
import { SseParser } from '../lib/sse'
import { PenStroke, cellToPage, strokesHit } from '../lib/stroke'

const PAPER = [120, 120, 120, 127] as const
const INK = [0, 0, 0, 127] as const

/** A frame of (2 * cols) by (4 * rows) pixels, painted by `isInk(x, y)`. */
function frame(cols: number, rows: number, isInk: (x: number, y: number) => boolean, isPage = () => true): Uint8Array {
  const w = cols * 2
  const h = rows * 4
  const px = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = !isPage() ? [0, 0, 0, 0] : isInk(x, y) ? INK : PAPER
      px.set(c, (y * w + x) * 4)
    }
  }
  return px
}

const glyph = (words: Uint32Array, cols: number, cx: number, cy: number) => words[(cy * cols + cx) * 3]! - BRAILLE_BLANK

test('braille: an empty frame is blank cells on paper', () => {
  const p = packBraille(frame(3, 2, () => false), 3, 2)
  expect(p.inkCells).toBe(0)
  for (let i = 0; i < 6; i++) {
    expect(p.words[i * 3]).toBe(BRAILLE_BLANK)
    expect(p.words[i * 3 + 1]).toBe(DEFAULT_COLOR)
    expect(p.words[i * 3 + 2]).toBe((120 << 16) | (120 << 8) | 120)
  }
})

test('braille: a fully transparent frame is the terminal colour', () => {
  const p = packBraille(frame(2, 2, () => false, () => false), 2, 2)
  expect(p.paper).toBeUndefined()
  expect(p.words[2]).toBe(DEFAULT_COLOR)
})

test('braille: a filled block sets all eight dots in ink colour', () => {
  const p = packBraille(frame(3, 1, (x) => x < 2), 3, 1)
  expect(glyph(p.words, 3, 0, 0)).toBe(0xff)
  expect(glyph(p.words, 3, 1, 0)).toBe(0)
  expect(p.words[1]).toBe(0)
  expect(p.inkCells).toBe(1)
})

test('braille: a diagonal line sets one dot per pixel row in order', () => {
  // 4 by 4 dots: (0,0) (1,1) in cell 0, (2,2) (3,3) in cell 1 of a 2 by 1 grid.
  const p = packBraille(frame(2, 1, (x, y) => x === y), 2, 1)
  expect(glyph(p.words, 2, 0, 0)).toBe(0x01 | 0x10)
  expect(glyph(p.words, 2, 1, 0)).toBe(0x04 | 0x80)
})

test('braille: cells encode as little-endian u32 base64', () => {
  const b64 = cellsToBase64(Uint32Array.of(0x2588, 0xff8800, 0x01000000))
  expect(Array.from(base64ToBytes(b64))).toEqual([0x88, 0x25, 0, 0, 0x00, 0x88, 0xff, 0, 0, 0, 0, 1])
})

test('base64 round trip and joining pieces', () => {
  const bytes = Uint8Array.from({ length: 50 }, (_, i) => (i * 37) & 0xff)
  const whole = bytesToBase64(bytes)
  expect(Array.from(base64ToBytes(whole))).toEqual(Array.from(bytes))
  const joined = joinBase64([bytesToBase64(bytes.subarray(0, 7)), bytesToBase64(bytes.subarray(7))])
  expect(joined).toBe(whole)
})

test('fit: a tall page in a wide box is centred across, both ways', () => {
  const f = fitPage(0.5, 800, 400) // page 1000 by 2000 units
  expect(f.scale).toBe(0.2)
  expect(f.offsetX).toBe(300)
  expect(f.offsetY).toBe(0)
  expect(toFrame(f, 0, 0)).toEqual({ x: 300, y: 0 })
  expect(toFrame(f, PAGE_WIDTH, 2000)).toEqual({ x: 500, y: 400 })
  expect(toPage(f, 400, 200)).toEqual({ x: 500, y: 1000 })
})

test('fit: a wide page in a tall box is centred down, both ways', () => {
  const f = fitPage(2, 400, 800) // page 1000 by 500 units
  expect(f.scale).toBe(0.4)
  expect(f.offsetX).toBe(0)
  expect(f.offsetY).toBe(300)
  const p = toPage(f, 200, 400)
  expect(p).toEqual({ x: 500, y: 250 })
  expect(toFrame(f, p.x, p.y)).toEqual({ x: 200, y: 400 })
})

test('fit: pointer cells map to frame pixels and the page', () => {
  expect(cellToFrame(10, 5, 20, 10, 40, 40)).toEqual({ x: 20, y: 20 })
  const m = { fit: fitPage(1, 40, 40), cols: 20, rows: 10, w: 40, h: 40 }
  expect(cellToPage(m, 10, 5)).toEqual({ x: 500, y: 500 })
  expect(cellToPage(m, -3, 99)).toEqual({ x: 0, y: 1000 })
})

test('size: pixels follow the cells and the cap; braille is 2 by 4 a cell', () => {
  expect(pixelSize({ cols: 10, rows: 5 }, { width: 10, height: 20 })).toEqual({ w: 100, h: 100 })
  const big = pixelSize({ cols: 160, rows: 50 }, { width: 16, height: 34 }, 1280)
  expect(Math.max(big.w, big.h)).toBe(1280)
  expect(brailleSize({ cols: 160, rows: 50 })).toEqual({ w: 320, h: 200 })
  expect(nextLongCap(1280, PAGE_BUDGET, 1280)).toBe(1280)
  expect(nextLongCap(1280, PAGE_BUDGET * 4, 1280)).toBe(576)
})

test('format: money and durations as the voice card writes them', () => {
  expect(aud(0.4199)).toBe('A$0.42')
  expect(duration(31_200)).toBe('32 s')
  expect(duration(65_000)).toBe('1:05')
})

test('sse: events split across pieces, comments skipped', () => {
  const p = new SseParser()
  expect(p.push(': ping\n\nevent: fo')).toEqual([])
  expect(p.push('cus\ndata: {"a":1}\n')).toEqual([])
  expect(p.push('\nevent: frame\r\ndata: {"rev":2}\r\n\r\n')).toEqual([
    { event: 'focus', data: '{"a":1}' },
    { event: 'frame', data: '{"rev":2}' },
  ])
})

test('model: focus and status read with fallbacks', () => {
  expect(readFocus({ sessionId: 's', pageId: 'p', pages: [{ id: 'p' }, { id: 'q' }] })).toEqual({
    sessionId: 's', title: '', pageId: 'p', pageIndex: 0, pageCount: 1, aspect: 0.75, pageIds: ['p', 'q'],
  })
  expect(readFocus({ pageId: 'p' })).toBeUndefined()
  const s = readStatus({ gpu: 'warming', gpuEtaMs: 9000, options: [{ slot: 1, id: 'b' }, { slot: 0, id: 'a', picked: true }] })
  expect(s.options.map((o) => o.id)).toEqual(['a', 'b'])
  expect(s.options[0]?.picked).toBe(true)
})

test('pen stroke: progress at most every 50 ms, then one add', () => {
  const s = new PenStroke('st_1', 'pg')
  const pt = (x: number, t: number) => ({ x, y: 1, p: 0.5, t })
  const a = s.update([pt(1, 0)], 0, false)
  expect(a.msgs.map((m) => m.type)).toEqual(['stroke.progress'])
  const b = s.update([pt(1, 0), pt(2, 10)], 10, false)
  expect(b.msgs).toEqual([])
  expect(b.retryInMs).toBe(40)
  const c = s.flush(50)
  expect(c.msgs[0]?.points).toEqual([pt(2, 10)])
  const d = s.update([pt(1, 0), pt(2, 10), pt(3, 60)], 60, true)
  expect(d.msgs.map((m) => m.type)).toEqual(['stroke.progress', 'stroke.add'])
  expect((d.msgs[1]?.stroke as { points: unknown[] }).points).toHaveLength(3)
  expect(s.update([pt(9, 99)], 99, true).msgs).toEqual([])
})

test('eraser: strokes within reach of the path are hit', () => {
  const strokes = [
    { id: 'a', width: 4, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] },
    { id: 'b', width: 4, points: [{ x: 0, y: 50 }, { x: 100, y: 50 }] },
  ]
  expect(strokesHit(strokes, [{ x: 50, y: 5 }], 4)).toEqual(['a'])
  expect(strokesHit(strokes, [{ x: 50, y: 25 }], 4)).toEqual([])
})

test('eraser: a fast drag whose samples land either side of a stroke still hits it', () => {
  // the pane samples once per cell, so two samples can be 100 page units apart
  const strokes = [
    { id: 'v', width: 4, points: [{ x: 650, y: 300 }, { x: 650, y: 700 }] },
    { id: 'dot', width: 4, points: [{ x: 300, y: 300 }] },
    { id: 'far', width: 4, points: [{ x: 650, y: 800 }, { x: 700, y: 900 }] },
  ]
  expect(strokesHit(strokes, [{ x: 600, y: 500 }, { x: 700, y: 500 }], 6)).toEqual(['v'])
  expect(strokesHit(strokes, [{ x: 250, y: 302 }, { x: 350, y: 302 }], 6)).toEqual(['dot'])
  expect(strokesHit(strokes, [{ x: 600, y: 750 }, { x: 640, y: 750 }], 6)).toEqual([])
})
