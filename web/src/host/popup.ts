// The popup path: an ordinary window opened with window.open, carrying the
// overlay view as its own client of the same session. It does not stay on
// top; the page says so. A blocked popup returns false, and the page offers a
// link that opens it from a real click.

import { HostStateBox, NO_CAPS, type LivepadHost, type PopOutOptions } from "./host.js";
import { overlayHref, popupFeatures } from "../logic/overlay.js";

export const POPUP_NAME = "livepad-overlay";

export interface PopupHost extends LivepadHost {
  /** The address the last popOut tried, for the "open it" link when blocked. */
  lastUrl(): string | null;
  /** Adopt a window opened from a real click on that link. */
  adopt(w: Window | null): boolean;
}

export function popupHost(win: Window, overlayUrl?: (o: PopOutOptions) => string): PopupHost {
  const box = new HostStateBox();
  let child: Window | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let last: string | null = null;

  const closed = () => {
    if (timer) clearInterval(timer);
    timer = null;
    child = null;
    box.set({ poppedOut: false });
  };

  const watch = (w: Window) => {
    child = w;
    box.set({ poppedOut: true });
    // no cross-window close event exists for popups; poll
    timer = setInterval(() => {
      if (!child || child.closed) closed();
    }, 400);
  };

  const urlFor = (o: PopOutOptions) => overlayUrl?.(o) ?? overlayHref(win.location.href, o.sessionId);

  return {
    v: 1,
    kind: "popup",
    caps: { ...NO_CAPS, popOut: true, resize: true },
    async popOut(o) {
      if (child && !child.closed) return false;
      last = urlFor(o);
      const w = win.open(last, POPUP_NAME, popupFeatures(o.aspect));
      if (!w) return false;
      watch(w);
      return true;
    },
    async popIn() {
      const w = child;
      if (w && !w.closed) w.close();
      closed();
    },
    lastUrl: () => last,
    adopt(w) {
      if (!w || (child && !child.closed)) return false;
      watch(w);
      return true;
    },
    state: () => box.get(),
    onState: (fn) => box.on(fn),
    setClickThrough: async () => {},
    setWindowOpacity: async () => {},
    async setSize(o) {
      try {
        child?.resizeTo(Math.round(o.width), Math.round(o.height));
      } catch {
        /* browsers may refuse */
      }
    },
    captureUnder: async () => null,
  };
}

/** The side inside the popup: Pop in closes this window. */
export function popupChildHost(win: Window): LivepadHost {
  const box = new HostStateBox({ poppedOut: true });
  return {
    v: 1,
    kind: "popup",
    caps: { ...NO_CAPS, popOut: true, resize: true },
    popOut: async () => false,
    async popIn() {
      box.set({ poppedOut: false });
      win.close();
    },
    state: () => box.get(),
    onState: (fn) => box.on(fn),
    setClickThrough: async () => {},
    setWindowOpacity: async () => {},
    async setSize(o) {
      try {
        win.resizeTo(Math.round(o.width), Math.round(o.height));
      } catch {
        /* browsers may refuse */
      }
    },
    captureUnder: async () => null,
  };
}
