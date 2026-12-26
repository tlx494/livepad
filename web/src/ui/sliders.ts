// The sliders beside the options (decisions 3 to 5): "How much to change" first, then the mood row the AI
// chose for this picture. The AI may swap a slider while he works, so nothing changes place: rows keep their
// height, new words fade over the old, and while the pointer is on the panel a swap waits.
import { newSteer, steerOf } from "../../../shared/src/steer.js";
import type { SessionState, Slider, Steer } from "../../../shared/src/protocol.js";
import { makeRoom, rowKey, towards } from "../logic/steer.js";
import { strings } from "../strings.js";
import { newId } from "./canvas.js";
import type { FeatureContext } from "./features.js";
import { h, icon, iconButton, popoverAbove, toast } from "./kit.js";
import { menuOn } from "./menu.js";

interface Row {
  el: HTMLElement;
  id: string;
  low: HTMLElement;
  high: HTMLElement;
  range: HTMLInputElement;
  mark: HTMLElement;
  lock: HTMLButtonElement;
  locked: boolean;
}

export class Sliders {
  private changeName = h("h2", {}, strings.steer.change);
  readonly el = h("section", { class: "steer", id: "steer", "aria-label": strings.steer.title });
  private change: Row;
  private mood = h("div", { class: "steer-mood" });
  private more = h("button", { type: "button", class: "lp-text-btn", id: "steer-more", "aria-haspopup": "dialog" }, strings.steer.more);
  private empty = h("p", { class: "steer-empty" }, strings.steer.empty);
  private rows: Row[] = [];
  private shown = "";
  private page = "";
  /** he asked for the next change of rows himself: it shows at once */
  private mine = false;
  private held: Steer | null = null;
  private refreshMore: (() => void) | null = null;
  /** the slider under his finger keeps his value whatever arrives */
  private dragging: string | null = null;

  constructor(private ctx: Pick<FeatureContext, "conn" | "state">) {
    this.change = this.row("change");
    this.change.low.textContent = strings.steer.low;
    this.change.high.textContent = strings.steer.high;
    this.change.range.setAttribute("aria-label", strings.steer.change);
    const first = h("div", { class: "steer-change" });
    first.append(this.changeName, this.change.el);
    const head = h("div", { class: "steer-head" });
    head.append(h("h2", {}, strings.steer.mood), this.more);
    this.mood.append(this.empty);
    this.el.append(first, head, this.mood);
    this.more.onclick = () => this.openMore();
    // what waited while he was on the panel comes in when he leaves it
    this.el.addEventListener("pointerleave", () => this.release());
    this.el.addEventListener("focusout", () => setTimeout(() => this.release(), 0));
  }

  private steer(s: SessionState | null | undefined): Steer | undefined {
    return s ? (steerOf(s, s.currentPageId) ?? newSteer(s.currentPageId)) : undefined;
  }

  onState(s: SessionState): void {
    const st = this.steer(s)!;
    const other = this.page !== st.pageId;
    this.page = st.pageId;
    this.set(this.change, { value: st.change.value, read: st.change.auto, locked: st.change.locked });
    this.changeName.textContent = st.change.locked ? strings.steer.stays(st.change.value) : strings.steer.change;
    const busy = !other && !this.mine && this.rows.length > 0 && (this.dragging !== null || this.inUse());
    const key = rowKey(st);
    if (key !== this.shown && busy) this.held = st;
    else if (key !== this.shown) this.place(st, other);
    for (const x of st.sliders) {
      const r = this.rows.find((q) => q.id === x.id);
      if (r) this.set(r, x);
    }
    this.empty.hidden = this.rows.length > 0;
    this.more.hidden = st.menu.length === 0 && st.sliders.length === 0;
    this.refreshMore?.();
  }

  /** Under the pointer, or reached with the keyboard. A slider he clicked keeps the focus after the pointer has gone; that is not use. */
  private inUse(): boolean {
    return this.el.matches(":hover") || !!this.el.querySelector(":focus-visible");
  }

  private release(): void {
    if (!this.held || this.dragging !== null || this.inUse()) return;
    const s = this.ctx.state();
    if (s) this.onState(s);
  }

  /** Row by row in place: the first slider stays first, a swapped one fades its words over. */
  private place(st: Steer, other: boolean): void {
    this.held = null;
    this.mine = false;
    this.shown = rowKey(st);
    while (this.rows.length > st.sliders.length) this.rows.pop()!.el.remove();
    st.sliders.forEach((x, i) => {
      let r = this.rows[i];
      const fresh = !r;
      if (!r) {
        r = this.row(x.id);
        this.rows.push(r);
        this.mood.append(r.el);
      }
      if (!fresh && r.low.textContent === x.low && r.high.textContent === x.high) {
        r.id = x.id;
        return;
      }
      r.id = x.id;
      r.low.textContent = x.low;
      r.high.textContent = x.high;
      r.range.setAttribute("aria-label", strings.steer.name(x.low, x.high));
      if (other) return;
      r.el.classList.remove("swap");
      void r.el.offsetWidth; // start the fade again
      r.el.classList.add("swap");
    });
  }

