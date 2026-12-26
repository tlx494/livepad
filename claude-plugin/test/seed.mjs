#!/usr/bin/env node
// Draws a house under a sun into the focus session of a LivePad server, as
// another client would, so the pane has something to show.
//
//   node seed.mjs <base url> [project] [--ws <token>] [--extra]
//
// Without --ws the strokes go through the local API's ops route with their own
// clientId; with --ws they go over the WebSocket as a web client (Node 22's
// WebSocket, or the `ws` package from the server's node_modules). --extra adds
// one diagonal stroke only, for the "the pane changed" check.
const args = process.argv.slice(2)
const base = (args[0] ?? 'http://127.0.0.1:7794').replace(/\/+$/, '')
const project = args[1] && !args[1].startsWith('--') ? args[1] : 'r3t'
const wsAt = args.indexOf('--ws')
const token = wsAt >= 0 ? args[wsAt + 1] : undefined
const extraOnly = args.includes('--extra')
const LOCAL = { 'X-LivePad-Local': '1' }

async function focus() {
  const ac = new AbortController()
  const res = await fetch(`${base}/api/local/live?project=${encodeURIComponent(project)}`, { headers: LOCAL, signal: ac.signal })
  const reader = res.body.getReader()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) throw new Error('feed ended before focus')
    buf += new TextDecoder().decode(value)
    const m = /event: focus\ndata: (.*)\n\n/.exec(buf)
    if (m) {
      ac.abort()
      return JSON.parse(m[1])
    }
  }
}

const id = () => `st_${Math.random().toString(36).slice(2, 10)}`
function stroke(pageId, pts, t0) {
  return { id: id(), pageId, tool: 'pen', color: '#1C1C1E', width: 9, points: pts.map(([x, y], i) => ({ x, y, p: 0.6, t: t0 + i * 8 })) }
}
function line(a, b, n = 24) {
  return Array.from({ length: n + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n])
}
function circle(cx, cy, r, n = 64) {
  return Array.from({ length: n + 1 }, (_, i) => [cx + r * Math.cos((i / n) * 2 * Math.PI), cy + r * Math.sin((i / n) * 2 * Math.PI)])
}

export function house(pageId, aspect, t0 = Date.now()) {
  const H = 1000 / aspect
  const g = H * 0.85
  return [
    stroke(pageId, [...line([200, g], [800, g]), ...line([800, g], [800, g - 400]), ...line([800, g - 400], [200, g - 400]), ...line([200, g - 400], [200, g])], t0),
    stroke(pageId, [...line([150, g - 380], [500, g - 700]), ...line([500, g - 700], [850, g - 380])], t0 + 1000),
    stroke(pageId, [...line([440, g], [440, g - 200]), ...line([440, g - 200], [560, g - 200]), ...line([560, g - 200], [560, g])], t0 + 2000),
    stroke(pageId, circle(820, H * 0.12, 70), t0 + 3000),
  ]
}

async function loadWs() {
  // Node 20 has no global WebSocket: borrow the server's `ws` package.
  const { createRequire } = await import('node:module')
  const require = createRequire(new URL('../../server/package.json', import.meta.url))
  return require('ws')
}

const f = await focus()
const strokes = extraOnly ? [stroke(f.pageId, line([120, 120], [880, (1000 / f.aspect) * 0.9]), Date.now())] : house(f.pageId, f.aspect)
const msgs = strokes.map((s) => ({ v: 1, type: 'stroke.add', stroke: s }))
if (token === undefined) {
  const res = await fetch(`${base}/api/local/sessions/${encodeURIComponent(f.sessionId)}/ops`, {
    method: 'POST',
    headers: { ...LOCAL, 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: 'seed-client', msgs }),
  })
  console.log(JSON.stringify({ session: f.sessionId, page: f.pageId, via: 'ops', answer: await res.json() }))
} else {
  const WS = globalThis.WebSocket ?? (await loadWs())
  const ws = new WS(`${base.replace(/^http/, 'ws')}/ws?token=${encodeURIComponent(token)}`)
  await new Promise((ok, fail) => {
    ws.onopen = ok
    ws.onerror = fail
  })
  ws.send(JSON.stringify({ v: 1, type: 'hello', role: 'web', clientId: 'seed-ws', sessionId: f.sessionId, clientMono: 0 }))
  await new Promise((r) => setTimeout(r, 300))
  for (const m of msgs) ws.send(JSON.stringify(m))
  await new Promise((r) => setTimeout(r, 300))
  ws.close()
  console.log(JSON.stringify({ session: f.sessionId, page: f.pageId, via: 'ws', strokes: msgs.length }))
}
