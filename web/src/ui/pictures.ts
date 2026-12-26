// The picture in hand on the page: a box to move it, corners to resize it, a knob to turn it, and its keys.
// A press anywhere else puts it down, and then the pen cannot push it; a right-click, a click with Examine or
// its row in Layers takes it up again.
import { shownImages } from "../../../shared/src/layers.js";
import type { PlacedImage } from "../../../shared/src/protocol.js";
import { changes, CORNERS, move, pictureAt, resize, rotate, stepZ, topZ, type Corner } from "../logic/pictures.js";
import { isTextTarget } from "../logic/shortcuts.js";
import { fs } from "../strings.features.js";
import { newId } from "./canvas.js";
import type { Commands } from "./commands.js";
import type { FeatureContext } from "./features.js";
import { h, icon } from "./kit.js";
import { openMenu, type MenuList } from "./menu.js";

export class Pictures {
  /** the box; the shell puts it over the canvas */
  readonly el = h("div", { class: "lp-pic", hidden: "", role: "group", tabindex: "-1", "aria-label": fs.pictures.box });
  private id: string | null = null;
  private drag: { pointer: number; from: PlacedImage; at: { x: number; y: number }; how: "move" | "turn" | Corner } | null = null;

  constructor(
    private ctx: FeatureContext,
    private commands: Commands,
  ) {
    for (const c of CORNERS) this.el.append(h("span", { class: `lp-pic-corner lp-pic-${c}`, "data-how": c }));
    const knob = h("span", { class: "lp-pic-turn", "data-how": "turn", title: fs.pictures.turn });
    knob.append(icon("rotate", 18));
    this.el.append(knob);
    this.el.addEventListener("pointerdown", (e) => this.down(e));
    this.el.addEventListener("pointermove", (e) => this.move(e));
    for (const t of ["pointerup", "pointercancel"] as const) this.el.addEventListener(t, (e) => this.up(e));
    this.el.addEventListener("wheel", (e) => {
      e.preventDefault();
      ctx.canvas.element.dispatchEvent(new WheelEvent("wheel", e));
    }, { passive: false });
    const canvas = ctx.canvas;
    canvas.onPaint(() => this.place());
    canvas.onPress = (p) => {
      if (canvas.toolState().tool === "examine") {
        const hit = pictureAt(this.list(), p);
        if (hit) {
          this.select(hit.id);
          return "take";
        }
      }
      if (!this.id) return undefined;
      this.select(null);
      return "tap";
    };
    for (const el of [canvas.element as HTMLElement, this.el])
      el.addEventListener("contextmenu", (e: MouseEvent) => {
        e.preventDefault();
        const s = ctx.state();
        if (!s) return;
        const p = this.point(e);
        const hit = pictureAt(this.list(), p);
        if (hit) this.select(hit.id);
        openMenu({ x: e.clientX, y: e.clientY }, hit ? fs.pictures.box : fs.cmd.canvasMenu, hit ? this.menu(hit.id) : commands.canvasMenu(s, p));
      });
    window.addEventListener("keydown", (e) => this.key(e), true);
  }

  get selected(): string | null {
    return this.id;
  }

  private list(): PlacedImage[] {
    const s = this.ctx.state();
    return s ? shownImages(s, s.currentPageId) : [];
  }

  private current(): PlacedImage | undefined {
    return this.id ? this.list().find((i) => i.id === this.id) : undefined;
  }

  private point(e: MouseEvent): { x: number; y: number } {
    const r = this.ctx.canvas.element.getBoundingClientRect();
    return this.ctx.canvas.vp.toPage(e.clientX - r.left, e.clientY - r.top);
  }

