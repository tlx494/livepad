#!/usr/bin/env node
// The pane's drawing loop, timed: post a `stroke.progress` the way the pane
// does, then wait for the `frame` event and the fetched frame that shows it.
// The fetched frame is raw RGBA, and the run counts it only when the pixel
// under the new point is ink. Prints each run, the median and the 95th
// percentile; gate 150 ms median.
//
//   node loop-time.mjs <base url> [project] [runs=20] [w=320] [h=200]
const args = process.argv.slice(2)
const base = (args[0] ?? 'http://127.0.0.1:7794').replace(/\/+$/, '')
const project = args[1] ?? 'r3t'
const runs = Number(args[2] ?? 20)
const W = Number(args[3] ?? 320)
const H = Number(args[4] ?? 200)
const LOCAL = { 'X-LivePad-Local': '1' }

const ac = new AbortController()
const res = await fetch(`${base}/api/local/live?project=${encodeURIComponent(project)}`, { headers: LOCAL, signal: ac.signal })
const reader = res.body.getReader()
let buf = ''
let focus
const waiters = []
;(async () => {
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return
      buf += new TextDecoder().decode(value)
      let i
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i)
        buf = buf.slice(i + 2)
        const ev = /event: (\w+)/.exec(block)?.[1]
        const data = /data: (.*)/.exec(block)?.[1]
        if (!ev || !data) continue
        const d = JSON.parse(data)
        if (ev === 'focus') focus = d
        if (ev === 'frame') for (const w of waiters.splice(0)) w(d)
      }
    }
  } catch {}
})()
while (!focus) await new Promise((r) => setTimeout(r, 20))

const pageH = 1000 / focus.aspect
const scale = Math.min(W / 1000, H / pageH)
const ox = Math.floor((W - Math.round(1000 * scale)) / 2)
const oy = Math.floor((H - Math.round(pageH * scale)) / 2)
const isInk = (px, x, y) => {
  const i = (Math.round(oy + y * scale) * W + Math.round(ox + x * scale)) * 4
  return px[i + 3] > 128 && px[i] + px[i + 1] + px[i + 2] < 300
}

const times = []
for (let r = 0; r < runs; r++) {
  const x = 100 + r * 40
  const y = 100 + (r % 5) * 120
  const id = `st_loop${r}${Math.random().toString(36).slice(2, 6)}`
  const frame = new Promise((ok) => waiters.push(ok))
  const t0 = performance.now()
  await fetch(`${base}/api/local/sessions/${encodeURIComponent(focus.sessionId)}/ops`, {
    method: 'POST',
    headers: { ...LOCAL, 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: 'loop-timer', msgs: [{ v: 1, type: 'stroke.progress', id, pageId: focus.pageId, tool: 'pen', color: '#1C1C1E', width: 12, points: [{ x, y, p: 0.5, t: Date.now() }, { x: x + 2, y: y + 2, p: 0.5, t: Date.now() }] }] }),
  })
  let seen = false
  let tries = 0
  while (!seen && tries++ < 10) {
    const ev = await Promise.race([frame, new Promise((r) => setTimeout(() => r(undefined), 1000))])
    const fr = await fetch(`${base}/api/local/sessions/${encodeURIComponent(focus.sessionId)}/pages/${encodeURIComponent(focus.pageId)}/frame?w=${W}&h=${H}&format=rgba&live=1`, { headers: LOCAL })
    const px = new Uint8Array(await fr.arrayBuffer())
    seen = isInk(px, x + 1, y + 1)
    if (!seen && ev !== undefined) await new Promise((r) => setTimeout(r, 5))
  }
  const ms = performance.now() - t0
  times.push(seen ? ms : Infinity)
  console.log(`run ${r + 1}: ${seen ? ms.toFixed(1) + ' ms' : 'not seen'}`)
  await new Promise((r) => setTimeout(r, 60))
}
ac.abort()
const sorted = [...times].sort((a, b) => a - b)
const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
console.log(JSON.stringify({ runs, w: W, h: H, medianMs: Number(q(0.5).toFixed(1)), p95Ms: Number(q(0.95).toFixed(1)), maxMs: Number(sorted.at(-1).toFixed(1)) }))
process.exit(0)
