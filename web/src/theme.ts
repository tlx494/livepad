// Every colour, font and spacing value of the web client: the Native look
// (docs/design-native.md). Colours come in a light and a dark set; `theme.*`
// colour getters return the set in use now, so read them at draw time and
// never keep one in a field. CSS reads the same values as variables.

import { HIGHLIGHTER_ALPHA } from "../../shared/src/look.js";

export type Readouts = "off" | "subtle" | "full";
export type ThemeMode = "system" | "light" | "dark";

/** Readout strength (design-native.md, "Readout strength"); `?readouts=` or localStorage `livepad.readouts` override it. */
export const DEFAULT_READOUTS: Readouts = "subtle";

export interface Palette {
  surface: string;
  surface2: string;
  surface3: string;
  line: string;
  text: string;
  textDim: string;
  accent: string;
  onAccent: string;
  tally: string;
  ok: string;
  warn: string;
  warnFill: string;
  paper: string;
  shadow: string;
}

export const palettes: { light: Palette; dark: Palette } = {
  light: {
    surface: "#ffffff",
    surface2: "#f2f2f7",
    surface3: "#ececf0",
    line: "#e3e3e8",
    text: "#1c1c1e",
    textDim: "#8a8a8e",
    accent: "#0a7cff",
    onAccent: "#ffffff",
    tally: "#c26a00",
    ok: "#248a3d",
    warn: "#d70015",
    warnFill: "rgba(215,0,21,0.10)",
    paper: "#ffffff",
    shadow: "rgba(0,0,0,0.14)",
  },
  dark: {
    surface: "#000000",
    surface2: "#1c1c1e",
    surface3: "#2c2c2e",
    line: "#2c2c2e",
    text: "#f2f2f7",
    textDim: "#8d8d93",
    accent: "#0a84ff",
    onAccent: "#ffffff",
    tally: "#ff9f0a",
    ok: "#30d158",
    warn: "#ff453a",
    warnFill: "rgba(255,69,58,0.16)",
    paper: "#ffffff",
    shadow: "rgba(0,0,0,0)",
  },
};

const THEME_KEY = "livepad.theme";
const READOUTS_KEY = "livepad.readouts";

function storage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** The user's choice: localStorage `livepad.theme` = system | light | dark. */
export function themeMode(): ThemeMode {
  const v = storage()?.getItem(THEME_KEY);
  return v === "light" || v === "dark" ? v : "system";
}