  select(id: string | null): void {
    if (id === this.id) return;
    this.id = id;
    this.place();
    if (id) this.el.focus({ preventScroll: true });
    else if (this.el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  }

  private place(): void {
    const im = this.ctx.canvas.preview ?? this.current();
    this.el.hidden = !im;
    if (!im) {
      this.id = null; // gone, hidden, or on another page
      return;
    }
    const { vp, element } = this.ctx.canvas;
    const c = vp.toScreen(im.x, im.y);
    const w = im.w * vp.scale;
    const t = im.h * vp.scale;
    Object.assign(this.el.style, { width: `${w}px`, height: `${t}px`, left: `${element.offsetLeft + c.x - w / 2}px`, top: `${element.offsetTop + c.y - t / 2}px`, transform: `rotate(${im.rot}deg)` });
  }

  // ---- by hand ----

  private down(e: PointerEvent): void {
    const im = this.current();
    if (e.button !== 0 || e.ctrlKey || !im) return;
    e.preventDefault();
    this.el.focus({ preventScroll: true });
    this.el.setPointerCapture(e.pointerId);
    const how = (e.target as HTMLElement).closest<HTMLElement>("[data-how]")?.dataset.how ?? "move";
    this.drag = { pointer: e.pointerId, from: im, at: this.point(e), how: how as Corner };
  }

  private move(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointer) return;
    const p = this.point(e);
    const next = d.how === "move" ? move(d.from, p.x - d.at.x, p.y - d.at.y) : d.how === "turn" ? rotate(d.from, p, e.shiftKey) : resize(d.from, d.how, p);
    this.ctx.canvas.preview = next;
    this.ctx.canvas.draw();
    this.place();
  }

  private up(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointer) return;
    this.drag = null;
    const to = this.ctx.canvas.preview;
    this.ctx.canvas.preview = null;
    if (to && e.type === "pointerup") this.update(d.from, to);
    this.ctx.canvas.draw();
  }

  private update(from: PlacedImage, to: PlacedImage): void {
    const c = changes(from, to);
    if (c) this.ctx.conn.send({ v: 1, type: "image.update", id: from.id, ...c });
  }

  // ---- by key ----

  private key(e: KeyboardEvent): void {
    const im = this.current();
    if (!im || this.drag || isTextTarget(document.activeElement as HTMLElement | null) || document.querySelector(".lp-menu-open, .lp-popover, .lp-sheet:not([hidden])")) return;
    const mod = e.metaKey || e.ctrlKey;
    const far = e.shiftKey ? 50 : 5;
    const step = ({ ArrowLeft: [-far, 0], ArrowRight: [far, 0], ArrowUp: [0, -far], ArrowDown: [0, far] } as Record<string, [number, number]>)[e.key];
    if (step && !mod) this.update(im, move(im, ...step));
    else if (e.key === "Delete" || e.key === "Backspace") this.remove(im.id);
    else if (mod && e.key.toLowerCase() === "d") this.duplicate(im.id);
    else if (!mod && (e.key === "Escape" || e.key === "Enter")) this.select(null);
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  // ---- what its menu does ----

  menu(id: string): MenuList {
    const list = this.list();
    const step = (dir: 1 | -1) => () => {
      for (const c of stepZ(this.list(), id, dir)) this.ctx.conn.send({ v: 1, type: "image.update", ...c });
    };
    return [
      { id: "duplicate", label: fs.cmd.duplicate, icon: "copy", run: () => this.duplicate(id) },
      stepZ(list, id, 1).length > 0 && { id: "forward", label: fs.pictures.forward, icon: "to_front", run: step(1) },
      stepZ(list, id, -1).length > 0 && { id: "back", label: fs.pictures.back, icon: "to_back", run: step(-1) },
      null,
      { id: "delete", label: fs.cmd.delete, icon: "trash", danger: true, run: () => this.remove(id) },
    ];
  }

  private duplicate(id: string): void {
    const s = this.ctx.state();
    const im = s?.images?.find((i) => i.id === id);
    if (!s || !im) return;
    const { hidden: _h, ...rest } = im;
    const image: PlacedImage = { ...rest, id: newId("im"), x: im.x + 36, y: im.y + 36, z: topZ(this.list()), t: Math.round(this.ctx.conn.clock.now()) };
    this.ctx.conn.send({ v: 1, type: "image.add", image });
    this.select(image.id);
  }

  private remove(id: string): void {
    this.ctx.conn.send({ v: 1, type: "image.remove", id });
    this.select(null);
  }
}
