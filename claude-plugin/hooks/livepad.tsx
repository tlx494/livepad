// The LivePad pane: follows the LivePad server on this computer over its
// loopback local API, shows the live page (pictures where the terminal draws
// them, braille elsewhere), the options, the transcript line and buttons, and
// posts strokes drawn in the pane back. Contract: docs/architecture-review-3.md
// section 3. Words: lib/strings.ts.

import type { EngineInterface, Register, RenderInput, ThemeKey } from 'claude-code'

import type { LivepadConn as ConnState, LivepadFrame as FrameSnap, LivepadTool as Tool } from '../types/index'
import { base64Size, base64ToBytes, blankCells, cellsToBase64, joinBase64, packBraille } from '../lib/braille'
import { fitPage } from '../lib/fit'
import { cut } from '../lib/format'
import { type Focus, type Status, optionAt, readFocus, readFrame, readStatus } from '../lib/model'
import { type Box as Cells, type CellPixels, DEFAULT_LONG_CAP, PAGE_BUDGET, brailleSize, nextLongCap, pixelSize } from '../lib/size'
import { SseParser, parseData } from '../lib/sse'
import { type Mapping, type Msg, PRESSURE, PenStroke, cellToPage, lassoMessage, newId, strokesHit } from '../lib/stroke'
import { S } from '../lib/strings'

const PANE = 'livepad'
const LOCAL = { 'X-LivePad-Local': '1' } as const
const RETRY_MS = 3000
const RECONNECT_MS = 250
const SNAP_MS = 1000
const ERASER_RADIUS = 6
const THUMB_LONG = 160
const STRIP_ROWS = 4
const MAX_POINTS = 1500
/** rows asked for when the pane sits above the prompt (main screen, tmux) */
const INLINE_ROWS = 40
/** A 1 by 1 transparent PNG: the Image stands keyed before the first frame, so blits land. */
const EMPTY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

const connRef = { plugin: 'livepad', key: 'conn' } as const
const focusRef = { plugin: 'livepad', key: 'focus' } as const
const statusRef = { plugin: 'livepad', key: 'status' } as const
const toolRef = { plugin: 'livepad', key: 'tool' } as const
const frameRef = { plugin: 'livepad', key: 'frame' } as const
const thumbsRef = { plugin: 'livepad', key: 'thumbs' } as const
const clientRef = { plugin: 'livepad', key: 'clientId' } as const
const graphicsRef = { plugin: 'livepad', key: 'graphics' } as const
const cellPixelsRef = { plugin: 'engine', key: 'cellPixels' } as const

type Kind = 'pixels' | 'braille' | 'none'
type PageBox = Cells & { kind: Kind }
type Ink = { n: number; pts: number[][]; done: boolean }
type E = RenderInput<'Pane'>

const DEFAULT_TOOL: Tool = { pen: 'pen', examine: false }

/**
 * What one load of this module is doing: the feed, the frame in flight, the
 * drag in progress. Kept here because it is work, not something drawn: what
 * the pane draws from is in $.state. A reload starts a fresh one.
 */
type Feed = {
  isRunning: boolean
  base: string
  project: string
  /** the `fallback` setting is auto: a terminal that shows the picture's alt turns braille */
  isAuto: boolean
  surface?: string
  abort?: AbortController
  focus?: Focus
  status?: Status
  box?: PageBox
  cell?: CellPixels
  isFetching: boolean
  isWanted: boolean
  seq: number
  shownSeq: number
  longCap: number
  cache?: FrameSnap
  snapAt: number
  snapTimer?: { cancel: () => void }
  thumbsFor: string
  ops: Promise<void>
  strokes: Map<number, Drag>
}

type Drag = { pen?: PenStroke; erase: boolean; path: { x: number; y: number }[]; t0: number; mapping: Mapping; pageId: string; done: boolean }

let feed: Feed | undefined

const enc = encodeURIComponent

function trimBase(url: string): string {
  return url.replace(/\/+$/, '')
}

async function setConn($: EngineInterface, value: ConnState) {
  const now = await $.state.get(connRef)
  if (now.value !== value) await $.state.set(connRef, value)
}