  private row(id: string): Row {
    const el = h("div", { class: "steer-row" });
    const low = h("span", { class: "steer-low" });
    const high = h("span", { class: "steer-high" });
    const track = h("div", { class: "steer-track" });
    const mark = h("i", { class: "steer-read", "aria-hidden": "true" });
    const range = h("input", { type: "range", min: "0", max: "100", step: "1" });
    track.append(mark, h("i", { class: "steer-handle", "aria-hidden": "true" }), range);
    const lock = h("button", { type: "button", class: "steer-lock" });
    el.append(low, high, track, lock);
    const r: Row = { el, id, low, high, range, mark, lock, locked: false };
    const send = () => {
      const value = Number(range.value);
      this.ctx.conn.send({ v: 1, type: "steer.set", pageId: this.page, ...(r.id === "change" ? { change: value } : { slider: { id: r.id, value } }) });
    };
    const reset = () => {
      if (!r.locked || r.id === "change") this.ctx.conn.send({ v: 1, type: "steer.reset", pageId: this.page, id: r.id });
    };
    const toggle = () => {
      if (!r.locked) toast(strings.steer.kept);
      this.ctx.conn.send({ v: 1, type: "steer.lock", pageId: this.page, id: r.id, locked: !r.locked });
    };
    range.addEventListener("pointerdown", () => (this.dragging = r.id));
    for (const t of ["pointerup", "pointercancel"] as const) range.addEventListener(t, () => setTimeout(() => (this.dragging = null), 0));
    range.addEventListener("input", () => this.look(r, Number(range.value)));
    range.addEventListener("change", send); // let go: a new round starts from here, not on the way
    range.addEventListener("dblclick", reset);
    lock.onclick = toggle;
    menuOn(el, strings.steer.title, () => [
      { id: "reset", label: strings.steer.reset, icon: "reset", run: reset },
      { id: "lock", label: r.locked ? strings.steer.unlock : strings.steer.lock, icon: r.locked ? "lock_open" : "lock", run: toggle },
      r.id !== "change" && !r.locked && { id: "remove", label: strings.steer.remove, icon: "close", run: () => this.remove(r.id) },
    ]);
    return r;
  }

  private set(r: Row, x: Pick<Slider, "value" | "read" | "locked">): void {
    r.mark.style.left = `${x.read}%`;
    r.mark.hidden = Math.abs(x.read - x.value) < 4; // under the handle it only thickens it
    if (this.dragging !== r.id) {
      r.range.value = String(x.value);
      this.look(r, x.value);
    }
    if (r.lock.childElementCount && r.locked === x.locked) return;
    r.locked = x.locked;
    r.el.classList.toggle("locked", x.locked);
    const label = x.locked ? strings.steer.unlock : strings.steer.lock;
    r.lock.replaceChildren(icon(x.locked ? "lock" : "lock_open", 18));
    r.lock.title = label;
    r.lock.setAttribute("aria-label", label);
    r.lock.setAttribute("aria-pressed", String(x.locked));
  }

  private look(r: Row, v: number): void {
    r.el.style.setProperty("--at", String(v));
    r.range.setAttribute("aria-valuetext", towards(r.low.textContent!, r.high.textContent!, v));
  }

  private remove(id: string): void {
    this.mine = true;
    this.ctx.conn.send({ v: 1, type: "steer.remove", pageId: this.page, id });
  }

  // ---- More: which sliders show, and one of his own ----

  private openMore(): void {
    if (this.refreshMore) return;
    const list = h("div", { class: "steer-list" });
    const input = h("input", { type: "text", placeholder: strings.steer.own, "aria-label": strings.steer.ownLabel, maxlength: "80" });
    const add = iconButton("add", strings.steer.add);
    add.setAttribute("type", "submit");
    const form = h("form", { class: "steer-own" });
    form.append(input, add);
    form.onsubmit = (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      this.mine = true;
      this.ctx.conn.send({ v: 1, type: "steer.custom", pageId: this.page, id: newId("sl"), text });
      input.value = "";
    };
    let drawn = "";
    const draw = () => {
      const st = this.steer(this.ctx.state());
      if (!st) return;
      const key = JSON.stringify([st.sliders.map((x) => [x.id, x.low, x.high, x.locked]), st.menu]);
      if (key === drawn) return;
      drawn = key;
      const room = makeRoom(st.sliders);
      const item = (x: { id: string; low: string; high: string }, on: boolean, off: boolean, run: () => void) => {
        const b = h("button", { type: "button", class: "lp-menu-item", role: "checkbox", "aria-checked": String(on), "data-steer": x.id });
        b.append(on ? icon("check", 18) : h("span", { class: "lp-menu-gap" }), h("span", {}, strings.steer.name(x.low, x.high)));
        b.disabled = off;
        b.onclick = run;
        return b;
      };
      const at = (document.activeElement as HTMLElement | null)?.dataset.steer;
      list.replaceChildren(
        ...st.sliders.map((x) => item(x, true, x.locked, () => this.remove(x.id))),
        ...st.menu.map((x) =>
          item(x, false, room.full && !room.replace, () => {
            this.mine = true;
            this.ctx.conn.send({ v: 1, type: "steer.use", pageId: this.page, menuId: x.id, ...(room.replace ? { replace: room.replace } : {}) });
          }),
        ),
      );
      if (at) list.querySelector<HTMLElement>(`[data-steer="${at}"]`)?.focus();
    };
    draw();
    this.refreshMore = draw;
    const box = h("div", { class: "steer-more-box" });
    box.append(list, form);
    popoverAbove(this.more, box, () => (this.refreshMore = null));
  }
}
