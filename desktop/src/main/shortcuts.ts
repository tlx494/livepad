// Global shortcuts (decision 11). Registered from desktop.json, re-registered
// when it changes; a test instance on the Mac registers none so a builder can
// never take keys from somebody at work.

import type { Shortcuts } from "./settings.js";

export interface ShortcutApi {
  register(accelerator: string, fn: () => void): boolean;
  unregister(accelerator: string): void;
}

export type ShortcutAction = keyof Shortcuts;

export interface Registration {
  registered: Partial<Record<ShortcutAction, string>>;
  failed: Partial<Record<ShortcutAction, string>>;
}

export function shortcutsEnabled(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): boolean {
  if (env.LIVEPAD_NO_SHORTCUTS === "1") return false;
  return !(env.LIVEPAD_TEST === "1" && platform === "darwin");
}

/** Registers what it can; one taken by another app is reported, not fatal. */
export class ShortcutSet {
  private held: string[] = [];
  constructor(private api: ShortcutApi) {}

  apply(map: Shortcuts, actions: Record<ShortcutAction, () => void>, enabled: boolean): Registration {
    this.clear();
    const out: Registration = { registered: {}, failed: {} };
    if (!enabled) return out;
    for (const k of Object.keys(map) as ShortcutAction[]) {
      const acc = map[k];
      if (!acc) continue;
      let ok: boolean;
      try {
        ok = this.api.register(acc, actions[k]);
      } catch {
        ok = false;
      }
      if (ok) {
        this.held.push(acc);
        out.registered[k] = acc;
      } else out.failed[k] = acc;
    }
    return out;
  }

  clear(): void {
    for (const acc of this.held) this.api.unregister(acc);
    this.held = [];
  }
}

const MAC_SYMBOLS: Record<string, string> = { Ctrl: "⌃", Control: "⌃", Alt: "⌥", Option: "⌥", Shift: "⇧", Cmd: "⌘", Command: "⌘", Super: "⌘", Meta: "⌘" };
const MAC_ORDER = ["⌃", "⌥", "⇧", "⌘"];

/** "CmdOrCtrl+Alt+Shift+T" as the system writes it: "⌥⇧⌘T" on the Mac, "Ctrl+Alt+Shift+T" elsewhere. */
export function acceleratorLabel(acc: string, platform: NodeJS.Platform): string {
  if (!acc) return "";
  const parts = acc.split("+").map((p) => p.trim()).filter(Boolean);
  const mods: string[] = [];
  const keys: string[] = [];
  for (const p of parts) {
    let m = p;
    if (p === "CmdOrCtrl" || p === "CommandOrControl") m = platform === "darwin" ? "Cmd" : "Ctrl";
    if (["Cmd", "Command", "Super", "Meta"].includes(m) && platform !== "darwin") m = "Win";
    if (["Ctrl", "Control", "Alt", "Option", "Shift", "Cmd", "Command", "Super", "Meta", "Win"].includes(m)) mods.push(m);
    else keys.push(p.length === 1 ? p.toUpperCase() : p);
  }
  if (platform === "darwin") {
    const sym = [...new Set(mods.map((m) => MAC_SYMBOLS[m] ?? m))].sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b));
    return sym.join("") + keys.join("");
  }
  const order = ["Ctrl", "Control", "Alt", "Option", "Shift", "Win"];
  const norm = [...new Set(mods.map((m) => (m === "Control" ? "Ctrl" : m === "Option" ? "Alt" : m)))].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return [...norm, ...keys].join("+");
}
