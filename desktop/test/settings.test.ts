import { describe, expect, it } from "vitest";
import { clampOpacity, DEFAULT_SHORTCUTS, defaultSettings, normalizeHost, parsePairLink, parseSettings } from "../src/main/settings.js";

describe("parseSettings", () => {
  it("gives the defaults for nothing or junk", () => {
    expect(parseSettings(undefined)).toEqual(defaultSettings());
    expect(parseSettings("x")).toEqual(defaultSettings());
    expect(parseSettings({ port: "7777", shortcuts: 3, overlay: [] })).toEqual(defaultSettings());
  });
  it("keeps valid fields and drops bad ones", () => {
    const s = parseSettings({
      port: 7800,
      remote: { host: "http://192.168.1.20:7777/", token: " abc " },
      shortcuts: { popOut: "Alt+P", clickThrough: "", hide: 4 },
      overlay: { captureMode: "hide", byDisplay: { "1": { x: 1, y: 2, width: 300, height: 200, opacity: 0.05 }, "2": { x: 1 } } },
    });
    expect(s.port).toBe(7800);
    expect(s.remote).toEqual({ host: "192.168.1.20:7777", token: "abc" });
    expect(s.shortcuts).toEqual({ ...DEFAULT_SHORTCUTS, popOut: "Alt+P", clickThrough: "" });
    expect(s.overlay.captureMode).toBe("hide");
    expect(s.overlay.byDisplay).toEqual({ "1": { x: 1, y: 2, width: 300, height: 200, opacity: 0.2 } });
  });
  it("refuses a port out of range", () => {
    expect(parseSettings({ port: 70000 }).port).toBe(7777);
    expect(parseSettings({ port: 7.5 }).port).toBe(7777);
  });
  it("default shortcuts are the review's", () => {
    expect(defaultSettings().shortcuts).toEqual({ popOut: "CmdOrCtrl+Alt+Shift+O", clickThrough: "CmdOrCtrl+Alt+Shift+T", hide: "CmdOrCtrl+Alt+Shift+H", capture: "CmdOrCtrl+Alt+Shift+C" });
  });
});

describe("hosts and pairing links", () => {
  it("normalizes hosts with the default port", () => {
    expect(normalizeHost("192.168.1.20")).toBe("192.168.1.20:7777");
    expect(normalizeHost("mac.local:7800")).toBe("mac.local:7800");
    expect(normalizeHost("http://10.0.0.2:7777/pair")).toBe("10.0.0.2:7777");
    expect(normalizeHost("")).toBeNull();
    expect(normalizeHost("ftp://x")).toBeNull();
  });
  it("reads a livepad://pair link", () => {
    expect(parsePairLink("livepad://pair?host=192.168.1.20%3A7777&name=mac.local%3A7777&token=abc123")).toEqual({ host: "192.168.1.20:7777", token: "abc123" });
  });
  it("reads a web address with the token in its hash", () => {
    expect(parsePairLink("http://192.168.1.20:7777/#token=abc123")).toEqual({ host: "192.168.1.20:7777", token: "abc123" });
  });
  it("refuses other text", () => {
    expect(parsePairLink("hello")).toBeNull();
    expect(parsePairLink("livepad://pair?host=x")).toBeNull();
    expect(parsePairLink("http://192.168.1.20:7777/")).toBeNull();
  });
  it("clamps opacity to 20 to 100 %", () => {
    expect(clampOpacity(0)).toBe(0.2);
    expect(clampOpacity(2)).toBe(1);
    expect(clampOpacity(0.5)).toBe(0.5);
    expect(clampOpacity(NaN)).toBe(1);
  });
});