async function project($: EngineInterface, cwd?: string): Promise<string> {
  const fromEnv = await $.env.get('LIVEPAD_PROJECT')
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  const dir = cwd ?? (await $.env.get('PWD')) ?? ''
  return dir.split('/').filter(Boolean).pop() ?? ''
}

async function serverUrl($: EngineInterface, configured: string): Promise<string> {
  const fromEnv = await $.env.get('LIVEPAD_URL')
  return trimBase(fromEnv !== undefined && fromEnv !== '' ? fromEnv : configured)
}

/** Pictures where Claude Code draws them: kitty, Ghostty, iTerm2, outside tmux. */
async function detectGraphics($: EngineInterface): Promise<boolean> {
  if ((await $.env.get('TMUX')) !== undefined) return false
  const program = (await $.env.get('TERM_PROGRAM')) ?? ''
  const lc = (await $.env.get('LC_TERMINAL')) ?? ''
  const term = (await $.env.get('TERM')) ?? ''
  return /iTerm|ghostty/i.test(program) || /iTerm/i.test(lc) || /kitty|ghostty/i.test(term)
}

async function clientId($: EngineInterface): Promise<string> {
  const held = await $.state.get(clientRef)
  if (held.value !== undefined && held.value !== '') return held.value
  const id = newId('cc')
  const set = await $.state.set(clientRef, id, { ifVersion: held.version })
  if (set.isSet) return id
  return (await $.state.get(clientRef)).value ?? id
}

// ---------------------------------------------------------------- the feed

function startFeed($: EngineInterface, base: string, proj: string, isAuto: boolean) {
  if (feed?.isRunning === true) {
    feed.base = base
    feed.project = proj
    feed.isAuto = isAuto
    return
  }
  feed = {
    isRunning: true,
    base,
    project: proj,
    isAuto,
    isFetching: false,
    isWanted: false,
    seq: 0,
    shownSeq: 0,
    longCap: DEFAULT_LONG_CAP,
    snapAt: 0,
    thumbsFor: '',
    ops: Promise.resolve(),
    strokes: new Map(),
    ...(feed?.box !== undefined ? { box: feed.box } : {}),
    ...(feed?.cell !== undefined ? { cell: feed.cell } : {}),
    ...(feed?.surface !== undefined ? { surface: feed.surface } : {}),
  }
  const f = feed
  $.clock.after(0, () => void attempt($, f))
}

function stopFeed() {
  if (feed === undefined) return
  feed.isRunning = false
  feed.abort?.abort()
  feed.snapTimer?.cancel()
}

async function attempt($: EngineInterface, f: Feed) {
  if (!f.isRunning || feed !== f) return
  const ac = new AbortController()
  f.abort = ac
  let isUp = false
  let isOk = false
  try {
    const stream = $.http.stream(
      `${f.base}/api/local/live?project=${enc(f.project)}`,
      { headers: { ...LOCAL, Accept: 'text/event-stream' }, timeoutMs: 600_000 },
      { signal: ac.signal },
    )
    const parser = new SseParser()
    for await (const piece of stream) {
      for (const ev of parser.push(piece.text ?? '')) {
        const d = parseData(ev)
        if (d === undefined) continue
        if (!isUp && (ev.event === 'focus' || ev.event === 'status' || ev.event === 'frame')) {
          isUp = true
          await setConn($, 'live')
        }
        await onEvent($, f, ev.event, d)
      }
    }
    isOk = (await stream.result).ok
  } catch {
    isOk = false
  }
  if (!f.isRunning || feed !== f) return
  // A feed that was up and ended (its 10 minute timeout, the 4 MiB a stream may
  // carry) comes back at once; only a server that never answered shows the line.
  if (isUp) {
    $.clock.after(RECONNECT_MS, () => void attempt($, f))
    return
  }
  await setConn($, 'down')
  $.clock.after(RETRY_MS, () => void attempt($, f))
}

