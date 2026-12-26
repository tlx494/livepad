// Keyboard shortcuts (logic/shortcuts.ts holds the map) and the "?" list.
import { isTextTarget, SHORTCUT_LIST, shortcutFor, stepPage, type ShortcutAction } from "../logic/shortcuts.js";
import { fs } from "../strings.features.js";
import type { ToolName } from "./canvas.js";
import { h, Sheet } from "./dom.js";
import type { FeatureContext } from "./features.js";

export class Shortcuts {
  readonly sheet = new Sheet("lp-shortcuts", fs.shortcuts.title);

  constructor(
    private ctx: FeatureContext,
    private extra: { closeMenu(): boolean },
  ) {
    window.addEventListener("keydown", (e) => {
      const a = shortcutFor(e, isTextTarget(document.activeElement as HTMLElement | null));
      if (!a) return;
      if (a.kind === "close") {
        if (this.extra.closeMenu() || Sheet.closeOpen()) e.preventDefault();
        return;
      }
      e.preventDefault();
      this.run(a);
    });
  }

  open(): void {
    const rows = SHORTCUT_LIST.map((r) => h("div", { class: "lp-key-row" }, h("span", { class: "lp-keys" }, ...r.keys.map((k) => h("kbd", {}, k))), h("span", {}, fs.shortcuts.labels[r.label] ?? r.label)));
    this.sheet.body.replaceChildren(h("div", { class: "lp-keys-list" }, ...rows), h("p", { class: "lp-empty" }, fs.shortcuts.note));
    this.sheet.open();
  }

  private clientId(): string {
    return sessionStorage.getItem("livepad.clientId") ?? "";
  }

  run(a: ShortcutAction): void {
    const s = this.ctx.state();
    switch (a.kind) {
      case "undo":
      case "redo":
        this.ctx.conn.send({ v: 1, type: a.kind, clientId: this.clientId() });
        return;
      case "send":
        // the button says so when it cannot; with nobody to send to there is no button
        document.querySelector<HTMLElement>("#send:not([hidden])")?.click();
        return;
      case "help":
        if (this.sheet.isOpen) this.sheet.close();
        else this.open();
        return;
      case "tool":
        this.setTool(a.tool);
        return;
      case "width": {
        const ts = this.ctx.canvas.toolState();
        const n = document.querySelectorAll("[data-width]").length || 3;
        this.setWidth(Math.min(n - 1, Math.max(0, ts.widthIdx + a.delta)));
        return;
      }
      case "page": {
        if (!s) return;
        const next = stepPage(
          s.pages.map((p) => p.id),
          s.currentPageId,
          a.delta,
        );
        if (next) this.ctx.conn.send({ v: 1, type: "page.select", pageId: next });
        return;
      }
    }
  }

  /** Through the shell's toolbar when it has the button (so it shows the change), else on the tool state. */
  private setTool(t: ToolName): void {
    if (this.ctx.tools) return this.ctx.tools.set({ tool: t });
    const b = document.querySelector<HTMLElement>(`[data-tool="${t}"]`);
    if (b) b.click();
    else this.ctx.canvas.toolState().tool = t;
  }

  private setWidth(i: number): void {
    if (this.ctx.tools) return this.ctx.tools.set({ widthIdx: i });
    const b = document.querySelector<HTMLElement>(`[data-width="${i}"]`);
    if (b) b.click();
    else this.ctx.canvas.toolState().widthIdx = i;
  }
}
