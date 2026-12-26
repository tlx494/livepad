// History: every round of the current page (GET .../rounds), newest first,
// grouped by round with time and mode. A click puts that option under the
// drawing (an ordinary option.pick); Refine on each; the picked one marked.
import type { Round, ServerMessage } from "../../../shared/src/protocol.js";
import { sessionStart, timecode } from "../logic/badges.js";
import { historyRounds, mergeRounds } from "../logic/history.js";
import { markPaper } from "../logic/tile.js";
import type { Api } from "../net/api.js";
import { fs } from "../strings.features.js";
import { button, h, Sheet } from "./dom.js";
import type { FeatureContext } from "./features.js";

const PAGE = 20;

export class History {
  readonly sheet = new Sheet("lp-history", fs.history.title);
  private fetched: Round[] = [];
  private forPage = "";
  private more = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private ctx: FeatureContext,
    private api: Api,
  ) {}

  open(): void {
    this.sheet.open();
    this.render();
    void this.load();
  }

  private async load(before?: number): Promise<void> {
    const s = this.ctx.state();
    if (!s) return;
    const pageId = s.currentPageId;
    try {
      const got = await this.api.rounds(s.id, pageId, before === undefined ? { limit: PAGE } : { limit: PAGE, before });
      if (this.ctx.state()?.currentPageId !== pageId) return;
      this.fetched = before === undefined || this.forPage !== pageId ? got : mergeRounds(this.fetched, got);
      this.forPage = pageId;
      this.more = got.length >= PAGE;
    } catch {
      /* route missing or offline: show what the state holds */
    }
    this.render();
  }

  onMessage(m: ServerMessage): void {
    if (!this.sheet.isOpen) return;
    if (m.type === "option.ready" || m.type === "round.started" || m.type === "state" || (m.type === "op" && m.op.type === "page.select")) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.load(), 300);
    } else if (m.type === "op" && m.op.type === "option.pick") this.render();
  }

  private render(): void {
    const s = this.ctx.state();
    if (!s) return;
    const page = s.pages.find((p) => p.id === s.currentPageId);
    const held = s.rounds.filter((r) => r.pageId === s.currentPageId);
    const rounds = historyRounds(mergeRounds(this.forPage === s.currentPageId ? this.fetched : [], held), page?.underlay?.optionId);
    const start = sessionStart(s) ?? rounds.at(-1)?.t ?? 0;
    if (rounds.length === 0) {
      this.sheet.body.replaceChildren(h("p", { class: "lp-empty" }, fs.history.empty));
      return;
    }
    const opacity = page?.underlay?.opacity ?? 1;
    const list = rounds.map((r) => {
      const grid = h("div", { class: "lp-history-grid" });
      for (const o of r.options) {
        const pick = h(
          "button",
          { type: "button", class: "lp-history-opt", "aria-pressed": String(o.picked), "data-option": o.id, "aria-label": o.picked ? fs.history.under : fs.history.pick(o.slot + 1) },
          markPaper(h("img", { src: this.api.imageUrl(s.id, o.image), alt: "", loading: "lazy", draggable: "false" })),
        );
        pick.addEventListener("click", () => this.ctx.conn.send({ v: 1, type: "option.pick", optionId: o.picked ? null : o.id, ...(o.picked ? {} : { opacity }) }));
        const refine = button(fs.history.refine, () => this.ctx.conn.send({ v: 1, type: "option.refine", optionId: o.id }), { class: "lp-small", "data-refine": o.id });
        grid.append(h("div", { class: "lp-history-cell" }, pick, refine));
      }
      return h("section", { class: "lp-round", "data-round": r.id }, h("h3", { class: "lp-group" }, h("span", { class: "lp-tnum" }, timecode(r.t, start)), ` · ${fs.history.mode[r.mode] ?? r.mode}`), grid);
    });
    const children: HTMLElement[] = list;
    if (this.more) children.push(button(fs.history.more, () => void this.load(this.fetched.at(-1)?.t), { class: "lp-wide" }));
    this.sheet.body.replaceChildren(...children);
  }
}