async function onEvent($: EngineInterface, f: Feed, event: string, d: Record<string, unknown>) {
  if (event === 'focus') {
    const focus = readFocus(d)
    if (focus === undefined) return
    const isNewPage = f.focus?.pageId !== focus.pageId || f.focus.sessionId !== focus.sessionId || f.focus.aspect !== focus.aspect
    f.focus = focus
    await $.state.set(focusRef, focus)
    if (isNewPage) void fetchFrame($, f)
  } else if (event === 'status') {
    const status = readStatus(d)
    f.status = status
    await $.state.set(statusRef, status)
    void fetchThumbs($, f)
  } else if (event === 'frame') {
    const fr = readFrame(d)
    if (fr === undefined || f.focus === undefined) return
    if (fr.sessionId !== f.focus.sessionId || (fr.pageId !== '' && fr.pageId !== f.focus.pageId)) return
    void fetchFrame($, f)
  }
}

function sameBox(a: PageBox | undefined, b: PageBox | undefined): boolean {
  return a !== undefined && b !== undefined && a.cols === b.cols && a.rows === b.rows && a.kind === b.kind
}

/** Reads a body as bytes, base64, whatever its pieces. */
async function fetchBytes($: EngineInterface, url: string, timeoutMs: number): Promise<{ ok: boolean; status: number; headers: Record<string, string>; base64: string }> {
  const stream = $.http.stream(url, { headers: { ...LOCAL }, timeoutMs }, { as: 'bytes' })
  const pieces: string[] = []
  for await (const piece of stream) if (piece.base64 !== undefined) pieces.push(piece.base64)
  const res = await stream.result
  return { ok: res.ok, status: res.status, headers: res.headers, base64: joinBase64(pieces) }
}

/** One frame in flight at most; events that come meanwhile ask for one more. */
async function fetchFrame($: EngineInterface, f: Feed): Promise<void> {
  if (f.isFetching) {
    f.isWanted = true
    return
  }
  const focus = f.focus
  const box = f.box
  if (focus === undefined || box === undefined || box.kind === 'none' || box.cols < 1 || box.rows < 1) return
  f.isFetching = true
  f.isWanted = false
  const seq = ++f.seq
  const px = box.kind === 'pixels' ? pixelSize(box, f.cell, f.longCap) : brailleSize(box)
  const format = box.kind === 'pixels' ? 'png' : 'rgba'
  const url = `${f.base}/api/local/sessions/${enc(focus.sessionId)}/pages/${enc(focus.pageId)}/frame?w=${px.w}&h=${px.h}&format=${format}&live=1`
  try {
    const res = await fetchBytes($, url, 15_000)
    // A frame for another box or page, or one a later fetch already beat, is dropped.
    if (res.ok && sameBox(box, f.box) && seq > f.shownSeq && f.focus?.pageId === focus.pageId) {
      const rev = Number(res.headers['x-livepad-rev'] ?? 0)
      if (box.kind === 'pixels') {
        const bytes = base64Size(res.base64)
        const cap = nextLongCap(Math.max(px.w, px.h), bytes, f.longCap)
        if (cap < f.longCap) {
          f.longCap = cap
          f.isWanted = true
        } else {
          await show($, f, seq, { kind: 'png', data: res.base64, cols: box.cols, rows: box.rows, w: px.w, h: px.h, rev })
        }
      } else {
        const bytes = base64ToBytes(res.base64)
        if (bytes.length === px.w * px.h * 4) {
          const packed = packBraille(bytes, box.cols, box.rows)
          await show($, f, seq, { kind: 'cells', data: cellsToBase64(packed.words), cols: box.cols, rows: box.rows, w: px.w, h: px.h, rev })
        }
      }
    }
  } catch {
    // the feed's own retry says when the server is gone
  } finally {
    f.isFetching = false
    if (f.isWanted && f.isRunning) void fetchFrame($, f)
  }
}

async function show($: EngineInterface, f: Feed, seq: number, snap: FrameSnap) {
  f.shownSeq = seq
  f.cache = snap
  const source = snap.kind === 'png' ? { source: { png: snap.data } } : { cells: snap.data }
  let isDenied = true
  let reason = ''
  try {
    const r = await $.ui.blit({ requestId: PANE, key: 'page', ...source, columns: snap.cols, rows: snap.rows })
    reason = r !== undefined && 'deny' in r && typeof r.deny === 'string' ? r.deny : ''
    isDenied = r !== undefined && 'deny' in r && r.deny !== undefined
  } catch (err) {
    reason = String(err)
    isDenied = true
  }
  // The terminal draws the picture's alt: braille instead, when the setting is auto.
  if (isDenied && snap.kind === 'png' && f.isAuto && f.surface === 'terminal' && /\balt\b|placeholder/i.test(reason)) {
    f.cache = undefined
    await $.state.set(graphicsRef, false)
    return
  }
  // Not mounted (first frame, another surface): draw it through state instead.
  if (isDenied) {
    await writeSnap($, f)
    return
  }
  const now = await $.clock.now()
  if (now - f.snapAt >= SNAP_MS) await writeSnap($, f)
  else if (f.snapTimer === undefined) {
    f.snapTimer = $.clock.after(SNAP_MS, () => {
      f.snapTimer = undefined
      void writeSnap($, f)
    })
  }
}

