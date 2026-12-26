import { describe, expect, it } from "vitest";
import { appMenu, trayMenu, type MenuActions, type MenuItem, type MenuState } from "../src/main/menu.js";

const calls: string[] = [];
const a: MenuActions = {
  pairPhone: () => calls.push("pair"),
  connectOther: () => calls.push("connect"),
  useThisComputer: () => calls.push("useThis"),
  togglePop: () => calls.push("pop"),
  toggleClickThrough: () => calls.push("ct"),
  toggleHidden: () => calls.push("hide"),
  captureUnder: () => calls.push("cap"),
  showWindow: () => calls.push("show"),
  quit: () => calls.push("quit"),
};
const base: MenuState = {
  platform: "darwin",
  serverLocal: true,
  remote: false,
  poppedOut: false,
  clickThrough: false,
  overlayHidden: false,
  canPopOut: true,
  shortcuts: { popOut: "CmdOrCtrl+Alt+Shift+O", clickThrough: "CmdOrCtrl+Alt+Shift+T", hide: "", capture: "" },
};
const flat = (items: MenuItem[]): MenuItem[] => items.flatMap((i) => [i, ...flat(i.submenu ?? [])]);
const byId = (items: MenuItem[], id: string) => flat(items).find((i) => i.id === id);

describe("app menu", () => {
  it("offers pairing only when the server is on this computer", () => {
    expect(byId(appMenu(base, a), "pair")).toBeDefined();
    expect(byId(appMenu({ ...base, serverLocal: false, remote: true }, a), "pair")).toBeUndefined();
    expect(byId(appMenu({ ...base, serverLocal: false, remote: true }, a), "useThis")).toBeDefined();
  });
  it("has connect, the overlay toggles and quit", () => {
    const m = appMenu(base, a);
    for (const id of ["connect", "pop", "clickThrough", "hide", "capture", "quit"]) expect(byId(m, id), id).toBeDefined();
  });
  it("shows a shortcut without registering it a second time", () => {
    const pop = byId(appMenu(base, a), "pop")!;
    expect(pop).toMatchObject({ accelerator: "CmdOrCtrl+Alt+Shift+O", registerAccelerator: false });
    expect(byId(appMenu(base, a), "hide")!.accelerator).toBeUndefined();
  });
  it("Pop out turns into Pop in, toggles enable when popped out", () => {
    const off = appMenu(base, a);
    expect(byId(off, "pop")!.label).toBe("Pop out");
    expect(byId(off, "clickThrough")!.enabled).toBe(false);
    const on = appMenu({ ...base, poppedOut: true, clickThrough: true }, a);
    expect(byId(on, "pop")!.label).toBe("Pop in");
    expect(byId(on, "clickThrough")).toMatchObject({ enabled: true, checked: true, type: "checkbox" });
  });
});

describe("tray / menu-bar item", () => {
  it("carries the overlay toggles and they call the actions", () => {
    const m = trayMenu({ ...base, poppedOut: true }, a);
    calls.length = 0;
    for (const id of ["show", "pop", "clickThrough", "hide", "capture", "quit"]) byId(m, id)!.click!();
    expect(calls).toEqual(["show", "pop", "ct", "hide", "cap", "quit"]);
  });
  it("hidden overlay: Show overlay, no capture", () => {
    const m = trayMenu({ ...base, poppedOut: true, overlayHidden: true }, a);
    expect(byId(m, "hide")!.label).toBe("Show overlay");
    expect(byId(m, "capture")!.enabled).toBe(false);
  });
});
