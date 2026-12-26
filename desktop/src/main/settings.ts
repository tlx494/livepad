// desktop.json in the app's user-data folder: port, a remote server, the
// global shortcuts and the overlay's bounds per display. Unknown or bad fields
// fall back to the defaults; the file is rewritten only by the app.

import type { Rect } from "./geometry.js";

export interface Shortcuts {
  popOut: string;
  clickThrough: string;
  hide: string;
  capture: string;
}

export interface SavedOverlay extends Rect {
  opacity: number;
}

export interface DesktopSettings {
  /** where this computer's server listens (and where the app looks for one) */
  port: number;
  /** a server on another computer; when set the app uses it instead of this computer's */
  remote?: { host: string; token: string };
  /** Electron accelerators; an empty string turns one off */
  shortcuts: Shortcuts;
  overlay: {
    /** keyed by Electron display id */
    byDisplay: Record<string, SavedOverlay>;
    /** how the overlay leaves the captured frame: content protection, or hidden for the frame */
    captureMode: "protect" | "hide";
  };
}

export const DEFAULT_PORT = 7777;

export const DEFAULT_SHORTCUTS: Shortcuts = Object.freeze({
  popOut: "CmdOrCtrl+Alt+Shift+O",
  clickThrough: "CmdOrCtrl+Alt+Shift+T",
  hide: "CmdOrCtrl+Alt+Shift+H",
  capture: "CmdOrCtrl+Alt+Shift+C",
});

export function defaultSettings(): DesktopSettings {
  return { port: DEFAULT_PORT, shortcuts: { ...DEFAULT_SHORTCUTS }, overlay: { byDisplay: {}, captureMode: "protect" } };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function parseSettings(raw: unknown): DesktopSettings {
  const s = defaultSettings();
  if (!isObj(raw)) return s;
  if (num(raw.port) && Number.isInteger(raw.port) && raw.port > 0 && raw.port < 65536) s.port = raw.port;
  if (isObj(raw.remote) && typeof raw.remote.host === "string" && typeof raw.remote.token === "string") {
    const host = normalizeHost(raw.remote.host);
    if (host && raw.remote.token.trim()) s.remote = { host, token: raw.remote.token.trim() };
  }
  if (isObj(raw.shortcuts)) {
    for (const k of Object.keys(DEFAULT_SHORTCUTS) as (keyof Shortcuts)[]) {
      const v = raw.shortcuts[k];
      if (typeof v === "string") s.shortcuts[k] = v.trim();
    }
  }
  if (isObj(raw.overlay)) {
    if (raw.overlay.captureMode === "hide" || raw.overlay.captureMode === "protect") s.overlay.captureMode = raw.overlay.captureMode;
    if (isObj(raw.overlay.byDisplay)) {
      for (const [id, b] of Object.entries(raw.overlay.byDisplay)) {
        if (isObj(b) && num(b.x) && num(b.y) && num(b.width) && num(b.height) && b.width > 0 && b.height > 0) {
          s.overlay.byDisplay[id] = { x: b.x, y: b.y, width: b.width, height: b.height, opacity: clampOpacity(num(b.opacity) ? b.opacity : 1) };
        }
      }
    }
  }
  return s;
}

export function clampOpacity(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.min(1, Math.max(0.2, v));
}

/** "192.168.1.20", "http://192.168.1.20:7777/" -> "192.168.1.20:7777"; null when it is not a host. */
export function normalizeHost(input: string, defaultPort = DEFAULT_PORT): string | null {
  let h = input.trim();
  if (!h) return null;
  if (!/^[a-z]+:\/\//i.test(h)) h = `http://${h}`;
  let u: URL;
  try {
    u = new URL(h);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (!u.hostname) return null;
  return `${u.hostname}:${u.port || defaultPort}`;
}

/**
 * A pairing link (livepad://pair?host=...&token=...) or a web address with the
 * token in its hash (http://host:port/#token=...), as the pairing page shows both.
 */
export function parsePairLink(input: string): { host: string; token: string } | null {
  const t = input.trim();
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    return null;
  }
  if (u.protocol === "livepad:") {
    const host = normalizeHost(u.searchParams.get("host") ?? "");
    const token = (u.searchParams.get("token") ?? "").trim();
    return host && token ? { host, token } : null;
  }
  if (u.protocol === "http:" || u.protocol === "https:") {
    const token = new URLSearchParams(u.hash.replace(/^#/, "")).get("token")?.trim() ?? "";
    const host = normalizeHost(u.host);
    return host && token ? { host, token } : null;
  }
  return null;
}