async function writeSnap($: EngineInterface, f: Feed) {
  if (f.cache === undefined) return
  f.snapAt = await $.clock.now()
  await $.state.set(frameRef, f.cache)
}

async function fetchThumbs($: EngineInterface, f: Feed) {
  const focus = f.focus
  const status = f.status
  if (focus === undefined || status === undefined || f.box?.kind !== 'pixels') return
  const want = status.options.filter((o) => o.image !== undefined).slice(0, 4)
  const sig = want.map((o) => o.id).join(',')
  if (sig === f.thumbsFor) return
  f.thumbsFor = sig
  const held = (await $.state.get(thumbsRef)).value ?? {}
  const next: Record<string, string> = {}
  for (const o of want) {
    const have = held[o.id]
    if (have !== undefined) {
      next[o.id] = have
      continue
    }
    try {
      const path = (o.image ?? '').split('/').map(enc).join('/')
      const res = await fetchBytes($, `${f.base}/api/local/img/${enc(focus.sessionId)}/${path}?long=${THUMB_LONG}`, 10_000)
      if (res.ok && res.base64 !== '') next[o.id] = res.base64
    } catch {
      // a missing picture leaves the numbered button
    }
  }
  await $.state.set(thumbsRef, next)
}

/** Called while drawing: the page box the pane has room for. */
function noteBox($: EngineInterface, box: PageBox, cell: CellPixels | undefined, surface: string) {
  const f = feed
  if (f === undefined) return
  const isSame = sameBox(f.box, box) && f.cell?.width === cell?.width && f.cell?.height === cell?.height
  const isNewKind = f.box?.kind !== box.kind
  f.box = box
  f.surface = surface
  if (cell !== undefined) f.cell = cell
  if (!isSame && f.isRunning) $.clock.after(0, () => void fetchFrame($, f))
  if (isNewKind && box.kind === 'pixels' && f.isRunning) {
    f.thumbsFor = ''
    $.clock.after(0, () => void fetchThumbs($, f))
  }
}

// ------------------------------------------------------------------ actions

async function post($: EngineInterface, msgs: Msg[]) {
  const f = feed
  if (f === undefined || msgs.length === 0) return
  const focus = (await $.state.get(focusRef)).value ?? f.focus
  if (focus === null || focus === undefined) return
  const id = await clientId($)
  const url = `${f.base}/api/local/sessions/${enc(focus.sessionId)}/ops`
  const body = JSON.stringify({ clientId: id, msgs: msgs.map((m) => (m.type === 'undo' ? { ...m, clientId: id } : m)) })
  // in order: progress before the add, the add before an undo
  const run = f.ops.then(async () => {
    try {
      await $.http.fetch(url, { method: 'POST', headers: { ...LOCAL, 'Content-Type': 'application/json' }, body, timeoutMs: 10_000 })
    } catch {
      // the feed shows when the server is gone
    }
  })
  f.ops = run
  await run
}

async function pick($: EngineInterface, n: number) {
  const status = (await $.state.get(statusRef)).value
  const o = optionAt(status, n)
  if (o === undefined) return
  await post($, [{ v: 1, type: 'option.pick', optionId: o.picked ? null : o.id }])
}

async function refine($: EngineInterface) {
  const status = (await $.state.get(statusRef)).value
  const picked = status?.options.find((o) => o.picked)
  if (picked === undefined) {
    $.ui.toast(S.refineNeedsPick)
    return
  }
  await post($, [{ v: 1, type: 'option.refine', optionId: picked.id }])
}

