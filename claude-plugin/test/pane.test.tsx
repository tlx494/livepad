import { type Engine, expect, mock, test } from 'claude-code/testing'

import { FOCUS, PANE, STATUS, fakeServer, msgs, sse } from './fake'

const ENV = { LIVEPAD_URL: 'http://127.0.0.1:7794', LIVEPAD_PROJECT: 'r3t' }

async function openPane($: Engine) {
  await $.command.run({ command: 'livepad', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 200 } } as Parameters<Engine['command']['run']>[0])
}

test('the command registers at start and opens the pane', async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, ENV)
  const fake = fakeServer(on, [sse(['focus', FOCUS], ['status', STATUS])], { register: false })
  const registered: string[] = []
  on('command.register', (_, e) => {
    registered.push(e.name)
    return { value: { command: e.name } }
  })
  const opened: string[] = []
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/Users/x/r3t', surface: 'terminal', isInteractive: true })
  await clock.settle()
  expect(registered).toEqual(['livepad'])
  // LIVEPAD_PROJECT is set: the launcher started this session, so the pane opens by itself.
  expect(opened).toEqual(['livepad'])
  expect(fake.liveCalls).toBe(1)
})

test('with graphics the page is one keyed Image; without, one Raster', async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, { ...ENV, TERM_PROGRAM: 'iTerm.app' })
  fakeServer(on, [sse(['focus', FOCUS], ['status', STATUS])])
  await openPane($)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal', viewport: { columns: 200, rows: 50, isFullscreen: true } })
  await clock.settle()
  const image = await ui.find({ type: 'Image', key: 'page' })
  expect(image).toBeDefined()
  expect(await ui.find({ type: 'Raster' })).toBeUndefined()
  await ui.unmount()
})

test('braille fallback draws a Raster', { options: { fallback: 'braille' } }, async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, { ...ENV, TERM_PROGRAM: 'iTerm.app' })
  fakeServer(on, [sse(['focus', FOCUS], ['status', STATUS])])
  await openPane($)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  expect(await ui.find({ type: 'Raster', key: 'page' })).toBeDefined()
  expect(await ui.find({ type: 'Image', key: 'page' })).toBeUndefined()
  await ui.unmount()
})

test('auto without a graphics terminal (Apple Terminal, tmux) draws braille', async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, { ...ENV, TERM_PROGRAM: 'Apple_Terminal' })
  fakeServer(on, [sse(['focus', FOCUS], ['status', STATUS])])
  await openPane($)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  expect(await ui.find({ type: 'Raster', key: 'page' })).toBeDefined()
  await ui.unmount()
})

test('a frame event leads to one fetch and one blit; three in a row to at most two', { options: { fallback: 'pixels' } }, async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, ENV)
  const fake = fakeServer(on, [
    sse(['focus', FOCUS], ['status', STATUS]),
    sse(['frame', { sessionId: 's1', pageId: 'p1', rev: 2, live: false }]),
    sse(
      ['frame', { sessionId: 's1', pageId: 'p1', rev: 3, live: true }],
      ['frame', { sessionId: 's1', pageId: 'p1', rev: 4, live: true }],
      ['frame', { sessionId: 's1', pageId: 'p1', rev: 5, live: true }],
    ),
  ])
  await openPane($)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  await clock.settle()
  const frames0 = fake.frames.length
  const blits0 = fake.blits.length
  expect(frames0).toBe(1)
  expect(fake.frames[0]).toContain('/api/local/sessions/s1/pages/p1/frame?w=480&h=400&format=png&live=1')

  await clock.advance(250)
  await clock.settle()
  expect(fake.frames.length - frames0).toBe(1)
  expect(fake.blits.length - blits0).toBe(1)
  expect(fake.blits.at(-1)).toMatchObject({ key: 'page', source: { png: expect.any(String) } })

  const frames1 = fake.frames.length
  await clock.advance(250)
  await clock.settle()
  await clock.settle()
  expect(fake.frames.length - frames1).toBeGreaterThanOrEqual(1)
  expect(fake.frames.length - frames1).toBeLessThanOrEqual(2)
  await ui.unmount()
})

