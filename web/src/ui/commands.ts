// What can be done to a design, a page and the empty canvas: one list each, the same from the top bar, the
// Gallery, the Pages sheet and a right-click (decision 14). Deleting asks nothing and offers Undo for 8 s.
import { titleFollows } from "../../../shared/src/title.js";
import type { Page, SessionState } from "../../../shared/src/protocol.js";
import { deleteOrder, projectNames } from "../logic/gallery.js";
import { HttpError, type Api, type SessionSummary } from "../net/api.js";
import { fs } from "../strings.features.js";
import { newId } from "./canvas.js";
import { button, h } from "./dom.js";
import type { FeatureContext } from "./features.js";
import { popoverAbove } from "./kit.js";
import type { MenuList } from "./menu.js";

export interface DesignRef {
  id: string;
  title: string;
  project?: string;
}

export interface CommandUi {
  exportPage(pageId: string): void;
  insertPicture(at?: { x: number; y: number }): void;
  paste(at?: { x: number; y: number }): void;
  newDesign(anchor?: HTMLElement): void;
  /** the list of designs changed */
  changed(): void;
}

export class Commands {
  constructor(
    private ctx: FeatureContext,
    private api: Api,
    private ui: CommandUi,
  ) {}

  // ---- designs ----

  designMenu(d: DesignRef, anchor: HTMLElement, rename: () => void): MenuList {
    const open = this.ctx.state()?.id === d.id;
    if (this.ctx.local) return [{ id: "rename", label: fs.cmd.rename, icon: "edit", run: rename }];
    return [
      { id: "rename", label: fs.cmd.rename, icon: "edit", run: rename },
      open && !titleFollows(this.ctx.state()!) && { id: "auto-title", label: fs.cmd.autoTitle, icon: "edit", run: () => void this.ctx.conn.send({ v: 1, type: "session.update", autoTitle: true }) },
      { id: "new", label: fs.cmd.newDesign, icon: "new_design", run: () => this.ui.newDesign() },
      { id: "duplicate", label: fs.cmd.duplicate, icon: "copy", run: () => void this.duplicate(d) },
      { id: "move", label: fs.cmd.move, icon: "folder", run: () => void this.moveUi([d], anchor) },
      open && { id: "export", label: fs.cmd.export, icon: "download", run: () => this.ui.exportPage(this.ctx.state()!.currentPageId) },
      null,
      { id: "delete", label: fs.cmd.deleteDesign, icon: "trash", danger: true, run: () => void this.deleteDesigns([d.id]) },
    ];
  }

  fail(e: unknown): void {
    this.ctx.toast(e instanceof HttpError ? fs.gallery.failed : fs.offline.unreachable, "warn");
  }

  async rename(id: string, title: string): Promise<void> {
    // the open one also works while the computer is away
    if (this.ctx.state()?.id === id) this.ctx.conn.send({ v: 1, type: "session.update", title });
    else
      try {
        await this.api.updateSession(id, { title });
      } catch (e) {
        this.fail(e);
      }
    this.ui.changed();
  }

  async duplicate(d: DesignRef): Promise<void> {
    try {
      const made = await this.api.duplicateSession(d.id);
      this.ui.changed();
      this.ctx.toast(fs.cmd.duplicated(made.title), "info", { label: fs.gallery.open, run: () => this.ctx.joinSession(made.id) });
    } catch (e) {
      this.fail(e);
    }
  }

  async deleteDesigns(ids: string[]): Promise<void> {
    const openId = this.ctx.state()?.id;
    const gone: string[] = [];
    try {
      for (const id of deleteOrder(ids, openId)) {
        await this.api.deleteSession(id);
        gone.push(id);
      }
    } catch (e) {
      this.fail(e);
    }
    this.ui.changed();
    if (!gone.length) return;
    this.ctx.toast(gone.length === 1 ? fs.cmd.deleted : fs.cmd.deletedN(gone.length), "info", {
      label: fs.cmd.undo,
      run: () => void this.restore(gone, openId && gone.includes(openId) ? openId : undefined),
    });
  }

  async restore(ids: string[], openId?: string): Promise<void> {
    try {
      for (const id of ids) await this.api.restoreSession(id);
      if (openId) this.ctx.joinSession(openId);
    } catch (e) {
      this.fail(e);
    }
    this.ui.changed();
  }

