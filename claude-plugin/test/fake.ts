// A LivePad server made of test hooks: each `$.http` call the plugin makes is
// answered here from canned bodies, and what it posts and blits is recorded.
import type { On } from 'claude-code'

export const BASE = 'http://127.0.0.1:7794'

export const PANE_PROPS = {
  title: 'LivePad',
  isFocused: false,
  bodyColumns: 60,
  placement: 'dock',
  scroll: { offset: 0, bodyRows: 30 },
  view: {},
} as const

export const PANE = { plugin: 'livepad', component: 'Pane', requestId: 'livepad', props: PANE_PROPS } as const

export const FOCUS = { sessionId: 's1', title: 'Juggling Woman', project: 'r3t', pageId: 'p1', pageIndex: 0, pageCount: 2, aspect: 1, pageIds: ['p1', 'p2'] }

export const STATUS = {
  gpu: 'warming',
  gpuEtaMs: 32000,
  budget: { sessionAud: 0.42, capSessionAud: 3, dayAud: 1.1, capDayAud: 8, paused: false },
  transcript: { text: 'longer arm', final: false },
  options: [
    { slot: 0, id: 'o1', state: 'ready', picked: false },
    { slot: 1, id: 'o2', state: 'ready', picked: false },
    { slot: 2, id: 'o3', state: 'pending', picked: false },
  ],
  clients: { phone: 1, web: 0 },
  speechAvailable: true,
}

export function sse(...events: [string, unknown][]): string {
  return events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')
}

export type Fake = {
  /** bodies of /api/local/live, one per connection; past the end the server refuses */
  live: (string | 'down')[]
  liveCalls: number
  frames: string[]
  posts: { clientId: string; msgs: { type: string; [k: string]: unknown }[] }[]
  blits: { key: string; source?: unknown; cells?: string }[]
  toasts: string[]
  /** what the frame route answers (text: the kit hands text through as UTF-8 bytes) */
  frameBody: (url: string) => string
  /** what a blit answers: {} taken, or { deny } */
  blitAnswer: { deny?: string }
  /** stored strokes the strokes route answers with; undefined: the route is missing (an older server, 404) */
  strokes?: { id: string; pageId: string; width: number; points: { x: number; y: number }[] }[]
  strokeCalls: string[]
}

export function fakeServer(on: On, live: (string | 'down')[], opts: { register?: boolean } = {}): Fake {
  const fake: Fake = { live, liveCalls: 0, frames: [], posts: [], blits: [], toasts: [], frameBody: () => 'PNG-BYTES', blitAnswer: {}, strokeCalls: [] }
  const ok = (status: number, headers: Record<string, string>, text: string) => ({ value: { status, ok: status < 300, headers, text } })
  on('http.fetch', (_, e) => {
    const url = e.url
    if (url.startsWith(`${BASE}/api/local/live`)) {
      const body = fake.live[fake.liveCalls++]
      if (body === undefined || body === 'down') return { deny: 'connection refused' }
      return ok(200, { 'content-type': 'text/event-stream' }, body)
    }
    if (url.includes('/frame?')) {
      fake.frames.push(url)
      return ok(200, { 'x-livepad-rev': String(fake.frames.length) }, fake.frameBody(url))
    }
    if (url.endsWith('/strokes')) {
      fake.strokeCalls.push(url)
      if (fake.strokes === undefined) return ok(404, {}, '')
      const pageId = url.split('/pages/')[1]?.split('/')[0]
      return ok(200, { 'content-type': 'application/json' }, JSON.stringify({ strokes: fake.strokes.filter((s) => s.pageId === pageId) }))
    }
    if (url.endsWith('/ops')) {
      const body = typeof e.init?.body === 'string' ? e.init.body : '{}'
      fake.posts.push(JSON.parse(body))
      return ok(200, {}, '{"applied":1,"rev":9}')
    }
    return ok(404, {}, '')
  })
  on('ui.blit', (_, e) => {
    fake.blits.push(e as Fake['blits'][number])
    return { value: fake.blitAnswer }
  })
  if (opts.register !== false) on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.toast', (_, e) => {
    fake.toasts.push(e.text)
    return { value: undefined }
  })
  if (opts.register !== false) on('command.register', () => ({ value: { command: 'livepad' } }))
  return fake
}

export const msgs = (fake: Fake) => fake.posts.flatMap((p) => p.msgs)