async function turnPage($: EngineInterface, step: -1 | 1) {
  const focus = (await $.state.get(focusRef)).value
  if (focus === null || focus === undefined) return
  const ids = focus.pageIds
  if (ids === undefined) {
    $.ui.toast(S.pagesNeedServer)
    return
  }
  const at = ids.indexOf(focus.pageId)
  const to = ids[Math.max(0, Math.min(ids.length - 1, (at < 0 ? focus.pageIndex : at) + step))]
  if (to !== undefined && to !== focus.pageId) await post($, [{ v: 1, type: 'page.select', pageId: to }])
}

async function newPage($: EngineInterface) {
  const focus = (await $.state.get(focusRef)).value
  const page = { id: newId('pg'), aspect: focus?.aspect ?? 0.75 }
  await post($, [
    { v: 1, type: 'page.add', page },
    { v: 1, type: 'page.select', pageId: page.id },
  ])
}

async function setTool($: EngineInterface, change: (t: Tool) => Tool) {
  const held = await $.state.get(toolRef)
  await $.state.set(toolRef, change(held.value ?? DEFAULT_TOOL))
}

/** A drag posted by the drawing region: whole so far each time. */
async function onInk($: EngineInterface, ink: Ink) {
  const f = feed
  if (f === undefined || f.focus === undefined || f.box === undefined || f.box.kind === 'none') return
  const now = await $.clock.now()
  let drag = f.strokes.get(ink.n)
  if (drag === undefined) {
    if (ink.pts.length === 0) return
    const box = f.box
    const px = f.cache !== undefined && f.cache.cols === box.cols && f.cache.rows === box.rows ? { w: f.cache.w, h: f.cache.h } : box.kind === 'pixels' ? pixelSize(box, f.cell, f.longCap) : brailleSize(box)
    const mapping: Mapping = { fit: fitPage(f.focus.aspect, px.w, px.h), cols: box.cols, rows: box.rows, w: px.w, h: px.h }
    const tool = (await $.state.get(toolRef)).value ?? DEFAULT_TOOL
    const isErase = tool.pen === 'eraser' && !tool.examine
    drag = {
      erase: isErase,
      path: [],
      t0: now,
      mapping,
      pageId: f.focus.pageId,
      done: false,
      ...(tool.examine || isErase ? {} : { pen: new PenStroke(newId('st'), f.focus.pageId) }),
    }
    f.strokes.set(ink.n, drag)
    for (const k of f.strokes.keys()) if (k < ink.n - 4) f.strokes.delete(k)
  }
  if (drag.done) return
  const d = drag
  const points = ink.pts.slice(0, MAX_POINTS).map(([x = 0, y = 0, t]) => {
    const p = cellToPage(d.mapping, x, y)
    return { x: p.x, y: p.y, p: PRESSURE, t: typeof t === 'number' && t > 0 ? t : now }
  })
  d.path = points.map((p) => ({ x: p.x, y: p.y }))
  if (ink.done) d.done = true
  if (d.pen !== undefined) {
    const pen = d.pen
    const step = pen.update(points, now, ink.done)
    await post($, step.msgs)
    if (step.retryInMs !== undefined) {
      $.clock.after(step.retryInMs, async () => {
        const later = pen.flush(await $.clock.now())
        await post($, later.msgs)
      })
    }
    return
  }
  if (!ink.done) return
  if (d.erase) {
    await erase($, d.pageId, d.path)
    return
  }
  const lasso = lassoMessage(newId('sel'), d.pageId, d.path, d.t0, now)
  if (lasso !== undefined) await post($, [lasso])
}