  /** The projects there are, none, and a line for a new one. */
  async moveUi(designs: DesignRef[], anchor: HTMLElement): Promise<void> {
    let list: SessionSummary[];
    try {
      list = await this.api.sessions();
    } catch (e) {
      return this.fail(e);
    }
    const now = designs.every((d) => d.project === designs[0]!.project) ? (designs[0]!.project ?? "") : null;
    let close = () => {};
    const move = async (project: string) => {
      close();
      if (project === now) return;
      try {
        for (const d of designs) {
          if (this.ctx.state()?.id === d.id) this.ctx.conn.send({ v: 1, type: "session.update", project });
          else await this.api.updateSession(d.id, { project });
        }
        this.ctx.toast(project ? fs.cmd.moved(project) : fs.cmd.movedOut);
      } catch (e) {
        this.fail(e);
      }
      this.ui.changed();
    };
    const row = (label: string, value: string) => button(label, () => void move(value), { class: "lp-menu-item", role: "radio", "aria-checked": String(now === value), "data-project": value });
    const input = h("input", { type: "text", placeholder: fs.cmd.newProject, "aria-label": fs.cmd.newProject });
    const form = h("form", { class: "lp-move-new" }, input);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (input.value.trim()) void move(input.value.trim());
    });
    const names = projectNames(list);
    const box = h("div", { class: "lp-move", role: "radiogroup", "aria-label": fs.cmd.move }, ...names.map((p) => row(p, p)), names.length ? row(fs.gallery.noProject, "") : null, form);
    close = popoverAbove(anchor.isConnected ? anchor : document.body, box);
    if (!names.length) input.focus();
  }

  // ---- pages ----

  pageMenu(s: SessionState, p: Page, rename: () => void): MenuList {
    const i = s.pages.findIndex((x) => x.id === p.id);
    const ink = this.onPage(s, p.id);
    return [
      { id: "rename", label: fs.cmd.rename, icon: "edit", run: rename },
      { id: "add", label: fs.cmd.addAfter, icon: "add", run: () => this.addPage(p.id) },
      { id: "duplicate", label: fs.cmd.duplicate, icon: "copy", run: () => this.duplicatePage(p.id) },
      null,
      i > 0 && { id: "earlier", label: fs.cmd.earlier, icon: "arrow_left", run: () => void this.ctx.conn.send({ v: 1, type: "page.move", pageId: p.id, index: i - 1 }) },
      i < s.pages.length - 1 && { id: "later", label: fs.cmd.later, icon: "arrow_right", run: () => void this.ctx.conn.send({ v: 1, type: "page.move", pageId: p.id, index: i + 1 }) },
      null,
      !this.ctx.local && { id: "export", label: fs.cmd.export, icon: "download", run: () => this.ui.exportPage(p.id) },
      (ink.ids.length > 0 || ink.images.length > 0) && { id: "clear", label: fs.cmd.clear, icon: "layers_clear", run: () => this.clearPage(p.id) },
      { id: "delete", label: fs.cmd.deletePage, icon: "trash", danger: true, run: () => this.deletePage(p.id) },
    ];
  }

  canvasMenu(s: SessionState, at: { x: number; y: number }): MenuList {
    const ink = this.onPage(s, s.currentPageId);
    return [
      !this.ctx.local && !!navigator.clipboard?.read && { id: "paste", label: fs.cmd.paste, icon: "paste", run: () => this.ui.paste(at) },
      !this.ctx.local && { id: "insert", label: fs.cmd.insert, icon: "add_picture", run: () => this.ui.insertPicture(at) },
      { id: "add", label: fs.cmd.newPage, icon: "add", run: () => this.addPage(s.currentPageId) },
      null,
      (ink.ids.length > 0 || ink.images.length > 0) && { id: "clear", label: fs.cmd.clear, icon: "layers_clear", run: () => this.clearPage(s.currentPageId) },
    ];
  }

  private onPage(s: SessionState, pageId: string): { ids: string[]; images: string[] } {
    return { ids: s.strokes.filter((x) => x.pageId === pageId).map((x) => x.id), images: (s.images ?? []).filter((x) => x.pageId === pageId).map((x) => x.id) };
  }

  renamePage(pageId: string, title: string): void {
    this.ctx.conn.send({ v: 1, type: "page.rename", pageId, title });
  }

  /** A new page right after [afterId], or at the end, and opened. */
  addPage(afterId?: string): void {
    const s = this.ctx.state();
    if (!s) return;
    const near = s.pages.find((p) => p.id === (afterId ?? s.currentPageId));
    const page = { id: newId("pg"), aspect: near?.aspect ?? 0.75 };
    const at = afterId ? s.pages.findIndex((p) => p.id === afterId) + 1 : s.pages.length;
    const last = at >= s.pages.length;
    this.ctx.conn.send({ v: 1, type: "page.add", page });
    if (!last) this.ctx.conn.send({ v: 1, type: "page.move", pageId: page.id, index: at });
    this.ctx.conn.send({ v: 1, type: "page.select", pageId: page.id });
  }

  private duplicatePage(pageId: string): void {
    const id = newId("pg");
    this.ctx.conn.send({ v: 1, type: "page.duplicate", pageId, newId: id });
    this.ctx.conn.send({ v: 1, type: "page.select", pageId: id });
  }

  clearPage(pageId: string): void {
    const s = this.ctx.state();
    if (!s) return;
    const { ids, images } = this.onPage(s, pageId);
    if (ids.length || images.length) this.ctx.conn.send({ v: 1, type: "stroke.erase", ids, ...(images.length ? { images } : {}) });
  }

  deletePage(pageId: string): void {
    const s = this.ctx.state();
    if (!s) return;
    const sid = s.id;
    const was = s.currentPageId === pageId;
    this.ctx.conn.send({ v: 1, type: "page.delete", pageId });
    this.ctx.toast(fs.cmd.deleted, "info", {
      label: fs.cmd.undo,
      run: () => {
        if (this.ctx.state()?.id !== sid) return;
        this.ctx.conn.send({ v: 1, type: "page.restore", pageId });
        if (was) this.ctx.conn.send({ v: 1, type: "page.select", pageId });
      },
    });
  }
}
