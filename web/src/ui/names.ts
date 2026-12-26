// Names editor, per project: name, look and picture, over the four names
// routes (protocol.md v1.1 HTTP, built by builder B). One PUT saves the list.
import { addName, cleanName, removeName, renameEntry, setLooks } from "../logic/names.js";
import type { Api, NameEntry } from "../net/api.js";
import { fs } from "../strings.features.js";
import { button, h, Sheet } from "./dom.js";
import type { FeatureContext } from "./features.js";

export class Names {
  readonly sheet = new Sheet("lp-names", fs.names.title);
  private list: NameEntry[] = [];
  private project = "";
  private unavailable = false;
  private loaded = false;
  private drawing = false;
  private turn = 0;
  private bust = String(Date.now());

  constructor(
    private ctx: FeatureContext,
    private api: Api,
  ) {}

  open(): void {
    this.project = this.ctx.state()?.project ?? "";
    this.sheet.setTitle(this.project ? `${fs.names.title} · ${this.project}` : fs.names.title);
    this.sheet.open();
    this.list = [];
    this.loaded = this.unavailable = false;
    this.render();
    if (this.project) void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.list = await this.api.names(this.project);
      this.unavailable = false;
      this.loaded = true;
    } catch {
      this.unavailable = true;
    }
    this.render();
  }

  private async save(next: NameEntry[]): Promise<void> {
    const prev = this.list;
    const turn = ++this.turn;
    this.list = next;
    this.render();
    try {
      const saved = await this.api.putNames(this.project, next);
      if (turn !== this.turn) return; // a newer save is on its way; this answer is older than the list here
      this.list = saved;
      this.render();
    } catch {
      this.list = prev;
      this.ctx.toast(fs.names.failed, "warn");
      this.render();
    }
  }

  /** A new name lands at the end of the list: bring it into view, ready for its look. */
  private show(name: string): void {
    const row = [...this.sheet.body.querySelectorAll<HTMLElement>("[data-name]")].find((r) => r.dataset.name === name);
    row?.scrollIntoView({ block: "center" });
    row?.querySelector("textarea")?.focus({ preventScroll: true });
  }

  private async upload(name: string, file: File): Promise<void> {
    try {
      await this.api.putNameImage(this.project, name, file);
      this.bust = String(Date.now());
      await this.load();
    } catch {
      this.ctx.toast(fs.names.failed, "warn");
    }
  }

  private async removePicture(name: string): Promise<void> {
    try {
      await this.api.deleteNameImage(this.project, name);
      await this.load();
    } catch {
      this.ctx.toast(fs.names.cannotRemovePicture, "warn");
    }
  }

  /** Draws the list again and keeps what is being typed: an answer may come back in the middle of a word. */
  private render(): void {
    const at = document.activeElement;
    const typing = (at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement) && this.sheet.body.contains(at) ? at : null;
    const rowOf = (e: Element) => e.closest<HTMLElement>("[data-name]")?.dataset.name;
    this.drawing = true;
    this.draw();
    this.drawing = false;
    if (!typing) return;
    const now = [...this.sheet.body.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")].find((e) => e.id === typing.id && e.className === typing.className && rowOf(e) === rowOf(typing));
    if (!now) return;
    now.value = typing.value;
    now.focus({ preventScroll: true });
    now.setSelectionRange(typing.selectionStart, typing.selectionEnd);
  }

  private draw(): void {
    if (!this.project) {
      this.sheet.body.replaceChildren(h("p", { class: "lp-empty" }, fs.names.noProject));
      return;
    }
    if (this.unavailable) {
      this.sheet.body.replaceChildren(h("p", { class: "lp-empty" }, fs.names.unavailable));
      return;
    }
    // no field before the list is here: an Add now would save a list of one over the whole list
    if (!this.loaded) {
      this.sheet.body.replaceChildren(h("p", { class: "lp-empty" }, fs.names.loading));
      return;
    }
    const rows = this.list.map((n) => this.row(n));
    const input = h("input", { type: "text", placeholder: fs.names.name, "aria-label": fs.names.name, id: "lp-name-new" });
    const add = h("form", { class: "lp-name-add" }, input, h("button", { type: "submit", class: "lp-primary" }, fs.names.add));
    add.addEventListener("submit", (e) => {
      e.preventDefault();
      const typed = cleanName(input.value);
      const next = addName(this.list, typed);
      const there = this.list.find((n) => n.name.toLowerCase() === typed.toLowerCase());
      if (next) {
        input.value = "";
        void this.save(next).then(() => this.show(typed));
      }
      else if (there) {
        this.ctx.toast(fs.names.taken(there.name), "info");
        this.show(there.name);
      }
    });
    this.sheet.body.replaceChildren(add, this.list.length ? h("div", { class: "lp-names" }, ...rows) : h("p", { class: "lp-empty" }, fs.names.empty));
  }

  private row(n: NameEntry): HTMLElement {
    const name = h("input", { type: "text", value: n.name, "aria-label": fs.names.name, class: "lp-name-name" });
    // on blur, not on change: text put back by render() is no change to the browser
    name.addEventListener("blur", () => {
      if (this.drawing || name.value === n.name) return;
      const next = renameEntry(this.list, n.name, name.value);
      if (next) void this.save(next);
      else name.value = n.name;
    });
    // a textarea so a long look wraps and stays readable; Enter ends the edit (one line)
    const looks = h("textarea", { rows: "2", placeholder: fs.names.looksHint, "aria-label": fs.names.looks, class: "lp-name-looks" });
    looks.value = n.looks ?? "";
    looks.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        looks.blur();
      }
    });
    looks.addEventListener("blur", () => {
      if (!this.drawing && looks.value.trim() !== (n.looks ?? "")) void this.save(setLooks(this.list, n.name, looks.value));
    });
    const file = h("input", { type: "file", accept: "image/*", hidden: "" });
    file.addEventListener("change", () => {
      const f = file.files?.[0];
      if (f) void this.upload(n.name, f);
    });
    const pic = n.image ? h("img", { src: this.api.nameImageUrl(this.project, n.name, this.bust), alt: "", class: "lp-name-pic" }) : h("span", { class: "lp-thumb-empty lp-name-pic" });
    const picActions = h(
      "div",
      { class: "lp-card-actions" },
      button(n.image ? fs.names.replace : fs.names.upload, () => file.click(), { "data-action": "picture" }),
      n.image
        ? button(fs.names.remove, () => void this.removePicture(n.name), { "data-action": "remove-picture" })
        : null,
      button(fs.names.deleteName, () => void this.save(removeName(this.list, n.name)), { class: "lp-danger", "aria-label": fs.names.removeName(n.name), "data-action": "remove-name" }),
    );
    return h("div", { class: "lp-name", "data-name": n.name }, pic, h("div", { class: "lp-name-fields" }, name, looks, picActions), file);
  }
}
