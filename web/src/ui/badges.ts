// Badges (Mac view): a number at the top-left of each group of ink that has
// words, the same number at the start of the transcript line said with it,
// an empty badge on a line with no ink; hovering one highlights the other.
// Also sets each line's timecode (m:ss from the session's first event) and
// keeps emptied lines hidden.
import type { SessionState } from "../../../shared/src/protocol.js";
import { badgeMap, sessionStart, timecode, type BadgeMap } from "../logic/badges.js";
import { fs } from "../strings.features.js";
import { h } from "./dom.js";
import type { FeatureContext } from "./features.js";

export const BADGES_KEY = "livepad.badges";

export class Badges {
  readonly layer = h("div", { class: "lp-badge-layer", "aria-hidden": "true" });
  private map: BadgeMap = { strokes: [], segments: new Map() };
  private on: boolean;
  private observer: MutationObserver;
  private watched: HTMLElement | null = null;

  constructor(private ctx: FeatureContext) {
    const saved = localStorage.getItem(BADGES_KEY);
    this.on = saved ? saved === "on" : window.matchMedia?.("(pointer: fine)").matches !== false;
    this.observer = new MutationObserver(() => this.decorate());
    ctx.canvas.onPaint(() => this.position());
    // an emptied line: the shell keeps a non-empty edit only, so send the empty edit here
    document.addEventListener(
      "focusout",
      (e) => {
        const t = e.target as HTMLElement | null;
        const row = t?.closest?.<HTMLElement>("[data-segment]");
        if (!row || !t?.isContentEditable) return;
        const id = row.dataset.segment!;
        const seg = this.ctx.state()?.segments.find((x) => x.id === id);
        if (seg && seg.text && !(t.textContent ?? "").trim()) this.ctx.conn.send({ v: 1, type: "transcript.edit", segmentId: id, text: "" });
      },
      true,
    );
  }

  get enabled(): boolean {
    return this.on;
  }

  setEnabled(on: boolean): void {
    this.on = on;
    localStorage.setItem(BADGES_KEY, on ? "on" : "off");
    this.layer.hidden = !on;
    this.decorate();
    this.position();
  }

  onState(s: SessionState): void {
    this.map = badgeMap(s, s.currentPageId);
    this.watch();
    this.decorate();
    this.render();
  }

  private transcript(): HTMLElement | null {
    return document.getElementById("transcript");
  }

  private watch(): void {
    const t = this.transcript();
    if (t === this.watched) return;
    this.observer.disconnect();
    this.watched = t;
    if (t) this.observer.observe(t, { childList: true, subtree: true });
  }

  private render(): void {
    this.layer.hidden = !this.on;
    this.layer.replaceChildren(
      ...this.map.strokes.map((b) => {
        const e = h("span", { class: "lp-badge", "data-badge": String(b.n), "data-intent": b.intentId }, String(b.n));
        e.addEventListener("mouseenter", () => this.hot(b.n, true));
        e.addEventListener("mouseleave", () => this.hot(b.n, false));
        return e;
      }),
    );
    this.position();
  }

  private position(): void {
    if (!this.on || this.map.strokes.length === 0) return;
    const c = this.ctx.canvas;
    const r = c.element.getBoundingClientRect();
    const children = this.layer.children;
    this.map.strokes.forEach((b, i) => {
      const e = children[i] as HTMLElement | undefined;
      if (!e) return;
      const x = r.left + c.vp.ox + b.x * c.vp.scale;
      const y = r.top + c.vp.oy + b.y * c.vp.scale;
      const inside = x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      e.hidden = !inside;
      // badge sits just above-left of the ink's corner
      e.style.transform = `translate(${Math.round(x - 22)}px, ${Math.round(y - 22)}px)`;
    });
  }

  private hot(n: number, on: boolean): void {
    for (const e of document.querySelectorAll(`[data-badge="${n}"], [data-badges~="${n}"]`)) e.classList.toggle("lp-hot", on);
  }

  /** Badge, timecode and hidden state on the shell's transcript rows. */
  private decorate(): void {
    const t = this.transcript();
    const s = this.ctx.state();
    if (!t || !s) return;
    this.observer.disconnect();
    const start = sessionStart(s);
    const byId = new Map(s.segments.map((x) => [x.id, x]));
    for (const row of t.querySelectorAll<HTMLElement>("[data-segment]")) {
      const seg = byId.get(row.dataset.segment!);
      if (!seg) continue;
      row.hidden = seg.final && !seg.text && !!seg.edited;
      const time = row.querySelector(".time");
      if (time && start !== undefined) time.textContent = timecode(seg.t0, start);
      let badge = row.querySelector<HTMLElement>(":scope > .lp-tbadge");
      const nums = this.map.segments.get(seg.id);
      if (!this.on || nums === undefined) {
        badge?.remove();
        continue;
      }
      if (!badge) {
        badge = h("span", { class: "lp-tbadge" });
        badge.addEventListener("mouseenter", () => this.hotRow(badge!, true));
        badge.addEventListener("mouseleave", () => this.hotRow(badge!, false));
        row.prepend(badge);
      }
      const key = nums.join(" ");
      if (badge.dataset.badges !== key || badge.textContent !== (nums.join(",") || "")) {
        badge.dataset.badges = key;
        badge.textContent = nums.join(",");
        badge.classList.toggle("lp-empty-badge", nums.length === 0);
        badge.setAttribute("aria-label", nums.length ? nums.map(fs.badges.badge).join(", ") : fs.badges.none);
      }
    }
    this.observer.takeRecords();
    if (this.watched) this.observer.observe(this.watched, { childList: true, subtree: true });
  }

  private hotRow(badge: HTMLElement, on: boolean): void {
    for (const n of (badge.dataset.badges ?? "").split(" ").filter(Boolean)) this.hot(Number(n), on);
  }
}
