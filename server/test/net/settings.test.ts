import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../../../shared/src/protocol.js";
import { defaultConfig } from "../../src/config.js";
import { ServerSettingsStore, clampSettings, settingsDefaults } from "../../src/settings.js";
import { tempDir } from "../tmp.js";

describe("ServerSettingsStore", () => {
  it("defaults come from config", () => {
    const cfg = defaultConfig({});
    const d = settingsDefaults(cfg);
    expect(d).toEqual({ ...DEFAULT_SETTINGS, options: cfg.optionsPerRound.live, capSessionAud: cfg.caps.sessionAud, capDayAud: cfg.caps.dayAud, penIdleMs: cfg.scheduler.penIdleMs });
  });

  it("clamps out-of-range values and ignores wrong types", () => {
    const s = clampSettings({ options: 9, capDayAud: 99, capSessionAud: -1, penIdleMs: 100, warmOnOpen: "yes", secondGpu: true, bogus: 1 } as never, DEFAULT_SETTINGS);
    expect(s).toEqual({ ...DEFAULT_SETTINGS, options: 4, capDayAud: 20, capSessionAud: 0, penIdleMs: 600, secondGpu: true });
    expect(clampSettings({ options: 1, penIdleMs: 9999 }, DEFAULT_SETTINGS)).toMatchObject({ options: 2, penIdleMs: 2500 });
  });

  it("speechCleanup: on by default, a boolean switch (round 3 C)", () => {
    expect(DEFAULT_SETTINGS.speechCleanup).toBe(true);
    expect(clampSettings({ speechCleanup: false }, DEFAULT_SETTINGS).speechCleanup).toBe(false);
    expect(clampSettings({ speechCleanup: "off" } as never, DEFAULT_SETTINGS).speechCleanup).toBe(true);
  });
  it("set persists, emits change once, and reloads", () => {
    const dir = tempDir("lp-settings-");
    const a = new ServerSettingsStore(dir, DEFAULT_SETTINGS);
    const seen: number[] = [];
    a.on("change", (next, prev) => seen.push(next.options * 10 + prev.options));
    expect(a.set({ options: 4, capDayAud: 99 })).toMatchObject({ options: 4, capDayAud: 20 });
    a.set({ options: 4 }); // no change, no event
    expect(seen).toEqual([43]);
    expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).options).toBe(4);
    const b = new ServerSettingsStore(dir, DEFAULT_SETTINGS);
    expect(b.get()).toMatchObject({ options: 4, capDayAud: 20 });
  });

  it("a damaged or hand-edited file is clamped on load", () => {
    const dir = tempDir("lp-settings-");
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ options: 7, penIdleMs: 50 }));
    expect(new ServerSettingsStore(dir).get()).toMatchObject({ options: 4, penIdleMs: 600 });
    writeFileSync(join(dir, "settings.json"), "{not json");
    expect(new ServerSettingsStore(dir).get()).toEqual(DEFAULT_SETTINGS);
  });

  it("get returns a copy", () => {
    const s = new ServerSettingsStore(tempDir("lp-settings-"));
    s.get().options = 2;
    expect(s.get().options).toBe(3);
  });
});
