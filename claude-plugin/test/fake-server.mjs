#!/usr/bin/env node
// A small stand-in for the LivePad server's local API (review section 3), for
// running the pane in a real Claude Code session before the real routes are
// registered. One session, pages, strokes, ink in progress; frames drawn here
// (round-capped lines on white paper, transparent outside the page) as PNG or
// raw RGBA. Not the real renderer: builder Z reruns the check on the server.
//
//   node fake-server.mjs [port]      (default 7794, loopback only)
//
// Seed and draw over HTTP like any client: POST /api/local/sessions/s1/ops.
import http from 'node:http'
import zlib from 'node:zlib'

const port = Number(process.argv[2] ?? 7794)
const S = {
  id: 's1',
  title: 'Fake session',
  project: process.env.LIVEPAD_PROJECT ?? 'r3t',
  rev: 1,
  pages: [{ id: 'p1', aspect: 0.75 }],
  currentPageId: 'p1',
  strokes: [],
  live: new Map(), // id -> { stroke, at }
  undo: new Map(), // clientId -> stroke ids
  picked: null,
}
const subs = new Set()

const status = () => ({
  gpu: 'cold',
  budget: { sessionAud: 0, capSessionAud: 3, dayAud: 0, capDayAud: 8, paused: false },
  transcript: { text: '', final: true },
  options: [],
  clients: { phone: 0, web: 0 },
  speechAvailable: false,
})
const focus = () => {
  const i = S.pages.findIndex((p) => p.id === S.currentPageId)
  return { sessionId: S.id, title: S.title, project: S.project, pageId: S.currentPageId, pageIndex: i, pageCount: S.pages.length, aspect: S.pages[i].aspect }
}

let frameTimer = null
let frameLive = false
function emitFrame(live) {
  frameLive = frameLive || live
  if (frameTimer) return
  frameTimer = setTimeout(() => {
    frameTimer = null
    const data = { sessionId: S.id, pageId: S.currentPageId, rev: S.rev, live: frameLive }
    frameLive = false
    for (const send of subs) send('frame', data)
  }, 33)
}
const emit = (event, data) => {
  for (const send of subs) send(event, data)
}

// ------------------------------------------------------------------ drawing

function render(w, h, live) {
  const page = S.pages.find((p) => p.id === S.currentPageId)
  const pageH = 1000 / page.aspect
  const scale = Math.min(w / 1000, h / pageH)
  const pw = Math.round(1000 * scale)
  const ph = Math.round(pageH * scale)
  const ox = Math.floor((w - pw) / 2)
  const oy = Math.floor((h - ph) / 2)
  const px = new Uint8Array(w * h * 4)
  for (let y = oy; y < oy + ph; y++) for (let x = ox; x < ox + pw; x++) px.set([255, 255, 255, 255], (y * w + x) * 4)
  const strokes = S.strokes.filter((s) => s.pageId === page.id)
  if (live) for (const { stroke } of S.live.values()) if (stroke.pageId === page.id) strokes.push(stroke)
  for (const s of strokes) {
    const r = Math.max(0.6, (s.width * scale) / 2)
    const [cr, cg, cb] = [1, 3, 5].map((i) => parseInt(s.color.slice(i, i + 2), 16))
    const dot = (cx, cy) => {
      for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++)
        for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
          if (x < ox || y < oy || x >= ox + pw || y >= oy + ph) continue
          if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r) px.set([cr, cg, cb, 255], (y * w + x) * 4)
        }
    }
    const pts = s.points.map((p) => [ox + p.x * scale, oy + p.y * scale])
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i]
      const [x0, y0] = pts[Math.max(0, i - 1)]
      const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / Math.max(0.5, r / 2)))
      for (let k = 0; k <= n; k++) dot(x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n)
    }
  }
  return { px, page: { x: ox, y: oy, w: pw, h: ph } }
}

