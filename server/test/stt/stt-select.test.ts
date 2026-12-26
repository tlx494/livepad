import { describe, expect, it } from "vitest";
import { defaultConfig } from "../../src/config.js";
import { engineBinary, makeStt, speechAvailable } from "../../src/providers/stt-select.js";
import { tempDir } from "../tmp.js";

// never the real config folder: it may hold a Deepgram key
const noKey = tempDir("livepad-sel-");

describe("makeStt", () => {
  it("without a Deepgram key falls to apple and turns speech off when the binary is missing", () => {
    const cfg = defaultConfig({ LIVEPAD_CONFIG_DIR: noKey, LIVEPAD_STT_BIN: "/nonexistent/livepad-stt" });
    const logs: string[] = [];
    expect(makeStt(cfg, (m) => logs.push(m), "darwin").name).toBe("none");
    expect(logs[0]).toMatch(/not found/);
  });
  it("uses the apple sidecar when the binary exists on macOS", () => {
    const cfg = defaultConfig({ LIVEPAD_CONFIG_DIR: noKey, LIVEPAD_STT_BIN: process.execPath });
    expect(makeStt(cfg, () => {}, "darwin").name).toBe("apple");
  });
  it("turns speech off on Linux and Windows even if a binary is there", () => {
    const cfg = defaultConfig({ LIVEPAD_CONFIG_DIR: noKey, LIVEPAD_STT_BIN: process.execPath });
    for (const p of ["linux", "win32"] as const) {
      const stt = makeStt(cfg, () => {}, p);
      expect(stt.name).toBe("none");
      expect(speechAvailable(stt)).toBe(false);
    }
    expect(speechAvailable(makeStt(defaultConfig({ LIVEPAD_STT: "stub" }), () => {}, "linux"))).toBe(true);
  });
  it("finds the engine built in the repo when the server has none beside it", () => {
    const built = "/home/d/livepad/stt/apple/.build/release/livepad-stt";
    expect(engineBinary(defaultConfig({ LIVEPAD_CONFIG_DIR: noKey }), (p) => p === built, "/home/d")).toBe(built);
    expect(engineBinary(defaultConfig({ LIVEPAD_CONFIG_DIR: noKey, LIVEPAD_STT_BIN: "/other" }), (p) => p === built, "/home/d")).toBeUndefined();
  });
  it("honours LIVEPAD_STT=stub", () => {
    expect(makeStt(defaultConfig({ LIVEPAD_STT: "stub" }), () => {}).name).toBe("stub");
  });
});
