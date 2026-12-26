// Server-sent events, parsed piece by piece: a piece may end mid-line, and a
// comment line (": ping") is skipped. Pure.

export type SseEvent = { event: string; data: string }

export class SseParser {
  private buf = ''
  private event = ''
  private data: string[] = []

  /** Feeds one piece of the body; returns the events it completed. */
  push(piece: string): SseEvent[] {
    this.buf += piece
    const out: SseEvent[] = []
    for (;;) {
      const nl = this.buf.search(/\r\n|\n|\r/)
      if (nl < 0) break
      const line = this.buf.slice(0, nl)
      const eol = this.buf.startsWith('\r\n', nl) ? 2 : 1
      this.buf = this.buf.slice(nl + eol)
      if (line === '') {
        if (this.data.length > 0) out.push({ event: this.event || 'message', data: this.data.join('\n') })
        this.event = ''
        this.data = []
        continue
      }
      if (line.startsWith(':')) continue
      const colon = line.indexOf(':')
      const field = colon < 0 ? line : line.slice(0, colon)
      let value = colon < 0 ? '' : line.slice(colon + 1)
      if (value.startsWith(' ')) value = value.slice(1)
      if (field === 'event') this.event = value
      else if (field === 'data') this.data.push(value)
    }
    return out
  }
}

/** Parses an event's JSON data; undefined when it is not an object. */
export function parseData(e: SseEvent): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(e.data)
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}