test('pointer down, three moves, up posts stroke.progress then one stroke.add', { options: { fallback: 'pixels' } }, async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, ENV)
  const fake = fakeServer(on, [sse(['focus', FOCUS], ['status', STATUS])])
  await openPane($)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  await clock.settle()
  // 60 by 25 cells, 480 by 400 px, a square page 400 px wide starting 40 px in.
  const at = (x: number, y: number) => ({ x: Math.floor(x), y: Math.floor(y), fine: { x, y } })
  await ui.pointer({ type: 'down', button: 'left', ...at(30, 12.5), in: 'draw' })
  await ui.pointer({ type: 'move', button: 'left', ...at(35, 12.5), in: 'draw' })
  await ui.pointer({ type: 'move', button: 'left', ...at(40, 12.5), in: 'draw' })
  await ui.pointer({ type: 'move', button: 'left', ...at(45, 12.5), in: 'draw' })
  await ui.pointer({ type: 'up', button: 'left', ...at(45, 12.5), in: 'draw' })
  await clock.advance(100)
  const sent = msgs(fake)
  const types = sent.map((m) => m.type)
  expect(types[0]).toBe('stroke.progress')
  expect(types.filter((t) => t === 'stroke.add')).toHaveLength(1)
  expect(types.at(-1)).toBe('stroke.add')
  const add = sent.at(-1) as unknown as { stroke: { id: string; pageId: string; points: { x: number; y: number; p: number }[] } }
  expect(add.stroke.pageId).toBe('p1')
  expect(add.stroke.points.map((p) => [p.x, p.y])).toEqual([[500, 500], [600, 500], [700, 500], [800, 500], [800, 500]])
  expect(add.stroke.points.every((p) => p.p === 0.5)).toBe(true)
  const progressed = sent.filter((m) => m.type === 'stroke.progress').flatMap((m) => m.points as unknown[])
  expect(progressed).toHaveLength(5)
  expect(sent.filter((m) => m.type === 'stroke.progress').every((m) => m.id === add.stroke.id)).toBe(true)
  expect(fake.posts.every((p) => p.clientId === fake.posts[0]?.clientId && p.clientId.startsWith('cc_'))).toBe(true)
  await ui.unmount()
})

test('Examine on: a drag is a lasso', { options: { fallback: 'braille' } }, async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, ENV)
  const fake = fakeServer(on, [sse(['focus', FOCUS], ['status', STATUS])])
  await openPane($)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  await ui.press({ key: 'examine' })
  for (const [type, x, y] of [['down', 20, 5], ['move', 40, 5], ['move', 40, 20], ['up', 20, 20]] as const) {
    await ui.pointer({ type, button: 'left', x, y, in: 'draw' })
  }
  await clock.settle()
  const sel = msgs(fake).find((m) => m.type === 'selection.add') as unknown as { selection: { polygon: unknown[]; pageId: string } }
  expect(sel.selection.pageId).toBe('p1')
  expect(sel.selection.polygon).toHaveLength(4)
  expect(msgs(fake).some((m) => m.type === 'stroke.add')).toBe(false)
  await ui.unmount()
})

test('hotkey 2 posts option.pick for slot 2', { options: { fallback: 'braille' } }, async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, ENV)
  const fake = fakeServer(on, [sse(['focus', FOCUS], ['status', STATUS])])
  await openPane($)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  const button = await ui.find({ type: 'Button', key: 'opt-2' })
  expect(button).toBeDefined()
  await ui.press({ key: 'opt-2' })
  await ui.key({ key: '2', in: 'draw' })
  await clock.settle()
  expect(msgs(fake).filter((m) => m.type === 'option.pick')).toEqual([
    { v: 1, type: 'option.pick', optionId: 'o2' },
    { v: 1, type: 'option.pick', optionId: 'o2' },
  ])
  await ui.unmount()
})

test('buttons post send, undo with the client id, page turns and a new page', { options: { fallback: 'braille' } }, async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, ENV)
  const fake = fakeServer(on, [sse(['focus', FOCUS], ['status', STATUS])])
  await openPane($)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  for (const key of ['send', 'undo', 'next', 'new', 'refine']) await ui.press({ key })
  await clock.settle()
  const sent = msgs(fake)
  expect(sent.map((m) => m.type)).toEqual(['send', 'undo', 'page.select', 'page.add', 'page.select'])
  expect(sent[1]).toMatchObject({ clientId: fake.posts[0]?.clientId })
  expect(sent[2]).toMatchObject({ pageId: 'p2' })
  expect(fake.toasts).toEqual(['Refine needs a picked option.'])
  await ui.unmount()
})

test('Previous from the second page selects the first; Next on the last page sends nothing', { options: { fallback: 'braille' } }, async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, ENV)
  const fake = fakeServer(on, [sse(['focus', { ...FOCUS, pageId: 'p2', pageIndex: 1 }], ['status', STATUS])])
  await openPane($)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  await ui.press({ key: 'next' })
  await ui.press({ key: 'prev' })
  await clock.settle()
  expect(msgs(fake)).toEqual([{ v: 1, type: 'page.select', pageId: 'p1' }])
  expect(fake.toasts).toEqual([])
  await ui.unmount()
})

