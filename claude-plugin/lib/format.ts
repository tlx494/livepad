// Numbers as docs/voice.md writes them. Pure.

/** Money: A$ with two decimals. */
export function aud(v: number): string {
  return `A$${(Number.isFinite(v) ? v : 0).toFixed(2)}`
}

/** Under a minute `32 s`, longer `m:ss`. */
export function duration(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  if (s < 60) return `${s} s`
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** One line, its last `max` columns kept (the newest words of a transcript). */
export function cut(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim()
  if (max <= 0) return ''
  if (one.length <= max) return one
  return one.slice(Math.max(0, one.length - max))
}
