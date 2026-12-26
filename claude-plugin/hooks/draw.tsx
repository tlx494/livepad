// The drawing region over the page: takes the pointer (sub-cell positions where
// the terminal reports pixels, cell centres otherwise) and hands the hooks
// module the whole drag so far on every change, plus digit keys 1 to 4.
// A post can replace one not yet delivered, so each carries the last two drags
// whole and the hooks module applies them by number.

import type { ClientModule, ClientPointerEvent } from 'claude-code'

type Props = { mode?: string }
type Drag = { n: number; pts: number[][]; done: boolean }
type State = { isListening: true }

const MAX_POINTS = 1500

const stamp = (): number => (typeof Date !== 'undefined' ? Date.now() : 0)

const Draw: ClientModule<Props, State> = (_props, surface) => {
  const { Box } = surface.elements
  if (surface.state === undefined) {
    const drags: Drag[] = []
    let n = 0
    let isDown = false
    const send = () => surface.post({ k: 'ink', strokes: drags.map((d) => ({ n: d.n, pts: d.pts, done: d.done })) })
    const at = (e: ClientPointerEvent): number[] => [e.fine?.x ?? e.x + 0.5, e.fine?.y ?? e.y + 0.5, stamp()]
    surface.onPointer((e) => {
      if (e.type === 'down' && (e.button === undefined || e.button === 'left')) {
        isDown = true
        n += 1
        drags.push({ n, pts: [at(e)], done: false })
        while (drags.length > 2) drags.shift()
        send()
      } else if (e.type === 'move' && isDown) {
        const d = drags[drags.length - 1]
        if (d !== undefined && d.pts.length < MAX_POINTS) {
          d.pts.push(at(e))
          send()
        }
      } else if (e.type === 'up' && isDown) {
        isDown = false
        const d = drags[drags.length - 1]
        if (d !== undefined) {
          if (d.pts.length < MAX_POINTS) d.pts.push(at(e))
          d.done = true
          send()
        }
      }
    })
    surface.onKey((e) => {
      if (/^[1-4]$/.test(e.key)) surface.post({ k: 'key', key: e.key })
    })
    surface.setState({ isListening: true })
  }
  return <Box width={surface.columns} height={surface.rows} />
}

export default Draw