async function erase($: EngineInterface, pageId: string, path: { x: number; y: number }[]) {
  const f = feed
  const focus = f?.focus
  if (f === undefined || focus === undefined) return
  try {
    const res = await $.http.fetch(`${f.base}/api/local/sessions/${enc(focus.sessionId)}/pages/${enc(pageId)}/strokes`, { headers: { ...LOCAL }, timeoutMs: 10_000 })
    if (!res.ok) throw new Error(String(res.status))
    const parsed: unknown = JSON.parse(res.text)
    const list = Array.isArray(parsed) ? parsed : Array.isArray((parsed as { strokes?: unknown }).strokes) ? (parsed as { strokes: unknown[] }).strokes : []
    const shapes = list.filter((s): s is { id: string; width: number; points: { x: number; y: number }[] } =>
      typeof s === 'object' && s !== null && typeof (s as { id?: unknown }).id === 'string' && Array.isArray((s as { points?: unknown }).points),
    )
    const ids = strokesHit(shapes.map((s) => ({ id: s.id, width: typeof s.width === 'number' ? s.width : 4, points: s.points })), path, ERASER_RADIUS)
    if (ids.length > 0) await post($, [{ v: 1, type: 'stroke.erase', ids }])
  } catch {
    $.ui.toast(S.eraserNeedsServer)
    await setTool($, (t) => ({ ...t, pen: 'pen' }))
  }
}

function readInk(data: unknown): Ink[] {
  if (typeof data !== 'object' || data === null) return []
  const list = (data as { strokes?: unknown }).strokes
  if (!Array.isArray(list)) return []
  const out: Ink[] = []
  for (const s of list) {
    if (typeof s !== 'object' || s === null) continue
    const n = (s as { n?: unknown }).n
    const pts = (s as { pts?: unknown }).pts
    if (typeof n !== 'number' || !Array.isArray(pts)) continue
    out.push({ n, pts: pts.filter((p): p is number[] => Array.isArray(p)), done: (s as { done?: unknown }).done === true })
  }
  return out.sort((a, z) => a.n - z.n)
}

// ------------------------------------------------------------------ drawing

async function begin($: EngineInterface, configured: string, isAuto: boolean, cwd?: string) {
  const graphics = await $.state.get(graphicsRef)
  if (graphics.value === undefined) await $.state.set(graphicsRef, await detectGraphics($))
  const held = await $.state.get(connRef)
  if (held.value === undefined || feed?.isRunning !== true) await $.state.set(connRef, 'connecting')
  startFeed($, await serverUrl($, configured), await project($, cwd), isAuto)
}

async function open($: EngineInterface, configured: string, isAuto: boolean, full: boolean) {
  await begin($, configured, isAuto)
  return $.ui.open({ id: PANE, title: S.paneTitle, rows: INLINE_ROWS, ...(full ? { placement: 'full' as const, focus: true as const } : {}) })
}


function header($: EngineInterface, e: E, f: Focus, st: Status | undefined, conn: ConnState, cols: number) {
  const { Box, Text } = $.ui.resolve(e)
  const dot: ThemeKey = conn === 'live' ? (st?.clients !== undefined && st.clients.phone > 0 ? 'success' : 'subtle') : 'warning'
  const gpu = st === undefined ? '' : st.gpu === 'warming' ? (st.gpuEtaMs !== undefined ? S.gpuLeft(st.gpuEtaMs) : S.gpuWarming) : st.gpu === 'ready' ? S.gpuReady : S.gpuCold
  const b = st?.budget
  return (
    <Box flexDirection="row" width={cols}>
      <Text wrap="truncate-end">
        <Text bold>{f.title === '' ? S.untitled : f.title}</Text>
        <Text dimColor>{` · ${S.page(f.pageIndex + 1, f.pageCount)} `}</Text>
        <Text color={dot}>●</Text>
        {gpu !== '' && <Text dimColor>{` ${gpu}`}</Text>}
        {b !== undefined && b.capSessionAud > 0 && <Text dimColor>{` · ${b.paused === true ? S.livePaused(b.capSessionAud) : S.spend(b.sessionAud, b.capSessionAud)}`}</Text>}
      </Text>
    </Box>
  )
}

/** The drawing region over the page, where the surface has one. */
function region($: EngineInterface, e: E, cols: number, rows: number, t: Tool) {
  if (e.surface !== 'terminal' && e.surface !== 'desktop') return null
  const { Box, Client } = $.ui.resolve(e)
  return (
    <Box position="absolute" top={0} left={0} width={cols} height={rows}>
      <Client key="draw" module="./draw.tsx" width={cols} height={rows} props={{ mode: t.examine ? 'examine' : t.pen }} />
    </Box>
  )
}

