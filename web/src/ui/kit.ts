// The pieces every web screen uses, in the Native look (docs/design-native.md):
// icon, icon button, pill, chip, level, status dot, popover, toast, and the
// readout figures (timecode, time left, spend). Colours come from CSS variables
// (theme.ts), so everything here follows light and dark by itself.
import { ICON_PATHS, ICON_PATHS_UP, type IconName } from "./icons.js";

export type { IconName } from "./icons.js";

const SVG = "http://www.w3.org/2000/svg";

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

/** An outlined Material Symbol, 24 px by default, filled with currentColor. Decorative: the control carries the label. */
export function icon(name: IconName, size = 24): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  const up = name in ICON_PATHS_UP;
  svg.setAttribute("viewBox", up ? "0 -960 960 960" : "0 0 960 960");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "lp-icon");
  const p = document.createElementNS(SVG, "path");
  p.setAttribute("d", up ? ICON_PATHS_UP[name as keyof typeof ICON_PATHS_UP] : ICON_PATHS[name as keyof typeof ICON_PATHS]);
  p.setAttribute("fill", "currentColor");
  svg.append(p);
  return svg;
}

/** A round icon-only button; [label] is spoken (aria-label) and shown as the tooltip. */
export function iconButton(name: IconName, label: string, attrs: Record<string, string> = {}): HTMLButtonElement {
  const b = h("button", { class: "lp-icon-btn", type: "button", "aria-label": label, title: label, ...attrs });
  b.append(icon(name));
  return b;
}

/** The floating pill: fully round, one row. */
export function pill(attrs: Record<string, string> = {}): HTMLDivElement {
  return h("div", { class: "lp-pill", ...attrs });
}

export function pillDivider(): HTMLSpanElement {
  return h("span", { class: "lp-pill-div", "aria-hidden": "true" });
}

export type Tone = "neutral" | "accent" | "tally" | "warn";

/** A chip: fully round, label size; tone tints the text and the line, never a filled slab. */
export function chip(text: string, tone: Tone = "neutral", attrs: Record<string, string> = {}, iconName?: IconName): HTMLButtonElement {
  const b = h("button", { class: `lp-chip lp-${tone}`, type: "button", ...attrs });
  if (tone === "tally") b.append(statusDot("tally"));
  if (iconName) b.append(icon(iconName, 18));
  b.append(h("span", { class: "lp-chip-text" }, text));
  return b;
}

/** A text button with a hairline and no fill (Send, Add A$2). */
export function outlineButton(text: string, attrs: Record<string, string> = {}): HTMLButtonElement {
  return h("button", { class: "lp-outline", type: "button", ...attrs }, text);
}

export function statusDot(tone: "ok" | "dim" | "warn" | "accent" | "tally"): HTMLSpanElement {
  return h("span", { class: `lp-dot lp-dot-${tone}`, "aria-hidden": "true" });
}

/** A thin level; [fraction] 0..1 of the track in [tone]. */
export function level(fraction: number, tone: "dim" | "accent" | "warn"): HTMLSpanElement {
  const track = h("span", { class: `lp-level lp-level-${tone}`, "aria-hidden": "true" });
  const bar = h("span");
  bar.style.width = `${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`;
  track.append(bar);
  return track;
}

let openPop: { el: HTMLElement; close: () => void } | null = null;

/**
 * A small popover centred above [anchor], or below it when there is no room above: surface 2, radius 14. Closes on a click outside, Escape, or the
 * returned function. One at a time.
 */
