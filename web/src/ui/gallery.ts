// Gallery: every design with its picture, by project, with search, sort, Select and the Trash. The picture
// opens a design, its name is edited in place, "⋯" or a right-click has the rest (commands.ts).
import type { TrashItem } from "../../../shared/src/protocol.js";
import { daysLeft, galleryGroups, SORTS, type GallerySort } from "../logic/gallery.js";
import { markPaper } from "../logic/tile.js";
import type { Api, SessionSummary } from "../net/api.js";
import { strings } from "../strings.js";
import { fs } from "../strings.features.js";
import type { Commands } from "./commands.js";
import { button, editInPlace, h, Sheet } from "./dom.js";
import type { FeatureContext } from "./features.js";
import { icon, iconButton, popoverAbove } from "./kit.js";
import { menuButton, menuOn, type MenuList } from "./menu.js";
import { readPref } from "./settings.js";

const SORT_KEY = "livepad.gallerySort";

export class Gallery {
  readonly sheet = new Sheet("lp-gallery", fs.gallery.title);
  private list: SessionSummary[] = [];
  private trash: TrashItem[] = [];
  private view: "designs" | "trash" = "designs";
  /** the designs ticked in Select; null when not selecting */
  private ticked: Set<string> | null = null;
  private asked = 0;
  /** undefined until the first answer; false when the computer gave none */
  private answered: boolean | undefined;
  private sort: GallerySort = readPref(SORT_KEY, SORTS, "changed");
  private search = h("input", { type: "search", id: "lp-gallery-search", placeholder: fs.gallery.search, "aria-label": fs.gallery.search });
  private tools = h("div", { class: "lp-gallery-tools" });
  private cards = h("div", { class: "lp-gallery-cards" });
  private foot = h("div", { class: "lp-gallery-foot" });

  constructor(
    private ctx: FeatureContext,
    private api: Api,
    private commands: Commands,
    private newDesign: (anchor: HTMLElement) => void,
  ) {
    this.sheet.body.append(this.tools, this.cards, this.foot);
    this.search.addEventListener("input", () => this.renderCards());
    this.sheet.el.addEventListener("keydown", (e) => {
      if (e.target instanceof HTMLInputElement || (e.key !== "Delete" && e.key !== "Backspace") || this.view !== "designs") return;
      const one = (e.target as HTMLElement).closest<HTMLElement>("[data-card]")?.dataset.card;
      const ids = this.ticked ? [...this.ticked] : one ? [one] : [];
      if (!ids.length) return;
      e.preventDefault();
      e.stopPropagation();
      this.remove(ids);
    });
    this.sheet.onClose = () => this.reset();
  }

  private reset(): void {
    this.view = "designs";
    this.ticked = null;
    this.search.value = "";
  }

  open(): void {
    this.reset();
    this.sheet.open();
    this.render();
    void this.refresh();
  }

  async refresh(): Promise<void> {
    const turn = ++this.asked;
    try {
      const [list, trash] = await Promise.all([this.api.sessions(), this.api.trash()]);
      if (turn !== this.asked) return; // a newer answer is on its way
      this.list = list;
      this.trash = trash;
      this.answered = true;
    } catch {
      if (turn !== this.asked) return;
      this.answered = false; // keep what we have
    }
    if (this.ticked) for (const id of this.ticked) if (!this.list.some((s) => s.id === id)) this.ticked.delete(id);
    if (this.sheet.isOpen) this.render();
  }

  private remove(ids: string[]): void {
    this.ticked = null;
    void this.commands.deleteDesigns(ids);
  }

  private render(): void {
    if (this.cards.querySelector(".lp-edit")) return; // not under an edit in progress
    this.renderTools();
    this.renderCards();
  }

  private renderTools(): void {
    if (this.view === "trash") {
      const back = iconButton("arrow_left", fs.gallery.back, { id: "lp-trash-back" });
      back.onclick = () => this.show("designs");
      this.tools.replaceChildren(back, h("h3", {}, fs.gallery.trash));
      return;
    }
    if (this.ticked) {
      const n = this.ticked.size;
      const picked = this.list.filter((s) => this.ticked!.has(s.id));
      const move = iconButton("folder", fs.cmd.move, { id: "lp-move-selected" });
      move.onclick = () => void this.commands.moveUi(picked, move);
      const del = iconButton("trash", fs.cmd.delete, { id: "lp-delete-selected" });
      del.onclick = () => this.remove([...this.ticked!]);
      move.disabled = del.disabled = n === 0;
      this.tools.replaceChildren(h("h3", { role: "status" }, fs.gallery.selected(n)), move, del, button(fs.gallery.done, () => this.select(null), { class: "lp-text-btn", id: "lp-select-done" }));
      return;
    }
    const add = iconButton("new_design", strings.newDesign, { id: "lp-gallery-new" });
    add.onclick = () => this.newDesign(add);
    const sort = menuButton("sort", fs.gallery.sort, () =>
      SORTS.map((v) => ({
        id: v,
        label: fs.gallery.sorts[v],
        checked: v === this.sort,
        run: () => {
          this.sort = v;
          localStorage.setItem(SORT_KEY, v);
          this.renderCards();
        },
      })),
    { class: "lp-icon-btn", id: "lp-gallery-sort" });
    const select = button(fs.gallery.select, () => this.select(new Set()), { class: "lp-text-btn", id: "lp-select" });
    select.disabled = this.list.length === 0;
    const typing = document.activeElement === this.search;
    this.tools.replaceChildren(h("label", { class: "lp-search" }, icon("search", 18), this.search), sort, select, add);
    if (typing) this.search.focus();
  }

  private show(view: "designs" | "trash"): void {
    this.view = view;
    this.ticked = null;
    this.render();
    this.sheet.body.scrollTop = 0;
  }

