// Every word the desktop app shows: menus, the tray, the connect window and
// the message page. Voice: docs/voice.md (the thing as subject, sentence case,
// "the computer", no ellipsis, errors = problem then the way out).

export const strings = {
  appName: "LivePad",
  // app menu, tray
  menuLivePad: "LivePad",
  pairPhone: "Pair a phone",
  connectOther: "Connect to another computer",
  useThisComputer: "Use this computer",
  popOut: "Pop out",
  popIn: "Pop in",
  clickThrough: "Click-through",
  hideOverlay: "Hide overlay",
  showOverlay: "Show overlay",
  captureUnder: "Capture what is under",
  showWindow: "Show LivePad",
  quit: "Quit LivePad",
  trayTooltip: "LivePad",
  menuEdit: "Edit",
  menuView: "View",
  menuWindow: "Window",
  // window titles
  pairTitle: "Pair a phone",
  connectTitle: "Connect to another computer",
  overlayTitle: "LivePad overlay",
  // connect window
  connectHost: "Host",
  connectHostHint: "Address and port, as on the pairing page: 192.168.1.20:7777",
  connectToken: "Token",
  connectLink: "Pairing link",
  connectLinkHint: "Paste a livepad://pair link to fill both fields",
  connectGo: "Connect",
  connectCancel: "Cancel",
  connectBadLink: "This link is not a LivePad pairing link.",
  connectMissing: "Host and token are both needed.",
  // message page
  starting: "Server starting",
  retry: "Try again",
  portForeign: (port: number) =>
    `Port ${port} is in use by another program. Close that program, or set another "port" in desktop.json, then try again.`,
  serverStopped: (log: string) => `The server stopped while starting. Details are in ${log}.`,
  serverSlow: (log: string) => `The server did not answer within 30 s. Details are in ${log}.`,
  noToken: (path: string) => `The server on this computer has no token at ${path}. Start it once from a terminal, then try again.`,
  remoteDown: (host: string) => `The computer at ${host} is not answering. Check it is awake and on the same Wi-Fi.`,
  bundleMissing: (path: string) => `The bundled server is missing at ${path}. Rebuild the app.`,
} as const;