/** Light or dark right now: the stored choice, else the OS. */
export function scheme(): "light" | "dark" {
  const m = themeMode();
  if (m !== "system") return m;
  return typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function readouts(): Readouts {
  const q = typeof location !== "undefined" ? new URLSearchParams(location.search).get("readouts") : null;
  const v = q ?? storage()?.getItem(READOUTS_KEY);
  return v === "off" || v === "subtle" || v === "full" ? v : DEFAULT_READOUTS;
}

const pal = (): Palette => palettes[scheme()];

export const theme = {
  // Type: Figtree, in the app itself (public/fonts, styles.css); five sizes
  font: "Figtree, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  fontSize: "14px",
  fontSizeSmall: "12px",
  fontCaption: "12px",
  fontLabel: "14px",
  fontBody: "16px",
  fontTitle: "18px",
  fontHeading: "22px",

  // Colour roles (current scheme)
  get surface() { return pal().surface; },
  get surface2() { return pal().surface2; },
  get surface3() { return pal().surface3; },
  get line() { return pal().line; },
  get textDim() { return pal().textDim; },
  get accent() { return pal().accent; },
  get tally() { return pal().tally; },
  get ok() { return pal().ok; },
  get warn() { return pal().warn; },
  get shadow() { return pal().shadow; },
  get paper() { return pal().paper; },
  // Round 1 names, kept for code that already uses them
  get bg() { return pal().surface2; }, // the desk around the page
  get panel() { return pal().surface; },
  get panelBorder() { return pal().line; },
  get text() { return pal().text; },
  get accentText() { return pal().onAccent; },
  get warnBg() { return pal().warnFill; },
  get paperShadow() { return scheme() === "dark" ? "rgba(0,0,0,0)" : "rgba(0,0,0,0.12)"; },
  get selectionOutline() { return pal().accent; },
  get lassoFill() { return scheme() === "dark" ? "rgba(10,132,255,0.12)" : "rgba(10,124,255,0.08)"; },
  get pickedOutline() { return pal().accent; },

  get readouts(): Readouts { return readouts(); },

  // Geometry
  radius: "14px",
  radiusThumb: "10px",
  gap: "8px",
  gap1: "4px",
  gap2: "8px",
  gap3: "12px",
  gap4: "16px",
  gap5: "24px",
  topBar: "52px",
  lane: "44px",
  footer: "32px",
  pad: "12px",
  sidebarWidth: "250px",
  sideWidth: "400px",
  stripThumb: "132px",
  toolButton: "44px",
  target: "44px",
  ease: "cubic-bezier(0.2, 0, 0, 1)",

  /** pen colours: 6 presets, drawn on white paper so the same in both themes */
  inks: ["#1C1C1E", "#FF3B30", "#0040DD", "#248A3D", "#AF52DE", "#8E8E93"],
  /** the highlighter is always this yellow; the pen colour does not apply to it */
  highlighter: "#FFD60A",
  /** stroke widths in page units at pressure 1: thin, medium, thick */
  widths: [2, 4, 9],
  highlighterWidthFactor: 9,
  highlighterAlpha: HIGHLIGHTER_ALPHA,
  minPressureWidth: 0.35,
  eraserRadius: 8,
  pageMargin: 24,
};

const kebab = (k: string) => k.replace(/[A-Z0-9]+/g, (c) => "-" + c.toLowerCase());

/** CSS variables for one palette, under the round 1 names and the role names. */
export function paletteVars(p: Palette, dark: boolean): Record<string, string> {
  return {
    "--surface": p.surface,
    "--surface-2": p.surface2,
    "--surface-3": p.surface3,
    "--line": p.line,
    "--text": p.text,
    "--text-dim": p.textDim,
    "--accent": p.accent,
    "--accent-text": p.onAccent,
    "--tally": p.tally,
    "--ok": p.ok,
    "--warn": p.warn,
    "--warn-bg": p.warnFill,
    "--paper": p.paper,
    "--shadow": p.shadow,
    "--bg": p.surface2,
    "--panel": p.surface,
    "--panel-border": p.line,
    "--paper-shadow": dark ? "rgba(0,0,0,0)" : "rgba(0,0,0,0.12)",
    "--selection-outline": p.accent,
    "--lasso-fill": dark ? "rgba(10,132,255,0.12)" : "rgba(10,124,255,0.08)",
    "--picked-outline": p.accent,
  };
}

const block = (vars: Record<string, string>) => Object.entries(vars).map(([k, v]) => `${k}:${v}`).join(";");

/** The stylesheet text that carries both palettes: OS setting by default, `data-theme` on <html> to force one. */
export function themeCss(): string {
  const l = block(paletteVars(palettes.light, false));
  const d = block(paletteVars(palettes.dark, true));
  return (
    `:root{color-scheme:light dark;${l}}` +
    `@media (prefers-color-scheme: dark){:root:not([data-theme=light]){${d}}}` +
    `:root[data-theme=light]{color-scheme:light;${l}}` +
    `:root[data-theme=dark]{color-scheme:dark;${d}}`
  );
}

/**
 * Exposes the theme as CSS custom properties (--bg, --panel, ...), applies the stored light/dark choice and calls
 * [onChange] whenever the scheme changes (OS switch, another tab, setTheme), so canvases can redraw.
 */
export function applyTheme(root: HTMLElement, onChange?: () => void): void {
  // static values only: colours live in the stylesheet so light and dark can switch
  for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(theme))) {
    if (!d.get && typeof d.value === "string") root.style.setProperty(`--${kebab(k)}`, d.value);
  }
  let style = document.getElementById("lp-theme") as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = "lp-theme";
    document.head.append(style);
  }
  style.textContent = themeCss();
  const sync = () => {
    const m = themeMode();
    if (m === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", m);
    root.dataset.scheme = scheme();
    root.dataset.readouts = readouts();
    onChange?.();
  };
  sync();
  if (typeof matchMedia !== "undefined") matchMedia("(prefers-color-scheme: dark)").addEventListener("change", sync);
  window.addEventListener("storage", (e) => {
    if (e.key === THEME_KEY || e.key === READOUTS_KEY) sync();
  });
  window.addEventListener("livepad-theme", sync);
  window.addEventListener("livepad:theme", sync); // builder D's settings
}

/** Stores the choice and applies it at once (builder D's settings call this). */
export function setTheme(mode: ThemeMode): void {
  if (mode === "system") storage()?.removeItem(THEME_KEY);
  else storage()?.setItem(THEME_KEY, mode);
  window.dispatchEvent(new Event("livepad-theme"));
}

/** Round 6: the width at any point of the slider; the whole numbers are the presets. */
export function widthAt(i: number): number {
  const w = theme.widths;
  const at = Math.min(w.length - 1, Math.max(0, i));
  const a = w[Math.floor(at)]!;
  const b = w[Math.ceil(at)]!;
  return a * (b / a) ** (at - Math.floor(at));
}
