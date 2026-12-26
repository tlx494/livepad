// The left of the top bar: the Gallery, the design's name and the pages. A click on a name edits it in
// place; the small arrow beside it, or a right-click, opens its menu (decision 14).
import type { Page, SessionState } from "../../../shared/src/protocol.js";
import { strings } from "../strings.js";
import { fs } from "../strings.features.js";
import { editInPlace } from "./dom.js";
import type { Features } from "./features.js";
import { h, iconButton } from "./kit.js";
import { menuButton, menuOn, type MenuList } from "./menu.js";

export class TitleBar {
  readonly el = h("div", { class: "top-left" });
  private gallery = iconButton("gallery", strings.openGallery, { id: "gallery" });
  private title = h("button", { type: "button", class: "title", id: "title", title: strings.renameDesign });
  private pages = h("nav", { class: "pages", "aria-label": strings.pages });
  private drawn = "";

  constructor(
    private state: () => SessionState | null,
    private select: (pageId: string) => void,
    private features: () => Features,
    onGallery: (b: HTMLElement) => void,
  ) {
    this.gallery.onclick = () => onGallery(this.gallery);
    this.title.onclick = () => this.renameDesign();
    const design = (): MenuList => {
      const s = this.state();
      return s ? this.features().commands.designMenu(s, this.title, () => this.renameDesign()) : [];
    };
    menuOn(this.title, fs.cmd.designMenu, design);
    const arrow = menuButton("expand", fs.cmd.designMenu, design, { id: "title-menu" });
    const name = h("span", { class: "title-group" });
    name.append(this.title, arrow);
    this.el.append(this.gallery, name, this.pages);
  }

  private renameDesign(): void {
    const s = this.state();
    if (s) editInPlace(this.title, s.title, strings.renameDesign, (v) => void this.features().commands.rename(s.id, v));
  }

  render(s: SessionState): void {
    const key = JSON.stringify([s.title, s.currentPageId, s.pages.map((p) => [p.id, p.title])]);
    if (key === this.drawn || this.pages.querySelector(".lp-edit")) return;
    this.drawn = key;
    this.title.textContent = s.title || strings.untitled;
    document.title = `${s.title || strings.untitled} · ${strings.appName}`;
    const at = this.pages.contains(document.activeElement) ? ((document.activeElement as HTMLElement).dataset.page ?? "add") : null;
    const add = iconButton("add", strings.addPage, { id: "add-page" });
    add.onclick = () => this.features().commands.addPage();
    this.pages.replaceChildren(...s.pages.map((p, i) => this.page(p, i, p.id === s.currentPageId)), add);
    if (at) this.pages.querySelector<HTMLElement>(at === "add" ? "#add-page" : `[data-page="${at}"]`)?.focus();
    this.pages.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }

  private page(p: Page, i: number, current: boolean): HTMLElement {
    const name = p.title ?? strings.page(i + 1);
    const b = h("button", { type: "button", "aria-pressed": String(current), "data-page": p.id, title: name, "aria-label": name }, p.title ?? String(i + 1));
    const rename = () => {
      // a page that is not open is opened first, so the name he types is for the page he sees
      const at = this.pages.querySelector<HTMLElement>(`[data-page="${p.id}"]`);
      const done = () => {
        this.drawn = "";
        const s = this.state();
        if (s) this.render(s);
      };
      if (at) editInPlace(at, name, strings.renamePage, (v) => this.features().commands.renamePage(p.id, v), done);
    };
    const menu = (): MenuList => {
      const s = this.state();
      return s ? this.features().commands.pageMenu(s, p, rename) : [];
    };
    b.onclick = () => (current ? rename() : this.select(p.id));
    menuOn(b, fs.cmd.pageMenu, menu);
    if (!current) return b;
    const g = h("span", { class: "page-current" });
    g.append(b, menuButton("expand", fs.cmd.pageMenu, menu, { id: "page-menu" }));
    return g;
  }
}
