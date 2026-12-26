// The pane's state contract: values the host holds for the session, so a hot
// reload keeps what the pane draws from. Self-contained: no imports.

/** The focus session and page, as the server's live feed says. */
export type LivepadFocus = {
  sessionId: string
  title: string
  project?: string
  pageId: string
  pageIndex: number
  pageCount: number
  aspect: number
  /** page ids in order, when the server sends them (Previous and Next need them) */
  pageIds?: string[]
}

export type LivepadOption = {
  slot: number
  id: string
  image?: string
  state: string
  picked: boolean
}

export type LivepadStatus = {
  gpu: string
  gpuEtaMs?: number
  budget?: { sessionAud: number; capSessionAud: number; dayAud?: number; capDayAud?: number; paused?: boolean }
  transcript?: { text: string; final: boolean }
  options: LivepadOption[]
  clients?: { phone: number; web: number }
  speechAvailable?: boolean
  sent?: unknown
}

export type LivepadConn = 'connecting' | 'live' | 'down'

export type LivepadTool = { pen: 'pen' | 'eraser'; examine: boolean }

/** The last frame shown, written now and then so a reload has a picture at once. */
export type LivepadFrame = {
  kind: 'png' | 'cells'
  data: string
  cols: number
  rows: number
  w: number
  h: number
  rev: number
}

declare module 'claude-code' {
  interface PluginState {
    livepad: {
      conn: LivepadConn
      focus: LivepadFocus | null
      status: LivepadStatus | null
      tool: LivepadTool
      frame: LivepadFrame | null
      thumbs: Record<string, string>
      clientId: string
      graphics: boolean
    }
  }
}