test('the eraser fetches the page strokes and erases the one the drag crosses', { options: { fallback: 'braille' } }, async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, ENV)
  const fake = fakeServer(on, [sse(['focus', FOCUS], ['status', STATUS])])
  fake.strokes = [
    { id: 'st_cross', pageId: 'p1', width: 4, points: [{ x: 650, y: 300 }, { x: 650, y: 700 }] },
    { id: 'st_far', pageId: 'p1', width: 4, points: [{ x: 100, y: 100 }, { x: 150, y: 120 }] },
    { id: 'st_other', pageId: 'p2', width: 4, points: [{ x: 650, y: 300 }, { x: 650, y: 700 }] },
  ]
  await openPane($)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  await clock.settle()
  await ui.press({ key: 'tool' })
  // braille: 60 by 25 cells, 120 by 100 dots, the square page from dot 10: cells 30..45 are page x 500..800 at y 500
  const at = (x: number, y: number) => ({ x: Math.floor(x), y: Math.floor(y), fine: { x, y } })
  await ui.pointer({ type: 'down', button: 'left', ...at(30, 12.5), in: 'draw' })
  await ui.pointer({ type: 'move', button: 'left', ...at(38, 12.5), in: 'draw' })
  await ui.pointer({ type: 'up', button: 'left', ...at(45, 12.5), in: 'draw' })
  await clock.advance(100)
  expect(fake.strokeCalls).toEqual(['http://127.0.0.1:7794/api/local/sessions/s1/pages/p1/strokes'])
  expect(msgs(fake)).toEqual([{ v: 1, type: 'stroke.erase', ids: ['st_cross'] }])
  expect(fake.toasts).toEqual([])
  await ui.unmount()
})

test('the header, options and transcript read as the voice card writes them', { options: { fallback: 'braille' } }, async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, ENV)
  fakeServer(on, [sse(['focus', FOCUS], ['status', STATUS])])
  await openPane($)
  await clock.settle()
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await clock.settle()
    expect(await ui.find({ type: 'Text', text: /Juggling Woman/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /page 1 of 2/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /GPU warming, 32 s left/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /A\$0\.42 of A\$3\.00/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^longer arm$/ })).toBeDefined()
    await ui.unmount()
  }
})

test('a fresh session with no budget record yet shows no spend (not A$0.00 of A$0.00)', { options: { fallback: 'braille' } }, async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, ENV)
  const fresh = { ...STATUS, budget: { sessionAud: 0, capSessionAud: 0, dayAud: 0, capDayAud: 0, paused: false } }
  fakeServer(on, [sse(['focus', FOCUS], ['status', fresh])])
  await openPane($)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: /page 1 of 2/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /A\$0\.00 of A\$0\.00/ })).toBeUndefined()
  await ui.unmount()
})

test('the server going away shows the one line, and it comes back', { options: { fallback: 'braille' } }, async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, ENV)
  const fake = fakeServer(on, ['down', 'down', sse(['focus', FOCUS], ['status', STATUS])])
  await openPane($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  const line = /LivePad is not answering at http:\/\/127\.0\.0\.1:7794\. Trying again every 3 s\./
  expect(await ui.find({ type: 'Text', text: line })).toBeDefined()
  expect(await ui.findAll({ type: 'Text' })).toHaveLength(1)
  await clock.advance(1000)
  expect(fake.liveCalls).toBe(1)
  await clock.advance(2000)
  expect(fake.liveCalls).toBe(2)
  expect(await ui.find({ type: 'Text', text: line })).toBeDefined()
  await clock.advance(3000)
  await clock.settle()
  expect(fake.liveCalls).toBe(3)
  expect(await ui.find({ type: 'Text', text: line })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Juggling Woman/ })).toBeDefined()
  expect(fake.toasts).toEqual([])
  await ui.unmount()
})

test('a feed that was up and ended comes back at once, with no line', { options: { fallback: 'braille' } }, async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, ENV)
  const fake = fakeServer(on, [sse(['focus', FOCUS], ['status', STATUS]), sse(['focus', FOCUS])])
  await openPane($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  expect(fake.liveCalls).toBe(1)
  await clock.advance(250)
  expect(fake.liveCalls).toBe(2)
  expect(await ui.find({ type: 'Text', text: /not answering/ })).toBeUndefined()
  await ui.unmount()
})

test('auto: a terminal that draws the picture as its alt turns to braille', async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, { ...ENV, TERM_PROGRAM: 'iTerm.app' })
  const fake = fakeServer(on, [sse(['focus', FOCUS], ['status', STATUS])])
  fake.blitAnswer = { deny: 'the Image draws its alt there' }
  await openPane($)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal', viewport: { columns: 200, rows: 50, isFullscreen: true } })
  await clock.settle()
  await clock.settle()
  expect(fake.frames[0]).toContain('format=png')
  expect(await ui.find({ type: 'Raster', key: 'page' })).toBeDefined()
  await clock.settle()
  expect(fake.frames.some((u) => u.includes('format=rgba'))).toBe(true)
  await ui.unmount()
})
