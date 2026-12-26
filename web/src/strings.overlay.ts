// Strings of the overlay view, pop out and pop in, worded to docs/voice.md:
// the thing on screen is the subject, labels 1 to 3 words, statuses 3 to 8,
// errors say the problem then the way out. The paired machine is "the computer".
export const overlayStrings = {
  barLabel: "Page controls",
  colour: "Colour",
  colourN: (n: number) => `Colour ${n}`,
  width: "Width",
  option: (n: number) => `Option ${n}`,
  optionUnder: (n: number) => `Option ${n}, under your drawing`,
  more: "More",

  // window controls (only those the host supports are drawn)
  seeThrough: "See-through",
  tintValue: (pct: number) => `Paper ${pct} %`,
  opacityValue: (pct: number) => `Whole window ${pct} %`,
  clickThrough: "Click-through",
  clickThroughOn: "Click-through on",
  clickThroughBack: (shortcut: string) => `Click here or press ${shortcut} to stop.`,
  clickThroughBackNoKey: "Click here to stop.",
  showCapture: "Show the capture",
  captureLabel: "Capture what is under it",
  captureRefused: "Capture refused. Allow screen recording for LivePad.",
  sentWithout: {
    refused: "Sent without the picture under the page. Allow screen recording for LivePad.",
    failed: "Sent without the picture under the page. It did not reach the computer.",
    late: "Sent without the picture under the page. It took longer than 6 s.",
  },
  capturing: "Taking the picture under the page",
  captureFailed: "The capture did not reach the computer. Check it is running.",
  captured: "Capture is the page's picture",
  sizes: "Window size",
  size: { s: "Small", m: "Medium", l: "Large" },
  resize: "Resize",

  // pop out and pop in
  popOut: "Pop out",
  popOutLabel: "Pop out the page",
  popIn: "Pop in",
  popInLabel: "Pop the page back in",
  poppedOut: "Page popped out",
  popupNote: "This window does not stay on top. The desktop app does.",
  popupBlocked: "The browser blocked the window.",
  popupOpen: "Open it",
};