const CRC = new Int32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})
function crc32(buf) {
  let c = -1
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
function png(px, w, h) {
  const raw = Buffer.alloc((w * 4 + 1) * h)
  for (let y = 0; y < h; y++) Buffer.from(px.buffer, y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1)
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

// ------------------------------------------------------------------- ops

function apply(clientId, m) {
  switch (m?.type) {
    case 'stroke.add':
      S.strokes.push(m.stroke)
      S.live.delete(m.stroke.id)
      S.undo.set(clientId, [...(S.undo.get(clientId) ?? []), m.stroke.id])
      S.rev++
      emitFrame(false)
      return true
    case 'stroke.progress': {
      const held = S.live.get(m.id)
      const stroke = held?.stroke ?? { id: m.id, pageId: m.pageId, tool: m.tool, color: m.color, width: m.width, points: [] }
      stroke.points.push(...m.points)
      S.live.set(m.id, { stroke, at: Date.now() })
      emitFrame(true)
      return true
    }
    case 'stroke.erase':
      S.strokes = S.strokes.filter((s) => !m.ids.includes(s.id))
      S.rev++
      emitFrame(false)
      return true
    case 'undo': {
      const ids = S.undo.get(clientId) ?? []
      const last = ids.pop()
      if (last) S.strokes = S.strokes.filter((s) => s.id !== last)
      S.rev++
      emitFrame(false)
      return true
    }
    case 'page.add':
      S.pages.push({ id: m.page.id, aspect: m.page.aspect })
      S.rev++
      emit('focus', focus())
      return true
    case 'page.select':
      if (!S.pages.some((p) => p.id === m.pageId)) return false
      S.currentPageId = m.pageId
      S.rev++
      emit('focus', focus())
      emitFrame(false)
      return true
    case 'send':
    case 'option.pick':
    case 'option.refine':
    case 'selection.add':
      S.rev++
      return true
    default:
      return false
  }
}

setInterval(() => {
  const now = Date.now()
  for (const [id, v] of S.live) if (now - v.at > 5000) S.live.delete(id)
}, 1000)

// ------------------------------------------------------------------ routes

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const host = (req.headers.host ?? '').split(':')[0]
  if (req.headers['x-livepad-local'] !== '1' || !['127.0.0.1', 'localhost'].includes(host) || req.headers.origin) {
    res.writeHead(403).end()
    return
  }
  const parts = url.pathname.split('/').filter(Boolean)
  if (url.pathname === '/api/local/live') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    send('focus', focus())
    send('status', status())
    subs.add(send)
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000)
    req.on('close', () => {
      subs.delete(send)
      clearInterval(ping)
    })
    return
  }
  if (parts[2] === 'sessions' && parts[4] === 'pages' && parts[6] === 'frame' && req.method === 'GET') {
    const w = Math.max(16, Math.min(2048, Number(url.searchParams.get('w') ?? 320)))
    const h = Math.max(16, Math.min(2048, Number(url.searchParams.get('h') ?? 240)))
    const { px, page } = render(w, h, url.searchParams.get('live') === '1')
    const body = url.searchParams.get('format') === 'rgba' ? Buffer.from(px.buffer) : png(px, w, h)
    res.writeHead(200, { 'content-type': url.searchParams.get('format') === 'rgba' ? 'application/octet-stream' : 'image/png', 'x-livepad-rev': String(S.rev), 'x-livepad-page': JSON.stringify(page) })
    res.end(body)
    return
  }
  if (parts[2] === 'sessions' && parts[4] === 'pages' && parts[6] === 'strokes' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ strokes: S.strokes.filter((s) => s.pageId === parts[5]) }))
    return
  }
  if (parts[2] === 'sessions' && parts[4] === 'ops' && req.method === 'POST') {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      let applied = 0
      let skipped = 0
      try {
        const { clientId, msgs } = JSON.parse(body)
        for (const m of msgs) if (apply(clientId, m)) applied++
        else skipped++
      } catch {
        skipped++
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ applied, skipped, rev: S.rev }))
    })
    return
  }
  res.writeHead(404).end()
})
server.listen(port, '127.0.0.1', () => console.log(`fake LivePad local API on 127.0.0.1:${port}`))