export function popoverAbove(anchor: HTMLElement, content: HTMLElement, onClose?: () => void): () => void {
  openPop?.close();
  const pop = h("div", { class: "lp-popover", role: "dialog" });
  pop.append(content);
  document.body.append(pop);
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth;
  const x = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
  const above = r.top - pop.offsetHeight - 8;
  const y = above >= 8 ? above : Math.max(8, Math.min(window.innerHeight - pop.offsetHeight - 8, r.bottom + 8));
  pop.style.left = `${x}px`;
  pop.style.top = `${y}px`;
  const onDown = (e: PointerEvent) => {
    if (!pop.contains(e.target as Node) && !anchor.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  const before = document.activeElement as HTMLElement | null;
  const close = () => {
    // the keyboard goes back to where it was, unless a click has moved it on
    if (pop.contains(document.activeElement)) before?.focus?.();
    pop.remove();
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("keydown", onKey);
    if (openPop?.el === pop) openPop = null;
    onClose?.();
  };
  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("keydown", onKey);
  openPop = { el: pop, close };
  pop.tabIndex = -1;
  pop.focus({ preventScroll: true });
  return close;
}

let said: { el: HTMLElement; timer: ReturnType<typeof setTimeout> } | null = null;

export interface ToastAction {
  label: string;
  run(): void;
}

/**
 * A short line for 4 s (longer for a long one; 8 s with an action), in the place of the lane in the top bar so
 * it never covers the page, or at the foot of an open sheet. One at a time: the newest wins.
 */
export function toast(text: string, level: "info" | "warn" = "info", action?: ToastAction): void {
  const lane = document.getElementById("lane");
  const end = () => {
    if (!said) return;
    clearTimeout(said.timer);
    said.el.remove();
    said = null;
    lane?.classList.remove("said");
  };
  end();
  const t = h("div", { class: `lp-toast lp-toast-${level}`, role: "status" });
  t.append(h("span", {}, text));
  if (action) {
    const b = h("button", { type: "button", class: "lp-toast-action" }, action.label);
    b.onclick = () => {
      end();
      action.run();
    };
    t.append(b);
  }
  const sheet = document.querySelector(".lp-sheet:not([hidden])")?.getBoundingClientRect();
  const r = lane?.getBoundingClientRect();
  if (sheet && sheet.width > 0) {
    t.classList.add("lp-toast-sheet");
    t.style.cssText = `left:${sheet.left + sheet.width / 2}px;max-width:${sheet.width - 32}px`;
  } else if (lane && r && r.width > 0) {
    t.style.cssText = `left:${r.left}px;top:${r.top}px;max-width:${r.width}px;height:${r.height}px`;
    lane.classList.add("said");
  }
  document.body.append(t);
  said = { el: t, timer: setTimeout(end, action ? 8000 : Math.max(4000, text.length * 70)) };
}

// ---- readout figures (pure) ----

/** `m:ss` from the session's first event; negative clamps to 0:00. */
export function timecode(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Under a minute `32 s`, longer `1:05`. */
export function duration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Money is always A$ with two decimals. */
export function aud(x: number): string {
  return `A$${x.toFixed(2)}`;
}

/** Seconds left of a warm-up estimate received [elapsedMs] ago, rounded up; undefined without an estimate. */
export function secondsLeft(etaMs: number | undefined, elapsedMs: number): number | undefined {
  return etaMs === undefined ? undefined : Math.ceil(Math.max(0, etaMs - elapsedMs) / 1000);
}

/** How much of the warm-up is left: 1 at the start, 0 at the end. */
export function warmFraction(etaMs: number | undefined, elapsedMs: number): number {
  if (etaMs === undefined || etaMs <= 0) return 0;
  return Math.max(0, Math.min(1, (etaMs - elapsedMs) / etaMs));
}

export function spendFraction(spent: number, cap: number): number {
  return cap <= 0 ? 1 : Math.max(0, Math.min(1, spent / cap));
}

/** Spend turns to warn at 80 % of the session cap and when paused. */
export function spendTone(spent: number, cap: number, paused: boolean): "normal" | "high" | "paused" {
  if (paused) return "paused";
  return spendFraction(spent, cap) >= 0.8 - 1e-9 ? "high" : "normal";
}

/** WCAG 2 contrast of two `#rrggbb` colours. */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const n = parseInt(hex.replace("#", "").slice(-6), 16);
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
  };
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
