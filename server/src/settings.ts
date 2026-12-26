// Server-wide settings (protocol v1.1 ServerSettings): one person, one Mac, so
// they are global, not per session. Persisted to <dataDir>/settings.json.
// Defaults come from config.ts. Out-of-range values are clamped, never refused.
//
//   const store = new ServerSettingsStore(dataDir, settingsDefaults(cfg));
//   store.get()                      // current ServerSettings (a copy)
//   store.set({ options: 4 })        // clamps, persists, emits "change" (next, prev) if anything changed
//   store.on("change", (next, prev) => ...)
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_SETTINGS, SETTINGS_LIMITS, type ServerSettings } from "../../shared/src/protocol.js";
import type { Config } from "./config.js";

export type SettingsPatch = Partial<Record<keyof ServerSettings, unknown>>;

/** Defaults for the settings store, taken from the server config. */
export function settingsDefaults(cfg: Config): ServerSettings {
  return clampSettings(
    {
      options: cfg.optionsPerRound.live,
      capSessionAud: cfg.caps.sessionAud,
      capDayAud: cfg.caps.dayAud,
      penIdleMs: cfg.scheduler.penIdleMs,
    },
    DEFAULT_SETTINGS,
  );
}

const clamp = (x: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, x));
const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/** Apply a patch to base. Unknown keys and wrong types are ignored; numbers are clamped to SETTINGS_LIMITS. */
export function clampSettings(patch: SettingsPatch, base: ServerSettings): ServerSettings {
  const out: ServerSettings = { ...base };
  if (finite(patch.options)) out.options = clamp(Math.round(patch.options), SETTINGS_LIMITS.options) as ServerSettings["options"];
  if (finite(patch.capSessionAud)) out.capSessionAud = Math.round(clamp(patch.capSessionAud, SETTINGS_LIMITS.capSessionAud) * 100) / 100;
  if (finite(patch.capDayAud)) out.capDayAud = Math.round(clamp(patch.capDayAud, SETTINGS_LIMITS.capDayAud) * 100) / 100;
  if (finite(patch.penIdleMs)) out.penIdleMs = Math.round(clamp(patch.penIdleMs, SETTINGS_LIMITS.penIdleMs));
  if (typeof patch.warmOnOpen === "boolean") out.warmOnOpen = patch.warmOnOpen;
  if (typeof patch.secondGpu === "boolean") out.secondGpu = patch.secondGpu;
  if (typeof patch.speechCleanup === "boolean") out.speechCleanup = patch.speechCleanup;
  return out;
}

export class ServerSettingsStore extends EventEmitter {
  readonly file: string;
  private current: ServerSettings;

  constructor(dataDir: string, defaults: ServerSettings = DEFAULT_SETTINGS) {
    super();
    this.file = join(dataDir, "settings.json");
    let saved: SettingsPatch = {};
    if (existsSync(this.file)) {
      try {
        saved = JSON.parse(readFileSync(this.file, "utf8")) as SettingsPatch;
      } catch {
        saved = {}; // a damaged file falls back to the defaults
      }
    }
    this.current = clampSettings(saved, clampSettings({}, defaults));
  }

  /** Typed form of on("change", fn). Returns an unsubscribe function. */
  onChange(fn: (next: ServerSettings, prev: ServerSettings) => void): () => void {
    this.on("change", fn);
    return () => this.off("change", fn);
  }

  get(): ServerSettings {
    return { ...this.current };
  }

  set(patch: SettingsPatch): ServerSettings {
    const prev = this.current;
    const next = clampSettings(patch, prev);
    if (JSON.stringify(next) === JSON.stringify(prev)) return this.get();
    this.current = next;
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2));
    renameSync(tmp, this.file);
    this.emit("change", { ...next }, { ...prev });
    return this.get();
  }
}
