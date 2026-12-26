// The app menu and the tray / menu-bar menu as plain templates (Electron's
// MenuItemConstructorOptions shape), built from the app's state so they test
// without Electron.

import { strings } from "./strings.js";

export interface MenuItem {
  label?: string;
  type?: "normal" | "separator" | "checkbox" | "submenu";
  checked?: boolean;
  enabled?: boolean;
  accelerator?: string;
  /** only shown in the menu, never registered (Electron menu option) */
  registerAccelerator?: boolean;
  role?: string;
  id?: string;
  submenu?: MenuItem[];
  click?: () => void;
}

export interface MenuState {
  platform: NodeJS.Platform;
  serverLocal: boolean;
  remote: boolean;
  poppedOut: boolean;
  clickThrough: boolean;
  overlayHidden: boolean;
  canPopOut: boolean;
  shortcuts: { popOut: string; clickThrough: string; hide: string; capture: string };
}

export interface MenuActions {
  pairPhone(): void;
  connectOther(): void;
  useThisComputer(): void;
  togglePop(): void;
  toggleClickThrough(): void;
  toggleHidden(): void;
  captureUnder(): void;
  showWindow(): void;
  quit(): void;
}

/** The overlay toggles, shared by the app menu, the tray and the Mac menu-bar item. */
export function overlayItems(s: MenuState, a: MenuActions): MenuItem[] {
  const acc = (v: string) => (v ? { accelerator: v, registerAccelerator: false } : {});
  return [
    { id: "pop", label: s.poppedOut ? strings.popIn : strings.popOut, enabled: s.poppedOut || s.canPopOut, click: a.togglePop, ...acc(s.shortcuts.popOut) },
    { id: "clickThrough", label: strings.clickThrough, type: "checkbox", checked: s.clickThrough, enabled: s.poppedOut, click: a.toggleClickThrough, ...acc(s.shortcuts.clickThrough) },
    { id: "hide", label: s.overlayHidden ? strings.showOverlay : strings.hideOverlay, enabled: s.poppedOut, click: a.toggleHidden, ...acc(s.shortcuts.hide) },
    { id: "capture", label: strings.captureUnder, enabled: s.poppedOut && !s.overlayHidden, click: a.captureUnder, ...acc(s.shortcuts.capture) },
  ];
}

function serverItems(s: MenuState, a: MenuActions): MenuItem[] {
  const items: MenuItem[] = [];
  if (s.serverLocal) items.push({ id: "pair", label: strings.pairPhone, click: a.pairPhone });
  items.push({ id: "connect", label: strings.connectOther, click: a.connectOther });
  if (s.remote) items.push({ id: "useThis", label: strings.useThisComputer, click: a.useThisComputer });
  return items;
}

export function appMenu(s: MenuState, a: MenuActions): MenuItem[] {
  const sep: MenuItem = { type: "separator" };
  const live: MenuItem[] = [...serverItems(s, a), sep, ...overlayItems(s, a), sep, { id: "quit", label: strings.quit, accelerator: "CmdOrCtrl+Q", click: a.quit }];
  const edit: MenuItem = {
    label: strings.menuEdit,
    submenu: [{ role: "undo" }, { role: "redo" }, sep, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }],
  };
  const view: MenuItem = { label: strings.menuView, submenu: [{ role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, sep, { role: "togglefullscreen" }] };
  const win: MenuItem = { label: strings.menuWindow, submenu: [{ role: "minimize" }, { role: "close" }] };
  return [{ label: strings.menuLivePad, submenu: live }, edit, view, win];
}

/** Tray (Windows) and menu-bar item (Mac): the window, the overlay toggles, quit. */
export function trayMenu(s: MenuState, a: MenuActions): MenuItem[] {
  return [
    { id: "show", label: strings.showWindow, click: a.showWindow },
    { type: "separator" },
    ...overlayItems(s, a),
    { type: "separator" },
    { id: "quit", label: strings.quit, click: a.quit },
  ];
}
