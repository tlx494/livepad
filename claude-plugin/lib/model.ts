// What the server's live feed says (review section 3), read defensively: a
// field the server renames or leaves out falls back instead of failing.

import type { LivepadFocus, LivepadOption, LivepadStatus } from '../types/index'

export type Focus = LivepadFocus
export type OptionInfo = LivepadOption
export type Status = LivepadStatus

export type FrameEvent = { sessionId: string; pageId: string; rev: number; live: boolean }

type Obj = Record<string, unknown>

const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d)
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const obj = (v: unknown): Obj | undefined =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined

export function readFocus(d: Obj): Focus | undefined {
  const sessionId = str(d.sessionId)
  const pageId = str(d.pageId)
  if (sessionId === '' || pageId === '') return undefined
  const f: Focus = {
    sessionId,
    title: str(d.title),
    pageId,
    pageIndex: num(d.pageIndex),
    pageCount: Math.max(1, num(d.pageCount, 1)),
    aspect: num(d.aspect, 0.75) > 0 ? num(d.aspect, 0.75) : 0.75,
  }
  const project = str(d.project)
  if (project !== '') f.project = project
  const ids = Array.isArray(d.pageIds)
    ? d.pageIds
    : Array.isArray(d.pages)
      ? d.pages.map((p) => (typeof p === 'string' ? p : str(obj(p)?.id)))
      : undefined
  if (ids !== undefined) {
    const clean = ids.filter((x): x is string => typeof x === 'string' && x !== '')
    if (clean.length > 0) f.pageIds = clean
  }
  return f
}

export function readStatus(d: Obj): Status {
  const s: Status = { gpu: str(d.gpu, 'cold'), options: [] }
  if (typeof d.gpuEtaMs === 'number') s.gpuEtaMs = d.gpuEtaMs
  const b = obj(d.budget)
  if (b !== undefined) {
    s.budget = {
      sessionAud: num(b.sessionAud),
      capSessionAud: num(b.capSessionAud),
      dayAud: num(b.dayAud),
      capDayAud: num(b.capDayAud),
      paused: b.paused === true,
    }
  }
  const t = obj(d.transcript)
  if (t !== undefined) s.transcript = { text: str(t.text), final: t.final !== false }
  if (Array.isArray(d.options)) {
    for (const raw of d.options) {
      const o = obj(raw)
      if (o === undefined) continue
      const id = str(o.id)
      if (id === '') continue
      const info: OptionInfo = { slot: num(o.slot), id, state: str(o.state, str(o.status, 'pending')), picked: o.picked === true }
      const image = str(o.image)
      if (image !== '') info.image = image
      s.options.push(info)
    }
    s.options.sort((a, z) => a.slot - z.slot)
  }
  const c = obj(d.clients)
  if (c !== undefined) s.clients = { phone: num(c.phone), web: num(c.web) }
  if (typeof d.speechAvailable === 'boolean') s.speechAvailable = d.speechAvailable
  if (d.sent !== undefined) s.sent = d.sent
  return s
}

export function readFrame(d: Obj): FrameEvent | undefined {
  const sessionId = str(d.sessionId)
  if (sessionId === '') return undefined
  return { sessionId, pageId: str(d.pageId), rev: num(d.rev), live: d.live === true }
}

/** The option shown in strip position `n` (1 to 4): slots in order. */
export function optionAt(status: Status | null | undefined, n: number): OptionInfo | undefined {
  return status?.options[n - 1]
}
