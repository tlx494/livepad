// Every word the pane shows, to docs/voice.md: the thing on screen is the
// subject, present tense, figures over words, no ellipsis or exclamation.

import { aud, duration } from './format'

export const S = {
  paneTitle: 'LivePad',
  commandDescription: 'Show the live LivePad page in a pane',
  commandHint: '[full | close]',
  opened: 'LivePad pane open.',
  closed: 'LivePad pane closed.',
  notPlaced: (reason: string) => `LivePad pane waits for room: ${reason}`,

  connecting: 'Connecting',
  down: (url: string) => `LivePad is not answering at ${url}. Trying again every 3 s.`,
  noSession: 'No session yet. Draw on the phone to start.',
  noFrame: 'Page loading',

  page: (i: number, n: number) => `page ${i} of ${n}`,
  untitled: 'Untitled',
  gpuCold: 'GPU cold',
  gpuReady: 'GPU ready',
  gpuWarming: 'GPU warming',
  gpuLeft: (ms: number) => `GPU warming, ${duration(ms)} left`,
  spend: (used: number, cap: number) => `${aud(used)} of ${aud(cap)}`,
  livePaused: (cap: number) => `Live paused at the ${aud(cap)} session cap.`,
  phone: 'phone',

  optionsEmpty: 'Options land here about 3 s after you lift the pen.',
  option: (n: number) => `Option ${n}`,
  optionUnder: (n: number) => `Option ${n}, under your drawing`,
  optionFailed: (n: number) => `Option ${n} failed`,

  transcriptEmpty: 'Words said while you draw show here.',

  send: 'Send',
  refine: 'Refine',
  examine: 'Examine',
  undo: 'Undo',
  pen: 'Pen',
  eraser: 'Eraser',
  previous: 'Previous',
  next: 'Next',
  newPage: 'New page',

  refineNeedsPick: 'Refine needs a picked option.',
  eraserNeedsServer: 'Eraser needs a newer LivePad server. Pen is back on.',
  pagesNeedServer: 'Previous and Next need a newer LivePad server.',
  sent: 'Sent to Claude.',
  pageAlt: 'The LivePad page. This terminal shows no pictures.',
} as const
