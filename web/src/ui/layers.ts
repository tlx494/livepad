// The Layers panel (decision 12): newest on top, each row a small picture of only that layer, its name and an
// eye. It stays open while he draws, beside the page.
import type { PlacedImage, SessionState, Stroke } from "../../../shared/src/protocol.js";
import { layerRows, type LayerRow } from "../logic/layers.js";
import { strings } from "../strings.js";
import { fs } from "../strings.features.js";
import { theme } from "../theme.js";
import { drawStroke } from "./canvas.js";
import { h } from "./dom.js";
import type { FeatureContext } from "./features.js";
import { iconButton } from "./kit.js";
import { menuButton, menuOn, type MenuList } from "./menu.js";
import type { Pictures } from "./pictures.js";

const THUMB = 44;

export class Layers {
  readonly el = h("section", { class: "layers", id: "layers", hidden: "", "aria-label": fs.layers.title });
  private list = h("ol", {});
  private drawn = "";
  private imgs = new Map<string, HTMLImageElement>();
  private dragging = false;

  constructor(
    private ctx: Pick<FeatureContext, "conn" | "state">,
    private imageUrl: (path: string) => string,
    private pictures: Pictures,
    private setOpacity: (v: number) => void,
    private onShown: (on: boolean) => void,
  ) {
    const close = iconButton("close", fs.layers.close, { class: "lp-icon-btn small" });
    close.onclick = () => this.show(false);
    this.el.append(h("header", {}, h("h2", {}, fs.layers.title), close), this.list);
  }

  get open(): boolean {
    return !this.el.hidden;
  }

  show(on: boolean): void {
    this.el.hidden = !on;
    this.onShown(on);
    if (on) this.onState();
  }

