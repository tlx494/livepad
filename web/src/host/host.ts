// The host seam: what the window around the client can do.
//
// Four hosts share one client (architecture-review-3 section 4):
//   electron  the desktop app's preload exposes window.livepadHost with this shape
//   desktop   the light desktop app (Tauri): the same object from an injected script
//   docpip    Document Picture-in-Picture (Chrome and Edge, secure context only)
//   popup     an ordinary window.open popup (any browser, any address)
//   none      a plain tab, or a view that cannot float anything
//
// getHost() picks one: the desktop app's object when present, else Document
// PiP when the browser has it, else the popup. Inside a popup that this client
// opened (the overlay view with an opener), the host is the popup's own side,
// whose popIn closes the window.

import { electronHost } from "./electron.js";
import { docPipHost, hasDocPip } from "./docpip.js";
import { popupHost, popupChildHost } from "./popup.js";

export type HostKind = "electron" | "desktop" | "docpip" | "popup" | "none";

export interface HostCaps {
  popOut: boolean;
  alwaysOnTop: boolean;
  transparent: boolean;
  clickThrough: boolean;
  windowOpacity: boolean;
  captureUnder: boolean;
  resize: boolean;
}

export interface HostState {
  poppedOut: boolean;
  clickThrough: boolean;
  windowOpacity: number;
}

export interface PopOutOptions {
  sessionId: string;
  pageId: string;
  aspect: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The edge the desktop app puts round the page: `glass` is the system's own material, behind the web view. */
export interface HostFrame {
  /** CSS px on every side; 0 = the page goes to the window's edge */
  width: number;
  glass: boolean;
}

/** A picture of the page as it stands, for the way between the main window and the pop out. */
export interface PagePicture {
  /** where it is in the window, CSS px */
  rect: Rect;
  /** which part of the page it shows, in fractions of the page (all of it unless he has zoomed in) */
  part: Rect;
  /** data: address */
  image: string;
}

/** What each window offers the desktop app for that way. */
export interface FlightSide {
  /** ends a line that is being drawn first, when the window is about to go (`leaving`) */
  picture(leaving: boolean): PagePicture | null;
  /** the page's place in the window, fitted: where it will be when it is back */
  place(): Rect | null;
}

export interface LivepadHost {
  v: 1;
  kind: HostKind;
  caps: HostCaps;
  popOut(o: PopOutOptions): Promise<boolean>;
  popIn(): Promise<void>;
  state(): HostState;
  onState(fn: (s: HostState) => void): () => void;
  setClickThrough(on: boolean): Promise<void>;
  /** 0.2 to 1 */
  setWindowOpacity(v: number): Promise<void>;
  /** CSS px; the host keeps the page's shape */
  setSize(o: { width: number; height: number }): Promise<void>;
  /** rect in the view's CSS px; PNG, or null when refused */
  captureUnder(rect: Rect): Promise<Blob | null>;
  /**
   * Optional, not in review section 4: the shortcut text that turns
   * click-through off (e.g. "Ctrl+Alt+Shift+T"), shown on the collapsed
   * handle. Hosts without one leave it out.
   */
  clickThroughShortcut?: string;
  /** Optional: the edge round the page, and a call when it changes (Reduce Transparency). */
  frame?: HostFrame;
  onFrame?(fn: (f: HostFrame) => void): () => void;
  /** Optional: the edge follows the page's theme, and leaves the middle clear when the page is see-through. */
  setLook?(o: { dark: boolean; clear: boolean }): Promise<void>;
  /** Optional: the page is drawn; until then the desktop app shows its picture. */
  ready?(): Promise<void>;
  /** Optional: this window's part in the way out and back. */
  setFlight?(side: FlightSide): void;
}

declare global {
  interface Window {
    livepadHost?: LivepadHost;
  }
}

export const NO_CAPS: HostCaps = Object.freeze({
  popOut: false,
  alwaysOnTop: false,
  transparent: false,
  clickThrough: false,
  windowOpacity: false,
  captureUnder: false,
  resize: false,
});

/** A small state holder the adapters share: state(), onState() and a setter. */
export class HostStateBox {
  private s: HostState;
  private fns = new Set<(s: HostState) => void>();
  constructor(init?: Partial<HostState>) {
    this.s = { poppedOut: false, clickThrough: false, windowOpacity: 1, ...init };
  }
  get(): HostState {
    return { ...this.s };
  }
  set(patch: Partial<HostState>): void {
    const next = { ...this.s, ...patch };
    if (next.poppedOut === this.s.poppedOut && next.clickThrough === this.s.clickThrough && next.windowOpacity === this.s.windowOpacity) return;
    this.s = next;
    for (const fn of [...this.fns]) fn(this.get());
  }
  on(fn: (s: HostState) => void): () => void {
    this.fns.add(fn);
    return () => this.fns.delete(fn);
  }
}

/** The host that can do nothing: a plain tab with no way to float. */
export function noneHost(): LivepadHost {
  const box = new HostStateBox();
  return {
    v: 1,
    kind: "none",
    caps: { ...NO_CAPS },
    popOut: async () => false,
    popIn: async () => {},
    state: () => box.get(),
    onState: (fn) => box.on(fn),
    setClickThrough: async () => {},
    setWindowOpacity: async () => {},
    setSize: async () => {},
    captureUnder: async () => null,
  };
}

/** What a mounted floating view hands back so the host can close it. */
export interface FloatingMount {
  unmount(): void;
}

/**
 * How the opener puts the overlay view into a Document PiP window. The page
 * (main.ts / app.ts) supplies this; the adapter owns the window itself.
 */
export type PipMounter = (pipWindow: Window, o: PopOutOptions) => FloatingMount;

export interface HostEnv {
  win?: Window;
  /** Needed for the Document PiP path; without it Document PiP is skipped. */
  mountPip?: PipMounter;
  /** Builds the overlay address for the popup path. */
  overlayUrl?: (o: PopOutOptions) => string;
}

let cached: LivepadHost | null = null;

/**
 * The host for this window. Order: desktop app, popup child (an overlay view
 * this client opened with window.open), Document PiP, popup.
 */
export function getHost(env: HostEnv = {}): LivepadHost {
  const win = env.win ?? window;
  if (!env.win && cached) return cached;
  let h: LivepadHost;
  const provided = win.livepadHost;
  if (provided) h = electronHost(provided);
  else if (isOverlayView(win) && hasOpener(win)) h = popupChildHost(win);
  else if (hasDocPip(win) && env.mountPip) h = docPipHost(win, env.mountPip);
  else h = popupHost(win, env.overlayUrl);
  if (!env.win) cached = h;
  return h;
}

/** Forget the cached host (tests, and the page after a pop in). */
export function resetHost(): void {
  cached = null;
}

export function isOverlayView(win: Window): boolean {
  try {
    return new URLSearchParams(win.location.search).get("view") === "overlay";
  } catch {
    return false;
  }
}

function hasOpener(win: Window): boolean {
  try {
    return !!win.opener && win.opener !== win;
  } catch {
    return false;
  }
}
