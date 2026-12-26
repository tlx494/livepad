// Pages sheet: a picture of every page. The picture opens it, the name is edited in place, and "⋯" or a
// right-click has the rest (commands.ts).
import { aiPageKey, shownImages, shownInk } from "../../../shared/src/layers.js";
import type { Page, SessionState } from "../../../shared/src/protocol.js";
import type { Api } from "../net/api.js";
import { strings } from "../strings.js";
import { fs } from "../strings.features.js";
import type { Commands } from "./commands.js";
import { button, editInPlace, h, Sheet } from "./dom.js";
import type { FeatureContext } from "./features.js";
import { menuButton, menuOn, type MenuList } from "./menu.js";

/** A cache key that changes when what the thumbnail shows changes. */
function pageKey(s: SessionState, p: Page): string {
  const ink = shownInk(s, p.id);
  const text = `${aiPageKey(s, p.id)}|${ink.old.length}|${p.underlay?.opacity ?? ""}|${shownImages(s, p.id).length}`;
  let n = 0;
  for (let i = 0; i < text.length; i++) n = (Math.imul(n, 31) + text.charCodeAt(i)) | 0;
  return (n >>> 0).toString(36);
}

export class Pages {
  readonly sheet = new Sheet("lp-pages", fs.pages.title);
  private lastSig = "";

  constructor(
    private ctx: FeatureContext,
    private api: Api,
    private commands: Commands,
  ) {}

  open(): void {
    this.sheet.open();
    this.lastSig = "";
    this.render();
  }

  onState(): void {
    if (this.sheet.isOpen) this.render();
  }

  private render(): void {
    const s = this.ctx.state();
    if (!s || this.sheet.body.querySelector(".lp-edit")) return; // not under an edit in progress
    const sig = `${s.id}|${s.currentPageId}|${s.pages.map((p) => `${p.id}:${p.title ?? ""}:${pageKey(s, p)}`).join(",")}`;
    if (sig === this.lastSig) return;
    this.lastSig = sig;
    const list = h("ol", { class: "lp-pages" });
    s.pages.forEach((p, i) => list.append(this.row(s, p, i)));
    this.sheet.body.replaceChildren(list, button(fs.pages.add, () => this.commands.addPage(), { class: "lp-outline", id: "lp-add-page" }));
  }

  private row(s: SessionState, p: Page, i: number): HTMLElement {
    const title = p.title || fs.pages.page(i + 1);
    const current = p.id === s.currentPageId;
    const open = h("button", { type: "button", class: "lp-page-thumb", "aria-current": String(current), "aria-label": title, "data-page-row": p.id, style: `aspect-ratio:${p.aspect}` });
    if (this.ctx.local) open.append(h("span", { class: "lp-thumb-empty" }));
    else {
      const thumb = h("img", { src: this.api.pageThumbUrl(s.id, p.id, pageKey(s, p)), alt: "", loading: "lazy", draggable: "false" });
      thumb.addEventListener("error", () => thumb.replaceWith(h("span", { class: "lp-thumb-empty" })), { once: true });
      open.append(thumb);
    }
    open.addEventListener("click", () => this.ctx.conn.send({ v: 1, type: "page.select", pageId: p.id }));
    const name = h("button", { type: "button", class: "lp-name-btn", title: strings.renamePage }, title);
    const rename = () =>
      editInPlace(name, title, strings.renamePage, (v) => this.commands.renamePage(p.id, v), () => {
        this.lastSig = "";
        this.render();
      });
    name.addEventListener("click", rename);
    const menu = (): MenuList => {
      const now = this.ctx.state();
      return now ? this.commands.pageMenu(now, p, rename) : [];
    };
    const row = h("li", { class: "lp-page" }, open, h("div", { class: "lp-caption" }, name, menuButton("more", fs.gallery.actions(title), menu, { "data-action": "menu" })));
    menuOn(row, fs.cmd.pageMenu, menu);
    return row;
  }
}
