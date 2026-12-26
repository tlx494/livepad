// The desktop app's side of the seam. Builder D's preload exposes
// window.livepadHost with the LivepadHost shape; this wrapper only checks the
// version and fills any capability the preload leaves out with false, so a
// newer client on an older app draws no control the app cannot honour.

import { NO_CAPS, type LivepadHost } from "./host.js";

export function electronHost(provided: LivepadHost): LivepadHost {
  if (provided.v !== 1) {
    console.warn(`livepadHost v${String(provided.v)} is not v1; treating its capabilities as absent`);
  }
  const caps = provided.v === 1 ? { ...NO_CAPS, ...provided.caps } : { ...NO_CAPS };
  return {
    v: 1,
    kind: provided.kind ?? "electron",
    caps,
    popOut: (o) => provided.popOut(o),
    popIn: () => provided.popIn(),
    state: () => provided.state(),
    onState: (fn) => provided.onState(fn),
    setClickThrough: (on) => provided.setClickThrough(on),
    setWindowOpacity: (v) => provided.setWindowOpacity(Math.min(1, Math.max(0.2, v))),
    setSize: (o) => provided.setSize(o),
    captureUnder: (r) => provided.captureUnder(r),
    clickThroughShortcut: provided.clickThroughShortcut,
    // only the light app has these; left out, the client does without
    get frame() {
      return provided.frame;
    },
    onFrame: provided.onFrame,
    setLook: provided.setLook,
    ready: provided.ready,
    setFlight: provided.setFlight,
  };
}