async function page($: EngineInterface, e: E, kind: Kind, cols: number, rows: number, t: Tool) {
  if (kind === 'braille' && e.surface === 'terminal') {
    const { Box, Raster } = $.ui.resolve(e)
    const snap = feed?.cache ?? (await $.state.get(frameRef)).value ?? undefined
    const cells = snap !== undefined && snap.kind === 'cells' && snap.cols === cols && snap.rows === rows ? snap.data : cellsToBase64(blankCells(cols, rows))
    return (
      <Box width={cols} height={rows}>
        <Raster key="page" columns={cols} rows={rows} cells={cells} />
        {region($, e, cols, rows, t)}
      </Box>
    )
  }
  const { Box, Image, Text } = $.ui.resolve(e)
  if (kind === 'pixels') {
    const snap = feed?.cache ?? (await $.state.get(frameRef)).value ?? undefined
    const png = snap !== undefined && snap.kind === 'png' ? snap.data : EMPTY_PNG
    return (
      <Box width={cols} height={rows}>
        <Image key="page" source={{ png }} columns={Math.min(255, cols)} rows={Math.min(255, rows)} alt={S.pageAlt} />
        {region($, e, cols, rows, t)}
      </Box>
    )
  }
  return (
    <Box height={1}>
      <Text dimColor>{S.pageAlt}</Text>
    </Box>
  )
}

function strip($: EngineInterface, e: E, st: Status | undefined, thumbs: Record<string, string>, hasThumbs: boolean, cols: number) {
  const { Box, Text, Button, Image } = $.ui.resolve(e)
  const opts = (st?.options ?? []).slice(0, 4)
  if (opts.length === 0) {
    return (
      <Box height={1}>
        <Text dimColor wrap="truncate-end">{S.optionsEmpty}</Text>
      </Box>
    )
  }
  const tile = Math.max(8, Math.min(24, Math.floor(cols / 4) - 1))
  return (
    <Box flexDirection="row" gap={1}>
      {opts.map((o, i) => {
        const n = i + 1
        const label = o.picked ? S.optionUnder(n) : o.state === 'failed' ? S.optionFailed(n) : S.option(n)
        const png = thumbs[o.id]
        if (hasThumbs && png !== undefined) {
          return (
            <Button key={`opt-${n}`} hotkey={String(n)} label={label} onPress={() => pick($, n)}>
              <Image source={{ png }} columns={tile} rows={STRIP_ROWS - 1} alt={label} />
              <Text dimColor={!o.picked}>{String(n)}</Text>
            </Button>
          )
        }
        return (
          <Button key={`opt-${n}`} hotkey={String(n)} plain onPress={() => pick($, n)}>
            <Text dimColor={o.state === 'pending'} bold={o.picked}>{label}</Text>
          </Button>
        )
      })}
    </Box>
  )
}

function transcript($: EngineInterface, e: E, st: Status | undefined, cols: number) {
  const { Box, Text } = $.ui.resolve(e)
  const tr = st?.transcript
  const text = tr !== undefined && tr.text.trim() !== '' ? cut(tr.text, cols) : ''
  return (
    <Box height={1}>
      {text === '' ? <Text dimColor>{S.transcriptEmpty}</Text> : <Text dimColor={!tr!.final} wrap="truncate-start">{text}</Text>}
    </Box>
  )
}

function buttons($: EngineInterface, e: E, t: Tool) {
  const { Box, Button } = $.ui.resolve(e)
  return (
    <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
      <Button key="send" variant="primary" onPress={() => post($, [{ v: 1, type: 'send' }])}>{S.send}</Button>
      <Button key="refine" onPress={() => refine($)}>{S.refine}</Button>
      <Button key="examine" variant={t.examine ? 'primary' : 'secondary'} onPress={() => setTool($, (x) => ({ ...x, examine: !x.examine }))}>{S.examine}</Button>
      <Button key="undo" onPress={() => post($, [{ v: 1, type: 'undo' }])}>{S.undo}</Button>
      <Button key="tool" onPress={() => setTool($, (x) => ({ examine: false, pen: x.pen === 'pen' ? 'eraser' : 'pen' }))}>{t.pen === 'pen' ? S.pen : S.eraser}</Button>
      <Button key="prev" onPress={() => turnPage($, -1)}>{S.previous}</Button>
      <Button key="next" onPress={() => turnPage($, 1)}>{S.next}</Button>
      <Button key="new" onPress={() => newPage($)}>{S.newPage}</Button>
    </Box>
  )
}