  onState(): void {
    const s = this.ctx.state();
    if (!s || this.el.hidden || this.dragging) return;
    const rows = layerRows(s, s.currentPageId);
    const key = JSON.stringify([s.id, s.currentPageId, rows.map((r) => (r.kind === "ink" ? [r.id, r.hidden, r.newest, r.strokes.length, r.strokes.at(-1)?.id] : r.kind === "image" ? [r.id, r.hidden, r.image] : [r.optionId, r.hidden, r.opacity])), theme.paper]);
    if (key === this.drawn) return;
    this.drawn = key;
    const at = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-layer]")?.dataset.layer;
    this.list.replaceChildren(...rows.map((r) => this.row(s, r, rows)));
    if (at && this.el.contains(document.activeElement) === false) this.list.querySelector<HTMLElement>(`[data-layer="${at}"] .lp-eye`)?.focus({ preventScroll: true });
  }

  private name(s: SessionState, r: LayerRow, rows: LayerRow[]): string {
    if (r.kind === "picture") return fs.layers.picked;
    if (r.kind === "image") {
      const all = rows.filter((x) => x.kind === "image");
      return all.length > 1 ? fs.layers.imageN(all.length - all.indexOf(r)) : fs.layers.image;
    }
    if (r.newest) return rows.some((x) => x.kind === "ink" && !x.newest) ? fs.layers.newInk : fs.layers.ink;
    return fs.layers.inkRound(r.layer.n);
  }

  private row(s: SessionState, r: LayerRow, rows: LayerRow[]): HTMLElement {
    const page = s.pages.find((p) => p.id === s.currentPageId)!;
    const name = this.name(s, r, rows);
    const eye = iconButton(r.hidden ? "eye_off" : "eye", r.hidden ? fs.layers.show(name) : fs.layers.hide(name), { class: "lp-icon-btn small lp-eye", "aria-pressed": String(!r.hidden) });
    eye.onclick = () => this.ctx.conn.send({ v: 1, type: "layer.show", pageId: page.id, ids: [r.id], on: r.hidden });
    const thumb = h("canvas", { class: "lp-layer-pic", width: String(THUMB * 2), height: String(THUMB * 2), "aria-hidden": "true" });
    const strokes = r.kind === "ink" ? r.strokes : [];
    const img = r.kind === "image" ? r.image : undefined;
    const path = r.kind === "picture" ? (page.underlay?.image ?? s.rounds.flatMap((x) => x.options).find((o) => o.id === r.optionId)?.image) : img?.image;
    this.paint(thumb, page.aspect, strokes, img, path);
    const menu = (): MenuList => {
      if (r.kind === "image") return this.pictures.menu(r.id);
      if (r.kind === "picture") return [{ id: "takeoff", label: strings.underDrawingClear, icon: "close", run: () => this.ctx.conn.send({ v: 1, type: "option.pick", optionId: null }) }];
      if (r.newest) return [];
      return [
        { id: "merge", label: fs.layers.merge, icon: "merge", run: () => this.ctx.conn.send({ v: 1, type: "layer.merge", pageId: page.id, id: r.id }) },
        { id: "delete", label: fs.cmd.delete, icon: "trash", danger: true, run: () => this.ctx.conn.send({ v: 1, type: "layer.delete", pageId: page.id, id: r.id }) },
      ];
    };
    const text = h("span", { class: "lp-layer-name" }, name);
    const row = h("li", { class: `lp-layer${r.hidden ? " off" : ""}`, "data-layer": r.id }, thumb, text, menu().length ? menuButton("more", fs.gallery.actions(name), menu, { "data-action": "menu" }) : null, eye);
    if (r.kind === "image") {
      row.classList.add("lp-layer-take");
      row.addEventListener("click", (e) => !(e.target as HTMLElement).closest("button") && this.pictures.select(r.id));
    }
    if (menu().length) menuOn(row, name, menu);
    if (r.kind === "picture" && !r.hidden) {
      const range = h("input", { type: "range", class: "opacity-range", min: "0.1", max: "1", step: "0.01", value: String(r.opacity), "aria-label": strings.opacity, title: strings.opacity });
      range.addEventListener("input", () => {
        this.dragging = true;
        this.setOpacity(Number(range.value));
      });
      range.addEventListener("change", () => {
        this.dragging = false;
        this.onState();
      });
      row.append(range);
    }
    return row;
  }

  /** Only this layer, on the page's own paper; ink thick enough to see at this size. */
  private paint(c: HTMLCanvasElement, aspect: number, strokes: Stroke[], placed: PlacedImage | undefined, path: string | undefined): void {
    const g = c.getContext("2d");
    if (!g) return;
    const side = THUMB * 2;
    const k = Math.min(side / 1000, side / (1000 / aspect));
    const draw = (img?: HTMLImageElement) => {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.fillStyle = theme.paper;
      g.fillRect(0, 0, side, side);
      g.setTransform(k, 0, 0, k, (side - 1000 * k) / 2, (side - (1000 / aspect) * k) / 2);
      for (const st of strokes) drawStroke(g, { ...st, width: Math.max(st.width, 14) });
      if (!img) return;
      if (placed) {
        g.translate(placed.x, placed.y);
        g.rotate((placed.rot * Math.PI) / 180);
        g.drawImage(img, -placed.w / 2, -placed.h / 2, placed.w, placed.h);
        return;
      }
      const f = Math.min(1000 / img.naturalWidth, 1000 / aspect / img.naturalHeight);
      g.drawImage(img, (1000 - img.naturalWidth * f) / 2, (1000 / aspect - img.naturalHeight * f) / 2, img.naturalWidth * f, img.naturalHeight * f);
    };
    if (!path) return draw();
    let img = this.imgs.get(path);
    if (!img) {
      img = new Image();
      img.src = this.imageUrl(path);
      this.imgs.set(path, img);
    }
    if (img.complete && img.naturalWidth) return draw(img);
    draw();
    const loading = img;
    img.addEventListener("load", () => draw(loading), { once: true });
  }
}
