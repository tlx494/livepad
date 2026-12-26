import { describe, expect, it } from "vitest";
import { acceleratorLabel, shortcutsEnabled, ShortcutSet, type ShortcutApi } from "../src/main/shortcuts.js";
import { DEFAULT_SHORTCUTS } from "../src/main/settings.js";

class FakeShortcuts implements ShortcutApi {
  held = new Map<string, () => void>();
  taken = new Set<string>();
  register(acc: string, fn: () => void): boolean {
    if (this.taken.has(acc) || this.held.has(acc)) return false;
    this.held.set(acc, fn);
    return true;
  }
  unregister(acc: string): void {
    this.held.delete(acc);
  }
  press(acc: string): void {
    this.held.get(acc)?.();
  }
}

const noop = { popOut: () => {}, clickThrough: () => {}, hide: () => {}, capture: () => {} };

describe("shortcut registration", () => {
  it("registers all four and calls the action on press", () => {
    const f = new FakeShortcuts();
    const pressed: string[] = [];
    const set = new ShortcutSet(f);
    const r = set.apply({ ...DEFAULT_SHORTCUTS }, { popOut: () => pressed.push("pop"), clickThrough: () => pressed.push("ct"), hide: () => pressed.push("hide"), capture: () => pressed.push("cap") }, true);
    expect(Object.keys(r.registered).sort()).toEqual(["capture", "clickThrough", "hide", "popOut"]);
    f.press("CmdOrCtrl+Alt+Shift+T");
    f.press("CmdOrCtrl+Alt+Shift+C");
    expect(pressed).toEqual(["ct", "cap"]);
  });
  it("registers none when disabled (a test instance on the Mac)", () => {
    const f = new FakeShortcuts();
    const r = new ShortcutSet(f).apply({ ...DEFAULT_SHORTCUTS }, noop, false);
    expect(r).toEqual({ registered: {}, failed: {} });
    expect(f.held.size).toBe(0);
  });
  it("reports one taken by another app and keeps the rest", () => {
    const f = new FakeShortcuts();
    f.taken.add("CmdOrCtrl+Alt+Shift+H");
    const r = new ShortcutSet(f).apply({ ...DEFAULT_SHORTCUTS }, noop, true);
    expect(r.failed).toEqual({ hide: "CmdOrCtrl+Alt+Shift+H" });
    expect(f.held.size).toBe(3);
  });
  it("re-registers when desktop.json changes: old ones go, an empty one is off", () => {
    const f = new FakeShortcuts();
    const set = new ShortcutSet(f);
    set.apply({ ...DEFAULT_SHORTCUTS }, noop, true);
    const r = set.apply({ ...DEFAULT_SHORTCUTS, clickThrough: "Alt+F9", hide: "" }, noop, true);
    expect([...f.held.keys()].sort()).toEqual(["Alt+F9", "CmdOrCtrl+Alt+Shift+C", "CmdOrCtrl+Alt+Shift+O"]);
    expect(r.registered.hide).toBeUndefined();
    set.clear();
    expect(f.held.size).toBe(0);
  });
  it("survives a register call that throws (bad accelerator)", () => {
    const f: ShortcutApi = { register: () => { throw new Error("bad"); }, unregister: () => {} };
    expect(new ShortcutSet(f).apply({ ...DEFAULT_SHORTCUTS, popOut: "Nope++" }, noop, true).failed.popOut).toBe("Nope++");
  });
  it("a test instance registers none on the Mac, but does on Windows", () => {
    expect(shortcutsEnabled({ LIVEPAD_TEST: "1" }, "darwin")).toBe(false);
    expect(shortcutsEnabled({ LIVEPAD_TEST: "1" }, "win32")).toBe(true);
    expect(shortcutsEnabled({}, "darwin")).toBe(true);
    expect(shortcutsEnabled({ LIVEPAD_NO_SHORTCUTS: "1" }, "win32")).toBe(false);
  });
});

describe("acceleratorLabel", () => {
  it("writes the Mac symbols in the system's order", () => {
    expect(acceleratorLabel("CmdOrCtrl+Alt+Shift+T", "darwin")).toBe("⌥⇧⌘T");
    expect(acceleratorLabel("Ctrl+Shift+o", "darwin")).toBe("⌃⇧O");
  });
  it("writes Windows names", () => {
    expect(acceleratorLabel("CmdOrCtrl+Alt+Shift+T", "win32")).toBe("Ctrl+Alt+Shift+T");
    expect(acceleratorLabel("Super+F9", "win32")).toBe("Win+F9");
    expect(acceleratorLabel("", "win32")).toBe("");
  });
});