  private select(t: Set<string> | null): void {
    this.ticked = t;
    this.render();
  }

  private renderCards(): void {
    if (this.view === "trash") return this.renderTrash();
    const groups = galleryGroups(this.list, this.ctx.state()?.id, this.sort, this.search.value);
    const body: HTMLElement[] = [];
    if (this.answered === false) body.push(h("p", { class: "lp-empty lp-danger", role: "status" }, fs.gallery.noAnswer));
    else if (!groups.length) body.push(h("p", { class: "lp-empty" }, this.answered === undefined ? fs.gallery.loading : this.list.length ? fs.gallery.noMatch : fs.gallery.empty));
    for (const g of groups) {
      // one group needs no heading, unless it is a project
      if (g.project || groups.length > 1) body.push(h("h3", { class: "lp-group" }, g.project ?? fs.gallery.noProject));
      body.push(h("div", { class: "lp-cards" }, ...g.sessions.map((s) => this.card(s, s.current))));
    }
    this.cards.replaceChildren(...body);
    const n = this.trash.length;
    const trash = button("", () => this.show("trash"), { class: "lp-text-btn", id: "lp-trash" });
    trash.append(icon("trash", 18), fs.gallery.trashN(n));
    this.foot.replaceChildren(...(n && !this.ticked ? [trash] : []));
  }

  private card(s: SessionSummary, current: boolean): HTMLElement {
    const title = s.title || fs.gallery.untitled;
    const ticked = this.ticked?.has(s.id);
    const open = h(
      "button",
      { type: "button", class: "lp-card-open", "aria-label": this.ticked ? fs.gallery.tick(title) : title, "aria-current": String(current), "data-session": s.id, ...(this.ticked ? { role: "checkbox", "aria-checked": String(ticked) } : {}) },
      s.thumb ? markPaper(h("img", { src: this.api.imageUrl(s.id, s.thumb), alt: "", loading: "lazy", draggable: "false" })) : null,
      ticked ? h("span", { class: "lp-tick" }, icon("check", 18)) : null,
    );
    open.addEventListener("click", () => {
      if (this.ticked) {
        if (ticked) this.ticked.delete(s.id);
        else this.ticked.add(s.id);
        this.render();
        this.cards.querySelector<HTMLElement>(`[data-session="${s.id}"]`)?.focus();
        return;
      }
      if (!current) this.ctx.joinSession(s.id);
      this.sheet.close();
    });
    const name = h("button", { type: "button", class: "lp-name-btn", title: strings.renameDesign }, title);
    const rename = () =>
      editInPlace(name, title, strings.renameDesign, (v) => {
        s.title = v;
        void this.commands.rename(s.id, v);
      }, () => this.render());
    name.addEventListener("click", rename);
    const menu = (): MenuList => {
      const list = this.commands.designMenu(s, name, rename);
      return current ? list : [{ id: "open", label: fs.gallery.open, icon: "page", run: () => open.click() }, ...list.filter((x) => !x || x.id !== "new")];
    };
    const day = new Date(this.sort === "created" ? s.createdAt : s.changedAt).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    const meta = s.pageCount > 1 ? `${day} · ${fs.gallery.pages(s.pageCount)}` : day;
    const card = h("div", { class: "lp-card", "data-card": s.id }, open, h("div", { class: "lp-caption" }, name, this.ticked ? null : menuButton("more", fs.gallery.actions(title), menu, { "data-action": "menu" })), h("span", { class: "lp-card-meta" }, meta));
    if (!this.ticked) menuOn(card, fs.cmd.designMenu, menu);
    return card;
  }

  // ---- the Trash ----

  private renderTrash(): void {
    this.foot.replaceChildren();
    if (!this.trash.length) return this.cards.replaceChildren(h("p", { class: "lp-empty" }, fs.gallery.trashEmpty));
    const cards = this.trash.map((t) => {
      const title = t.title || fs.gallery.untitled;
      const img = markPaper(h("img", { src: this.api.url(`/api/trash/${t.id}/thumb.jpg`), alt: "", loading: "lazy", draggable: "false" }));
      img.addEventListener("error", () => img.remove(), { once: true });
      const back = () => void this.commands.restore([t.id]);
      const menu = (): MenuList => [
        { id: "restore", label: fs.gallery.restore, icon: "restore", run: back },
        { id: "forget", label: fs.gallery.forever, icon: "trash", danger: true, run: () => this.askForever(t, card) },
      ];
      const card: HTMLElement = h(
        "div",
        { class: "lp-card", "data-trash": t.id },
        h("div", { class: "lp-card-open" }, img),
        h("div", { class: "lp-caption" }, h("span", { class: "lp-name-btn" }, title), menuButton("more", fs.gallery.actions(title), menu, { "data-action": "menu" })),
        h("div", { class: "lp-caption" }, h("span", { class: "lp-card-meta" }, fs.gallery.daysLeft(daysLeft(t.until, Date.now()))), button(fs.gallery.restore, back, { class: "lp-text-btn", "data-action": "restore" })),
      );
      menuOn(card, fs.gallery.trash, menu);
      return card;
    });
    this.cards.replaceChildren(h("div", { class: "lp-cards" }, ...cards));
  }

  private askForever(t: TrashItem, anchor: HTMLElement): void {
    const close = popoverAbove(
      anchor,
      h(
        "div",
        { class: "need" },
        h("span", {}, fs.gallery.confirmForever(t.title || fs.gallery.untitled)),
        button(fs.gallery.forever, async () => {
          close();
          try {
            await this.api.forgetSession(t.id);
          } catch (e) {
            this.commands.fail(e);
          }
          await this.refresh();
        }, { class: "lp-outline lp-danger", "data-confirm": "yes" }),
      ),
    );
  }
}
