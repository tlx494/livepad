// Pure logic of the overlay view: paper tint, rectangles, size presets,
// which controls a host gets, the pop-out addresses. No DOM here.

import type { HostCaps, Rect } from "../host/host.js";

/** How solid the paper is, in percent: 100 unless he traces over another app. */
export const TINT_MIN = 0;
export const TINT_MAX = 100;
/** Window opacity range, 0.2 to 1. */
export const OPACITY_MIN = 0.2;
export const OPACITY_MAX = 1;

export function clampTint(pct: number): number {
  if (!Number.isFinite(pct)) return TINT_MAX;
  return Math.round(Math.min(TINT_MAX, Math.max(TINT_MIN, pct)));
}

export function clampOpacity(v: number): number {
  if (!Number.isFinite(v)) return OPACITY_MAX;
  return Math.min(OPACITY_MAX, Math.max(OPACITY_MIN, v));
}

/** Alpha of the paper drawn behind the ink: opaque unless the host is see-through. */
export function paperAlpha(transparent: boolean, tintPct: number): number {
  return transparent ? clampTint(tintPct) / 100 : 1;
}

export interface Prefs {
  tint: number;
  showCapture: boolean;
}

/** What is remembered of the overlay. Anything saved before the page was solid by default (no `v`) is let go, once. */
export function parsePrefs(raw: string | null): Prefs {
  try {
    const p = JSON.parse(raw ?? "null") as (Partial<Prefs> & { v?: number }) | null;
    if (p?.v === 2) return { tint: clampTint(p.tint ?? TINT_MAX), showCapture: p.showCapture === true };
  } catch {
    /* not ours */
  }
  return { tint: TINT_MAX, showCapture: false };
}

export function prefsText(p: Prefs): string {
  return JSON.stringify({ v: 2, ...p });
}

/** Strength of the page's picture in the overlay: hidden unless shown on purpose. */
export function pictureAlpha(o: { showCapture: boolean; underlay: number; isOption: boolean }): number {
  if (o.isOption) return o.underlay;
  return o.showCapture ? o.underlay : 0;
}

export type BarControl =
  | "pen"
  | "highlighter"
  | "eraser"
  | "colour"
  | "undo"
  | "options"
  | "send"
  | "seeThrough"
  | "clickThrough"
  | "showCapture"
  | "capture"
  | "sizes"
  | "popIn";

/** Drawing controls every host gets. */
export const DRAW_CONTROLS: readonly BarControl[] = ["pen", "highlighter", "eraser", "colour", "undo", "options", "send"];

/** The window controls a host supports, in menu order, pop in last; absent ones are not drawn. */
export function windowControls(caps: HostCaps): BarControl[] {
  const out: BarControl[] = [];
  if (caps.transparent || caps.windowOpacity) out.push("seeThrough");
  if (caps.clickThrough) out.push("clickThrough");
  if (caps.captureUnder) out.push("showCapture", "capture");
  if (caps.resize) out.push("sizes");
  if (caps.popOut) out.push("popIn");
  return out;
}

export function barControls(caps: HostCaps): BarControl[] {
  return [...DRAW_CONTROLS, ...windowControls(caps)];
}

/**
 * Where a control's name goes, in the view's CSS px: under it, or over it when there is no room below, and
 * never past an edge.
 */
export function tipPlace(anchor: Rect, tip: { width: number; height: number }, view: { width: number; height: number }, gap = 6): { x: number; y: number } {
  const keep = (v: number, len: number, max: number) => Math.max(4, Math.min(max - len - 4, v));
  const below = anchor.y + anchor.height + gap;
  const y = below + tip.height + 4 <= view.height ? below : anchor.y - gap - tip.height;
  return { x: keep(anchor.x + anchor.width / 2 - tip.width / 2, tip.width, view.width), y: keep(y, tip.height, view.height) };
}

export interface SizePreset {
  key: "s" | "m" | "l";
  /** width of the page area in CSS px */
  width: number;
}

export const SIZE_PRESETS: readonly SizePreset[] = [
  { key: "s", width: 320 },
  { key: "m", width: 480 },
  { key: "l", width: 720 },
];

/** Window size that holds a page of this aspect at the given width. */
export function sizeForWidth(width: number, aspect: number): { width: number; height: number } {
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 4 / 3;
  return { width: Math.round(width), height: Math.round(width / a) };
}

export function presetSize(key: SizePreset["key"], aspect: number): { width: number; height: number } {
  const p = SIZE_PRESETS.find((s) => s.key === key) ?? SIZE_PRESETS[1]!;
  return sizeForWidth(p.width, aspect);
}

/** Smallest window the grip allows. */
export const MIN_WIDTH = 240;
export const MAX_WIDTH = 2400;

/**
 * Size from a corner-grip drag: start size plus pointer delta, shape locked to
 * the page's aspect (the larger of the two deltas, in width terms, wins).
 */
export function gripSize(start: { width: number; height: number }, dx: number, dy: number, aspect: number): { width: number; height: number } {
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 4 / 3;
  const byW = start.width + dx;
  const byH = (start.height + dy) * a;
  const w = Math.abs(dx) >= Math.abs(dy * a) ? byW : byH;
  return sizeForWidth(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w)), a);
}

/** Default size of a floating window for a page of this aspect. */
export function pipSize(aspect: number): { width: number; height: number } {
  return presetSize("m", aspect);
}

/** window.open features for the popup path. */
export function popupFeatures(aspect: number): string {
  const s = pipSize(aspect);
  return `popup,width=${s.width},height=${s.height}`;
}

/**
 * The overlay address for a session, built from the page's own address: same
 * origin and path, `?view=overlay&session=<id>`, the token hash kept.
 */
export function overlayHref(current: string, sessionId: string): string {
  const u = new URL(current);
  const q = new URLSearchParams();
  q.set("view", "overlay");
  q.set("session", sessionId);
  u.search = q.toString();
  return u.toString();
}

export interface OverlayParams {
  overlay: boolean;
  sessionId: string | null;
}

export function parseOverlayParams(search: string): OverlayParams {
  const q = new URLSearchParams(search);
  return { overlay: q.get("view") === "overlay", sessionId: q.get("session") };
}

/**
 * The page's rectangle inside the view, in the view's CSS px, rounded outwards
 * to whole pixels and clipped to the view. Used for captureUnder.
 */
export function pageRectInView(page: Rect, view: { width: number; height: number }): Rect {
  const x0 = Math.max(0, Math.floor(page.x));
  const y0 = Math.max(0, Math.floor(page.y));
  const x1 = Math.min(view.width, Math.ceil(page.x + page.width));
  const y1 = Math.min(view.height, Math.ceil(page.y + page.height));
  return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
}

/** How taking the picture under the overlay went; everything but "ok" means Send goes without one. */
export type CaptureResult = "ok" | "refused" | "failed" | "late";

/** Settles as the capture does, or as "late" when it takes longer than Send may wait. */
export function within(capture: Promise<CaptureResult>, ms: number): Promise<CaptureResult> {
  return new Promise((done) => {
    const t = setTimeout(() => done("late"), ms);
    capture.then(
      (r) => (clearTimeout(t), done(r)),
      () => (clearTimeout(t), done("failed")),
    );
  });
}

/**
 * Every Send takes a fresh picture of what is under the overlay: the app under it moves
 * on between Sends. Only a picture he added to the page himself stays.
 */
export function captureBeforeSend(o: { picture: string | undefined; canCapture: boolean }): boolean {
  return o.canCapture && (!o.picture || o.picture.startsWith("refs/cap_"));
}
