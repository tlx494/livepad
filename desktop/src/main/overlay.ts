// The overlay window (decisions 7 to 11): borderless, transparent, always on
// top, click-through as a toggle with three ways back (the global shortcut,
// the tray or menu-bar item, the handle the page draws), window opacity, size
// locked to the page's shape, snap to work-area edges, bounds and opacity per
// display. The Electron window comes in through `OverlayWin`, so the logic
// here tests with a fake.

import { clampInto, fitAspect, restoreBounds, snapToEdges, testBounds, type Rect } from "./geometry.js";
import { clampOpacity, type SavedOverlay } from "./settings.js";

export interface PopOutOptions {
  sessionId: string;
  pageId: string;
  aspect: number;
}

export interface HostState {
  poppedOut: boolean;
  clickThrough: boolean;
  windowOpacity: number;
}

export interface DisplayInfo {
  id: string;
  workArea: Rect;
  bounds: Rect;
  scaleFactor: number;
}

export interface OverlayWin {
  setIgnoreMouseEvents(ignore: boolean, opts?: { forward: boolean }): void;
  setOpacity(v: number): void;
  getBounds(): Rect;
  setBounds(b: Rect): void;
  showInactive(): void;
  hide(): void;
  isVisible(): boolean;
  close(): void;
  isDestroyed(): boolean;
}

export interface OverlayDeps {
  /** makes the window (hidden) at these bounds, loading this address */
  create(o: { bounds: Rect; url: string }): OverlayWin;
  overlayUrl(o: PopOutOptions): string;
  /** the display a rectangle is mostly on */
  displayFor(b: Rect): DisplayInfo;
  /** the display a new overlay opens on (the main window's) */
  anchorDisplay(): DisplayInfo;
  primaryDisplay(): DisplayInfo;
  saved(displayId: string): SavedOverlay | undefined;
  save(displayId: string, v: SavedOverlay): void;
  /** a test instance: small, bottom-right of the main display, nothing remembered */
  testMode: boolean;
  /** after pop in: bring the main window forward */
  onPopIn(): void;
}

/** What setIgnoreMouseEvents gets: click-through on, unless the pointer is over the handle. */
export function effectiveIgnore(clickThrough: boolean, overHandle: boolean): boolean {
  return clickThrough && !overHandle;
}

export class OverlayController {
  private win: OverlayWin | null = null;
  private opts: PopOutOptions | null = null;
  private clickThrough = false;
  private overHandle = false;
  private opacity = 1;
  private listeners = new Set<(s: HostState) => void>();

  constructor(private d: OverlayDeps) {}

  get window(): OverlayWin | null {
    return this.win && !this.win.isDestroyed() ? this.win : null;
  }

  get options(): PopOutOptions | null {
    return this.opts;
  }

  state(): HostState {
    return { poppedOut: !!this.window, clickThrough: this.clickThrough, windowOpacity: this.opacity };
  }

  onState(fn: (s: HostState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    const s = this.state();
    for (const fn of [...this.listeners]) fn(s);
  }

  /** false when an overlay is already open: no second pop-out. */
  popOut(o: PopOutOptions): boolean {
    if (this.window) return false;
    const aspect = o.aspect > 0 && Number.isFinite(o.aspect) ? o.aspect : 1;
    this.opts = { ...o, aspect };
    let bounds: Rect;
    if (this.d.testMode) {
      bounds = testBounds({ width: 480, height: 360 }, this.d.primaryDisplay().workArea, aspect);
      this.opacity = 1;
    } else {
      const disp = this.d.anchorDisplay();
      const saved = this.d.saved(disp.id);
      bounds = restoreBounds(saved, aspect, disp.workArea);
      this.opacity = clampOpacity(saved?.opacity ?? 1);
    }
    this.clickThrough = false;
    this.overHandle = false;
    const win = this.d.create({ bounds, url: this.d.overlayUrl(this.opts) });
    this.win = win;
    win.setOpacity(this.opacity);
    win.setIgnoreMouseEvents(false);
    win.showInactive();
    this.emit();
    return true;
  }

  /** Closes the overlay and brings the main window forward. */
  popIn(): void {
    const w = this.window;
    if (w) {
      this.remember();
      w.close();
    }
    this.closed();
    this.d.onPopIn();
  }

  /** The window went away (closed by the system or by popIn). */
  closed(): void {
    if (!this.win) return;
    this.win = null;
    this.clickThrough = false;
    this.overHandle = false;
    this.emit();
  }

  setClickThrough(on: boolean): void {
    this.clickThrough = !!on;
    if (!on) this.overHandle = false;
    this.applyIgnore();
    this.emit();
  }

  toggleClickThrough(): void {
    if (this.window) this.setClickThrough(!this.clickThrough);
  }

  /** The page says the pointer is over (or left) its handle: mouse events come back while it is. */
  setHandleHover(over: boolean): void {
    this.overHandle = !!over;
    this.applyIgnore();
  }

  private applyIgnore(): void {
    const w = this.window;
    if (!w) return;
    const ignore = effectiveIgnore(this.clickThrough, this.overHandle);
    if (ignore) w.setIgnoreMouseEvents(true, { forward: true });
    else w.setIgnoreMouseEvents(false);
  }

  setOpacity(v: number): void {
    this.opacity = clampOpacity(v);
    this.window?.setOpacity(this.opacity);
    this.remember();
    this.emit();
  }

  /** CSS px from the page's grip or presets; the shape stays the page's, the top-left corner stays put. */
  setSize(req: { width: number; height: number }): Rect | null {
    const w = this.window;
    if (!w || !this.opts) return null;
    const b = w.getBounds();
    const disp = this.d.displayFor(b);
    const size = fitAspect(req, this.opts.aspect, this.d.testMode ? { width: 480, height: 360 } : disp.workArea);
    const next = clampInto({ x: b.x, y: b.y, ...size }, disp.workArea);
    w.setBounds(next);
    this.remember();
    return next;
  }

  /** End of a move: snap to the work-area edges, remember. */
  moved(): Rect | null {
    const w = this.window;
    if (!w) return null;
    const b = w.getBounds();
    const snapped = snapToEdges(b, this.d.displayFor(b).workArea);
    if (snapped.x !== b.x || snapped.y !== b.y) w.setBounds(snapped);
    this.remember();
    return snapped;
  }

  toggleHidden(): void {
    const w = this.window;
    if (!w) return;
    if (w.isVisible()) w.hide();
    else w.showInactive();
  }

  /** the pointer is over the page's handle (clicks come back while it is) */
  get pointerOverHandle(): boolean {
    return this.overHandle;
  }

  get hidden(): boolean {
    const w = this.window;
    return !!w && !w.isVisible();
  }

  private remember(): void {
    const w = this.window;
    if (!w || this.d.testMode) return;
    const b = w.getBounds();
    this.d.save(this.d.displayFor(b).id, { ...b, opacity: this.opacity });
  }
}