// ------------------------------------------------------------------- register

export const register: Register = (on, options) => {
  const configured = typeof options.serverUrl === 'string' ? options.serverUrl : 'http://127.0.0.1:7777'
  const fallback = options.fallback === 'pixels' || options.fallback === 'braille' ? options.fallback : 'auto'

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'livepad', description: S.commandDescription, argumentHint: S.commandHint })
    const launched = await $.env.get('LIVEPAD_PROJECT')
    if (launched !== undefined && launched !== '') {
      await begin($, configured, fallback === 'auto', e.cwd)
      void $.ui.open({ id: PANE, title: S.paneTitle, rows: INLINE_ROWS })
    }
    return next(e)
  })

  on('command.run', { command: 'livepad' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    const isOpen = (await $.ui.panes()).some((p) => p.id === PANE)
    if (arg === 'close' || (arg === '' && isOpen)) {
      await $.ui.close({ id: PANE })
      stopFeed()
      return { text: S.closed, isTextDisplayOnly: true as const }
    }
    const r = await open($, configured, fallback === 'auto', arg === 'full')
    if (!r.isPlaced) return { text: S.notPlaced(r.reason), isTextDisplayOnly: true as const }
    return { text: S.opened, isTextDisplayOnly: true as const }
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    stopFeed()
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.message', async ($, e) => {
    if (e.requestId !== PANE) return {}
    const data = e.data as { k?: unknown; key?: unknown }
    if (data?.k === 'key' && typeof data.key === 'string' && /^[1-4]$/.test(data.key)) {
      await pick($, Number(data.key))
      return {}
    }
    if (data?.k === 'ink') for (const ink of readInk(data)) await onInk($, ink)
    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const [conn, focus, status, tool, graphics] = await Promise.all([
      $.state.get(connRef),
      $.state.get(focusRef),
      $.state.get(statusRef),
      $.state.get(toolRef),
      $.state.get(graphicsRef),
    ])
    const cols = Math.min(255, Math.max(10, e.props.bodyColumns))
    const bodyRows = Math.max(8, e.props.scroll.bodyRows)

    if (feed?.isRunning !== true) {
      // A reload drops the module's feed; the pane is still open, so follow again.
      $.clock.after(0, () => void begin($, configured, fallback === 'auto'))
    }
    if (conn.value === 'down') {
      return (
        <Box flexDirection="column">
          <Text color="warning">{S.down(feed?.base ?? configured)}</Text>
        </Box>
      )
    }
    const f = focus.value ?? undefined
    if (f === undefined) {
      return (
        <Box flexDirection="column">
          <Text dimColor>{conn.value === 'live' ? S.noSession : S.connecting}</Text>
        </Box>
      )
    }

    const isTerminal = e.surface === 'terminal'
    const wantsPixels = fallback === 'pixels' || (fallback === 'auto' && graphics.value === true && e.viewport?.isFullscreen !== false)
    const kind: Kind = isTerminal ? (wantsPixels ? 'pixels' : 'braille') : e.surface === 'desktop' ? 'pixels' : 'none'
    const st = status.value ?? undefined
    const t = tool.value ?? DEFAULT_TOOL
    const thumbs = kind === 'pixels' ? ((await $.state.get(thumbsRef)).value ?? {}) : {}
    const hasThumbs = st !== undefined && st.options.some((o) => thumbs[o.id] !== undefined)
    const buttonRows = cols >= 76 ? 1 : 2
    const stripRows = hasThumbs ? STRIP_ROWS : 1
    const pageRows = Math.min(255, Math.max(4, bodyRows - 1 - stripRows - 1 - buttonRows))
    const cell = (await $.state.get(cellPixelsRef)).value ?? undefined
    noteBox($, { cols, rows: pageRows, kind }, cell, e.surface)

    return (
      <Box flexDirection="column" width={cols}>
        {header($, e, f, st, conn.value ?? 'connecting', cols)}
        {await page($, e, kind, cols, pageRows, t)}
        {strip($, e, st, thumbs, hasThumbs, cols)}
        {transcript($, e, st, cols)}
        {buttons($, e, t)}
      </Box>
    )
  })
}
