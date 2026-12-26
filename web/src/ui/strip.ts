// The option pictures beside the page. Drawn again only when something in them changed, so a picture does
// not blink, a click is not lost and the keyboard keeps its place while other messages stream in.
import { Pace } from "../logic/pace.js";
import type { SlotView } from "../logic/strip.js";
import { markPaper } from "../logic/tile.js";
import { strings } from "../strings.js";
import { h } from "./kit.js";
import { menuButton, menuOn, type MenuList } from "./menu.js";

export interface StripActions {
  imageUrl(path: string): string;
  pick(optionId: string | null): void;
  refine(optionId: string): void;
  /** right-click, and the "⋯" that shows on hover */
  menu(optionId: string, under: boolean, anchor: HTMLElement): MenuList;
}

export class StripView {
  readonly el = h("div", { class: "thumbs" });
  private drawn = "";
  private pace = new Pace();
  private coming = new Set<string>();
  /** why there are none is on screen already */
  explained = false;
  private imgs = new Map<number, { shown: HTMLImageElement; next?: HTMLImageElement | undefined }>();

  constructor(private act: StripActions) {}

  /** [empty] is the line shown with no options; [wait] explains the first empty slot (a cold GPU). */
  render(view: SlotView[], picked: string | undefined, empty: string, wait: string): void {
    const waitAt = wait ? view.findIndex((v) => v.pending && !v.image) : -1;
    this.time(view);
    const key = JSON.stringify([view, picked, view.length ? "" : empty, waitAt, this.explained]);
    if (key !== this.drawn) {
      this.drawn = key;
      const at = this.el.contains(document.activeElement) ? document.activeElement!.closest<HTMLElement>("[data-slot]")?.dataset.slot : undefined;
      const onRefine = document.activeElement?.classList.contains("refine");
      if (view.length === 0) this.el.replaceChildren(h("div", { class: "empty" }, empty));
      else if (view.every((v) => v.failed)) this.el.replaceChildren(h("div", { class: "empty failed-all" }, this.explained ? strings.allFailedKnown : strings.allFailed));
      else this.el.replaceChildren(...view.map((v, i) => this.cell(v, picked, i === waitAt)));
      if (at !== undefined) this.el.querySelector<HTMLElement>(`[data-slot="${at}"]${onRefine ? " .refine" : ""}`)?.focus();
    }
    const note = this.el.querySelector(".wait-note");
    if (note && note.textContent !== wait) note.textContent = wait;
  }

  /** Learns how long a picture takes, for the line that fills while one is on its way. */
  private time(view: SlotView[]): void {
    const now = performance.now();
    const pending = new Set(view.flatMap((v) => (v.pendingId ? [v.pendingId] : [])));
    for (const id of pending) this.pace.see(id, true, now);
    for (const id of this.coming) {
      if (pending.has(id)) continue;
      if (view.some((v) => v.optionId === id)) this.pace.see(id, false, now);
      else this.pace.drop(id);
    }
    this.coming = pending;
  }

  /** A line of its own in place of the options: no computer paired, or one that makes no pictures. */
  instead(why: string, node: () => HTMLElement): void {
    if (this.drawn === why) return;
    this.drawn = why;
    this.el.replaceChildren(node());
  }

  private cell(v: SlotView, picked: string | undefined, waits: boolean): HTMLElement {
    const under = !!v.optionId && v.optionId === picked;
    const name = under ? strings.optionUnder(v.slot + 1) : strings.optionLabel(v.slot + 1);
    const cell = h("div", {
      class: `thumb${v.pending ? " pending" : ""}${v.failed ? " failed" : ""}`,
      role: "button",
      tabindex: "0",
      "data-slot": String(v.slot),
      "data-option": v.optionId ?? "",
      "aria-pressed": String(under),
      "aria-label": name,
      title: v.prompt ?? name,
    });
    if (v.image) cell.append(this.img(v.slot, this.act.imageUrl(v.image)));
    if (v.pending) {
      cell.setAttribute("aria-busy", "true");
      if (waits) cell.classList.add("waits");
      else {
        // it goes on from where it was, however often the strip is drawn meanwhile
        const line = h("span", { class: "thumb-line", role: "img", "aria-label": strings.onItsWay });
        line.style.setProperty("--takes", `${Math.round(this.pace.expectedMs)}ms`);
        line.style.setProperty("--waited", `${-Math.round(this.pace.waited(v.pendingId ?? "", performance.now()))}ms`);
        cell.append(line);
      }
    }
    if (waits) cell.append(h("span", { class: "thumb-note wait-note" }));
    else if (v.failed) cell.append(h("span", { class: "thumb-note" }, strings.failed));
    else if (v.image && v.source === "claude") cell.append(h("span", { class: "thumb-note" }, strings.fromAi));
    if (!v.optionId) return cell;

    const optionId = v.optionId;
    const refine = h("button", { class: "refine", type: "button", title: strings.refine }, strings.refine);
    refine.onclick = (e) => {
      e.stopPropagation();
      this.act.refine(optionId);
    };
    const menu = () => this.act.menu(optionId, under, cell);
    const more = menuButton("more", strings.optionMenu(v.slot + 1), menu);
    cell.append(refine, more);
    menuOn(cell, strings.optionMenu(v.slot + 1), menu);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let long = false;
    cell.onpointerdown = (e) => {
      if (e.target !== cell && (e.target as HTMLElement).closest("button")) return;
      long = false;
      if (e.button !== 0) return;
      timer = setTimeout(() => {
        long = true;
        this.act.refine(optionId);
      }, 550);
    };
    cell.onpointerup = cell.onpointerleave = () => clearTimeout(timer);
    const pick = () => !long && this.act.pick(under ? null : optionId);
    cell.onclick = pick;
    cell.onkeydown = (e) => {
      if (e.target !== cell || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      long = false;
      pick();
    };
    return cell;
  }

  /** The slot's picture: the one before stays until the new one has loaded. */
  private img(slot: number, src: string): HTMLImageElement {
    const at = this.imgs.get(slot);
    const isFor = (i: HTMLImageElement | undefined) => i?.dataset.src === src;
    if (at && isFor(at.shown)) {
      at.next = undefined;
      return at.shown;
    }
    if (at && isFor(at.next)) return at.shown;
    const next = markPaper(h("img", { src, alt: "", draggable: "false", "data-src": src }));
    if (!at?.shown.naturalWidth) {
      this.imgs.set(slot, { shown: next });
      return next;
    }
    at.next = next;
    next.addEventListener("load", () => {
      if (at.next !== next) return; // a newer one has taken its place
      at.shown.replaceWith(next);
      at.shown = next;
      at.next = undefined;
    });
    return at.shown;
  }
}
