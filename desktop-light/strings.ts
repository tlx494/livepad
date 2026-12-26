// Every word the light desktop app shows: the Electron app's table plus the
// lines only this shell needs. scripts/gen-strings.mjs turns it into the JSON
// the Rust side reads. Voice: docs/voice.md.
import { strings as shared } from "../desktop/src/main/strings.js";

export const strings = {
  ...shared,
  // this build carries no server and none answers
  noServer: (port: number) => `The server on this computer is not running. Start it, or set another "port" than ${port} in desktop.json, then try again.`,
  // the app's own server
  portsTaken: (from: number, to: number) => `Every port from ${from} to ${to} is in use by other programs. Close one of them, then try again.`,
  bundleMissing: (path: string) => `A part of LivePad is missing at ${path}. Download LivePad again from danielodea.com/livepad.`,
  // connect window: the other computer shows six digits, never its key
  connectToken: "Code",
  connectCodeHint: "The six digits LivePad shows there under Pair a phone",
  connectMissing: "Host and code are both needed.",
  connectWrongCode: "That is not the code the computer shows now.",
  connectWait: (s: string) => `Too many tries. Wait ${s} s for a new code.`,
  connectAway: "The computer is not answering.",
  licences: "Open source licences",
  // View menu (the system names the rest)
  zoomReset: "Actual size",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  fullscreen: "Full screen",
} as const;
