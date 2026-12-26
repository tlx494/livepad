// Live canvas: renders the current page on three canvases, one over the other (paper and pictures, old ink,
// new ink with the lasso), so old ink can fade without drawing new ink again, and turns Pointer Events into protocol messages. Pen, mouse and one
// finger draw; two fingers move and zoom (logic/touch.ts); wheel pans,
// ctrl/cmd+wheel zooms.
import type { Page, PlacedImage, SessionState, Stroke, Tool } from "../../../shared/src/protocol.js";
import { shownImages, shownInk, shownUnderlay } from "../../../shared/src/layers.js";
import type { Connection } from "../net/connection.js";
import { hitStrokes, pointInPolygon } from "../logic/geometry.js";
import { PROGRESS_TTL_MS, ProgressSender, ProgressStrokes } from "../logic/progress.js";
import { StrokeBuilder, strokeRuns } from "../logic/stroke.js";
import { secondFingerPans, touchDown } from "../logic/touch.js";
import { Viewport } from "../logic/viewport.js";
import { theme, widthAt } from "../theme.js";
import { INITIAL_POINTER_AT } from "../logic/status.js";
import { PenPressure } from "../logic/pen.js";
import type { PagePicture, Rect } from "../host/host.js";
import { Ebb, ebbMode, HOLD_AFTER_MS } from "./ebb.js";

export type ToolName = "pen" | "highlighter" | "eraser" | "examine";

export interface ToolState {
  tool: ToolName;
  color: string;
  widthIdx: number;
}

/** Options for a view other than the main page (the overlay). */
export interface CanvasOptions {
  /** space around the page when fitting, in CSS px (default theme.pageMargin) */
  margin?: number;
  /** see-through window: no desk colour, the paper at paperAlpha */
  transparent?: () => boolean;
  /** alpha of the paper behind the ink, 0 to 1 (default 1) */
  paperAlpha?: () => number;
  /** alpha of the page's own picture (default 1); a picked option keeps its opacity */
  refAlpha?: () => number;
  /** the view left the fitted page (zoom or pan) or came back to it */
  onMoved?: (moved: boolean) => void;
}

export function newId(prefix: string): string {
  const b = crypto.getRandomValues(new Uint8Array(8));
  return `${prefix}_${Array.from(b, (x) => (x % 36).toString(36)).join("")}`;
}

export class CanvasView {
  readonly vp = new Viewport();
  lastPointerAt = INITIAL_POINTER_AT;
  pointerDown = false;
  private ctx: CanvasRenderingContext2D;
  /** paper, reference, picked option and placed pictures */
  private base: HTMLCanvasElement;
  /** ink from before the picked option */
  private oldInk: HTMLCanvasElement;
  private ebb: Ebb;
  private ebbTimer: ReturnType<typeof setTimeout> | undefined;
  private inkMemo: { key: unknown[]; ink: ReturnType<typeof shownInk> } | null = null;
  private baseKey = "";
  private oldKey: unknown[] = [];
  private loaded = 0;
  /** a placed picture being moved here: drawn like this until it is let go */
  preview: PlacedImage | null = null;
  /** asked first on every press. "take": not for the canvas. "tap": something was put away, so a mere tap draws no dot. */
  onPress: ((p: { x: number; y: number }, e: PointerEvent) => "take" | "tap" | undefined) | null = null;
  private tapOnly: { x: number; y: number } | null = null;
  /** performance.now() of the last pen, mouse or finger lift */
  private upAt = Number.NEGATIVE_INFINITY;
  private images = new Map<string, HTMLImageElement>();
  private builder: StrokeBuilder | null = null;
  private lasso: { x: number; y: number }[] | null = null;
  private lassoT0 = 0;
  private erasing: Set<string> | null = null;
  private touches = new Map<number, { x: number; y: number }>();
  /** the pointer that draws, erases or lassoes now */
  private activeId: number | null = null;
  private activeTouch: { x: number; y: number; moved: number } | null = null;
  private panning = false;
  private penAt = Number.NEGATIVE_INFINITY;
  private fittedFor = "";
  private reportedMoved = false;
  private raf = 0;
  /** ink in progress from other clients (stroke.progress) */
  readonly progress = new ProgressStrokes();
  private sender = new ProgressSender(50);
  private liveId = "";
  private paintListeners: (() => void)[] = [];
  private expiry: ReturnType<typeof setTimeout> | undefined;
  private pen = new PenPressure();
  /** the window the canvas lives in: a Document PiP window draws with its own frames */
  private view: Window & typeof globalThis;
  private reduced: MediaQueryList | undefined;

  constructor(
    private canvas: HTMLCanvasElement,
    private conn: Connection,
    private tools: () => ToolState,
    private imageUrl: (path: string) => string,
    private onActivity: () => void,
    private opts: CanvasOptions = {},
  ) {
    this.ctx = canvas.getContext("2d")!;
    this.view = (canvas.ownerDocument.defaultView ?? window) as Window & typeof globalThis;
    const under = (name: string) => {
      const c = canvas.ownerDocument.createElement("canvas");
      c.className = `${canvas.className} ${name}`.trim();
      c.style.pointerEvents = "none";
      c.setAttribute("aria-hidden", "true");
      canvas.before(c);
      return c;
    };
    this.base = under("lp-base");
    this.oldInk = under("lp-old-ink");
    this.ebb = new Ebb(this.oldInk);
    const wake = () => this.breathe();
    for (const t of ["focus", "blur"] as const) this.view.addEventListener(t, wake);
    canvas.ownerDocument.addEventListener("visibilitychange", wake);
    this.reduced = this.view.matchMedia?.("(prefers-reduced-motion: reduce)");
    this.reduced?.addEventListener?.("change", () => {
      this.oldKey = [];
      this.draw();
    });
    new this.view.ResizeObserver(() => {
      this.fittedFor = "";
      this.draw();
    }).observe(canvas);
    canvas.addEventListener("pointerdown", (e) => this.down(e));
    canvas.addEventListener("pointermove", (e) => this.move(e));
    canvas.addEventListener("pointerup", (e) => this.up(e));
    canvas.addEventListener("pointercancel", (e) => this.up(e));
    canvas.addEventListener("wheel", (e) => this.wheel(e), { passive: false });
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  get element(): HTMLCanvasElement {
    return this.canvas;
  }

  /** The shell's tool state (the same object the toolbar edits). */
  toolState(): ToolState {
    return this.tools();
  }

  /** Called after every paint (badges follow the page). */
  onPaint(fn: () => void): void {
    this.paintListeners.push(fn);
  }

  private get state(): SessionState | null {
    return this.conn.state;
  }

  private page(): Page | undefined {
    const s = this.state;
    return s?.pages.find((p) => p.id === s.currentPageId);
  }

  private local(e: PointerEvent | WheelEvent) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  // ---- input ----

  private down(e: PointerEvent): void {
    this.lastPointerAt = performance.now();
    this.onActivity();
    if (e.pointerType === "pen") this.penAt = performance.now();
    if (e.pointerType === "touch") {
      const at = this.local(e);
      this.touches.set(e.pointerId, at);
      this.canvas.setPointerCapture(e.pointerId);
      const act = touchDown({ fingers: this.touches.size, penDown: this.pointerDown && !this.activeTouch, sincePenMs: performance.now() - this.penAt });
      if (act === "pan" && !(this.activeTouch && !secondFingerPans(this.activeTouch.moved))) {
        this.dropLine(); // the first finger was the start of a pinch, not a line
        this.panning = true;
      }
      if (act !== "tool" || this.pointerDown) return;
      this.activeTouch = { ...at, moved: 0 };
    } else if (this.pointerDown) return;
    if (e.button !== 0 && !(e.pointerType === "pen" && e.button === 5)) return;
    if (e.ctrlKey && e.pointerType === "mouse") return; // the Mac's other right-click: a menu, not a line
    const page = this.page();
    if (!page) return;
    const press = this.onPress?.(this.vp.toPage(this.local(e).x, this.local(e).y), e);
    if (press === "take") return;
    this.tapOnly = press === "tap" ? this.local(e) : null;
    this.canvas.setPointerCapture(e.pointerId);
    this.activeId = e.pointerId;
    this.pointerDown = true;
    const ts = this.tools();
    // pen eraser end or the barrel button held = eraser
    const tool: ToolName = e.button === 5 || (e.buttons & 32) !== 0 ? "eraser" : ts.tool;
    const p = this.vp.toPage(this.local(e).x, this.local(e).y);
    const t = this.conn.clock.now();
    if (tool === "eraser") {
      this.erasing = new Set();
      this.erase(p);
    } else if (tool === "examine") {
      this.lasso = [p];
      this.lassoT0 = t;
    } else {
      const w = widthAt(ts.widthIdx);
      const width = tool === "highlighter" ? w * theme.highlighterWidthFactor : w;
      const color = ts.color;
      this.builder = new StrokeBuilder(page.id, tool as Tool, color, width);
      this.pen.end();
      for (const r of this.pen.push({ ...p, pressure: e.pressure, t, pointerType: e.pointerType })) this.builder.add(r, r.pressure, r.t, r.pointerType);
      this.liveId = newId("st");
      this.sender.reset();
      this.sendProgress();
    }
    this.draw();
  }

  private move(e: PointerEvent): void {
    if (e.pointerType === "pen") this.penAt = performance.now(); // hovering counts: the hand is down next to it
    if (e.pointerType === "touch") {
      if (this.panning) return this.touchMove(e);
      const l = this.local(e);
      this.touches.set(e.pointerId, l);
      const a = this.activeTouch;
      if (a && e.pointerId === this.activeId) a.moved = Math.max(a.moved, Math.hypot(l.x - a.x, l.y - a.y));
    }
    if (!this.pointerDown || e.pointerId !== this.activeId) return;
    this.lastPointerAt = performance.now();
    if (this.tapOnly && Math.hypot(this.local(e).x - this.tapOnly.x, this.local(e).y - this.tapOnly.y) > 4) this.tapOnly = null;
    const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
    for (const ev of events.length ? events : [e]) {
      const l = this.local(ev);
      const p = this.vp.toPage(l.x, l.y);
      if (this.builder) {
        for (const r of this.pen.push({ ...p, pressure: ev.pressure, t: this.conn.clock.toSession(ev.timeStamp), pointerType: ev.pointerType }))
          this.builder.add(r, r.pressure, r.t, r.pointerType, 0.5 / Math.max(this.vp.scale, 0.01));
      }
      else if (this.lasso) this.lasso.push(p);
      else if (this.erasing) this.erase(p);
    }
    if (this.builder) this.sendProgress();
    this.draw();
  }

  private up(e: PointerEvent): void {
    if (e.pointerType === "touch") {
      this.touches.delete(e.pointerId);
      if (this.touches.size === 0) this.panning = false;
    }
    if (!this.pointerDown || e.pointerId !== this.activeId) return;
    this.pointerDown = false;
    this.activeId = null;
    this.activeTouch = null;
    this.lastPointerAt = this.upAt = performance.now();
    if (this.tapOnly) return this.dropLine();
    this.commit();
  }

  /** The pen is up, or the window is about to go: what was being drawn, erased or lassoed is sent. */
  private commit(): void {
    const page = this.page();
    if (this.builder) for (const r of this.pen.end()) this.builder.add(r, r.pressure, r.t, r.pointerType);
    if (this.builder && this.builder.length > 0 && page) {
      this.sendProgress(true);
      const stroke = this.builder.finish(this.liveId || newId("st"));
      const op = { v: 1 as const, type: "stroke.add" as const, stroke };
      this.conn.send(op);
    }
    if (this.lasso && this.lasso.length < 3 && page) this.dismissSelection(this.lasso[0]!, page.id);
    if (this.lasso && this.lasso.length >= 3 && page) {
      const selection = { id: newId("sel"), pageId: page.id, polygon: this.lasso.map((p) => ({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 })), t0: this.lassoT0, t1: this.conn.clock.now() };
      const op = { v: 1 as const, type: "selection.add" as const, selection };
      this.conn.send(op);
    }
    if (this.erasing && this.erasing.size > 0) {
      const op = { v: 1 as const, type: "stroke.erase" as const, ids: [...this.erasing] };
      this.conn.send(op);
    }
    this.builder = null;
    this.lasso = null;
    this.erasing = null;
    this.onActivity();
    this.draw();
  }

  /** Ends a line under way as if the pen were up, so that closing the window loses nothing. */
  finish(): void {
    if (!this.pointerDown) return;
    this.pointerDown = false;
    this.activeId = null;
    this.activeTouch = null;
    if (this.tapOnly) return this.dropLine();
    this.commit();
  }

  /** Forget the line, lasso or erasing under way: nothing of it is sent. */
  private dropLine(): void {
    this.builder = null;
    this.lasso = null;
    this.erasing = null;
    this.pen.end();
    this.tapOnly = null;
    this.pointerDown = false;
    this.activeId = null;
    this.activeTouch = null;
    this.draw();
  }

  /** stroke.progress for the points added since the last one, at most 20 a second. */
  private sendProgress(force = false): void {
    const b = this.builder;
    if (!b || !this.liveId) return;
    const pts = this.sender.take(b.current, force ? Number.POSITIVE_INFINITY : performance.now());
    if (!pts) return;
    this.conn.send({ v: 1, type: "stroke.progress", id: this.liveId, pageId: b.pageId, tool: b.tool, color: b.color, width: b.width, points: pts });
  }

  /** A click (not a lasso) outside the open selection with Examine dismisses it. */
  private dismissSelection(p: { x: number; y: number }, pageId: string): void {
    const sel = this.state?.selections.filter((x) => x.pageId === pageId).slice(-1)[0];
    if (sel && !pointInPolygon(p, sel.polygon)) {
      const op = { v: 1 as const, type: "selection.remove" as const, id: sel.id };
      this.conn.send(op);
    }
  }

  private erase(p: { x: number; y: number }): void {
    const s = this.state;
    if (!s || !this.erasing) return;
    const { old, fresh } = this.ink(s);
    for (const id of hitStrokes([...old, ...fresh], s.currentPageId, p, theme.eraserRadius / Math.max(this.vp.scale, 0.01))) this.erasing.add(id);
  }

  private touchMove(e: PointerEvent): void {
    const prev = this.touches.get(e.pointerId);
    if (!prev) return;
    const cur = this.local(e);
    if (this.touches.size === 1) {
      this.vp.pan(cur.x - prev.x, cur.y - prev.y);
    } else if (this.touches.size === 2) {
      const other = [...this.touches.entries()].find(([id]) => id !== e.pointerId)![1];
      const d0 = Math.hypot(prev.x - other.x, prev.y - other.y);
      const d1 = Math.hypot(cur.x - other.x, cur.y - other.y);
      if (d0 > 0) this.vp.zoomAt((cur.x + other.x) / 2, (cur.y + other.y) / 2, d1 / d0);
      this.vp.pan((cur.x - prev.x) / 2, (cur.y - prev.y) / 2);
    }
    this.touches.set(e.pointerId, cur);
    this.lastPointerAt = performance.now();
    this.draw();
  }

  private wheel(e: WheelEvent): void {
    e.preventDefault();
    const l = this.local(e);
    if (e.ctrlKey || e.metaKey) this.vp.zoomAt(l.x, l.y, Math.exp(-e.deltaY / 300));
    else this.vp.pan(-e.deltaX, -e.deltaY);
    this.draw();
  }

  /** Fit the page to the view again (page change, or the user asks). */
  refit(): void {
    this.fittedFor = "";
    this.draw();
  }

  // ---- rendering ----

  private image(path: string | undefined): HTMLImageElement | undefined {
    if (!path) return undefined;
    const url = this.imageUrl(path);
    const name = url.split("?")[0]!; // the key in the address can change, the picture does not
    let img = this.images.get(name);
    if (!img) {
      img = new Image();
      img.onload = () => {
        this.loaded++;
        this.draw();
      };
      img.src = url;
      this.images.set(name, img);
    }
    return img.complete && img.naturalWidth > 0 ? img : undefined;
  }

  draw(): void {
    if (this.raf) return;
    this.raf = this.view.requestAnimationFrame(() => {
      this.raf = 0;
      this.paint();
    });
  }

  /** The page's visible ink, worked out again only when something it depends on changed. */
  private ink(s: SessionState): ReturnType<typeof shownInk> {
    const u = this.page()?.underlay;
    const key = [s, s.currentPageId, s.strokes, s.strokes.length, s.layers, u?.optionId, u?.hidden];
    if (!this.inkMemo || key.some((k, i) => k !== this.inkMemo!.key[i])) this.inkMemo = { key, ink: shownInk(s, s.currentPageId) };
    return this.inkMemo.ink;
  }

  /** The three canvases as one, for tests and pictures of the screen. */
  flat(): HTMLCanvasElement {
    const out = this.canvas.ownerDocument.createElement("canvas");
    out.width = this.canvas.width;
    out.height = this.canvas.height;
    const g = out.getContext("2d")!;
    g.drawImage(this.base, 0, 0);
    g.globalAlpha = Number(getComputedStyle(this.oldInk).opacity);
    g.drawImage(this.oldInk, 0, 0);
    g.globalAlpha = 1;
    g.drawImage(this.canvas, 0, 0);
    return out;
  }

  /** Every picture the page has asked for has come (or will not). */
  get complete(): boolean {
    return [...this.images.values()].every((i) => i.complete);
  }

  /** The page's rectangle in the window, CSS px; it may reach past the canvas when zoomed in. */
  place(): Rect | null {
    const page = this.page();
    if (!page) return null;
    this.now();
    const c = this.canvas.getBoundingClientRect();
    return { x: c.left + this.vp.ox, y: c.top + this.vp.oy, width: 1000 * this.vp.scale, height: (1000 / page.aspect) * this.vp.scale };
  }

  /** The page as it stands, in the window's own pixels: what of it can be seen, and where. */
  picture(): PagePicture | null {
    const full = this.place();
    const c = this.canvas.getBoundingClientRect();
    if (!full) return null;
    const x = Math.max(full.x, c.left);
    const y = Math.max(full.y, c.top);
    const width = Math.min(full.x + full.width, c.right) - x;
    const height = Math.min(full.y + full.height, c.bottom) - y;
    if (width < 1 || height < 1) return null;
    const dpr = this.canvas.width / c.width;
    const out = this.canvas.ownerDocument.createElement("canvas");
    out.width = Math.round(width * dpr);
    out.height = Math.round(height * dpr);
    out.getContext("2d")!.drawImage(this.flat(), (c.left - x) * dpr, (c.top - y) * dpr);
    const solid = (this.opts.paperAlpha?.() ?? 1) === 1;
    return {
      rect: { x, y, width, height },
      part: { x: (x - full.x) / full.width, y: (y - full.y) / full.height, width: width / full.width, height: height / full.height },
      image: solid ? out.toDataURL("image/jpeg", 0.95) : out.toDataURL("image/png"),
    };
  }

  /** Paint what is due at once, without waiting for the next frame. */
  private now(): void {
    if (this.raf) this.view.cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.paint();
  }

  private breathe(): void {
    const s = this.state;
    const doc = this.canvas.ownerDocument;
    const since = performance.now() - this.upAt;
    // a floating window never has the keyboard: there, being visible is being in front
    const front = !doc.hidden && (this.opts.transparent !== undefined || doc.hasFocus());
    this.ebb.set(ebbMode({ any: !!s && !!this.page() && this.ink(s).old.length > 0, reduced: this.reduced?.matches ?? false, penDown: this.pointerDown, sincePenMs: since, front }));
    clearTimeout(this.ebbTimer);
    if (!this.pointerDown && since < HOLD_AFTER_MS) this.ebbTimer = setTimeout(() => this.breathe(), HOLD_AFTER_MS - since + 20);
  }

  private paint(): void {
    const dpr = this.view.devicePixelRatio || 1;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const s = this.state;
    const page = this.page();
    if (s && page) {
      const fitKey = `${page.id}:${w}x${h}`;
      if (this.fittedFor !== fitKey && !(this.fittedFor.startsWith(page.id + ":") && this.pointerDown)) {
        this.vp.fit(w, h, page.aspect, this.opts.margin ?? theme.pageMargin);
        this.fittedFor = fitKey;
      }
      if (this.vp.moved !== this.reportedMoved) {
        this.reportedMoved = this.vp.moved;
        this.opts.onMoved?.(this.vp.moved);
      }
    }
    /** A canvas cleared, sized and, with a page, clipped to it in page units. */
    const begin = (c: HTMLCanvasElement, g: CanvasRenderingContext2D, clip = true) => {
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      g.save();
      if (!page) return;
      g.translate(this.vp.ox, this.vp.oy);
      g.scale(this.vp.scale, this.vp.scale);
      if (clip) {
        g.beginPath();
        g.rect(0, 0, 1000, 1000 / page.aspect);
        g.clip();
      }
    };
    const place = `${w}x${h}@${dpr}|${this.vp.ox},${this.vp.oy},${this.vp.scale}`;
    this.paintBase(s, page, place, begin, w, h);
    if (!s || !page) {
      for (const c of [this.oldInk, this.canvas]) {
        begin(c, c.getContext("2d")!);
        c.getContext("2d")!.restore();
      }
      this.oldKey = [];
      return this.breathe();
    }
    const ink = this.ink(s);
    const dashed = this.reduced?.matches ?? false;
    const oldKey = [ink.old, place, dashed, this.erasing ? this.erasing.size : -1];
    if (oldKey.some((k, i) => k !== this.oldKey[i])) {
      this.oldKey = oldKey;
      const g = this.oldInk.getContext("2d")!;
      begin(this.oldInk, g);
      for (const st of ink.old) if (!this.erasing?.has(st.id)) drawStroke(g, st, dashed);
      g.restore();
    }
    this.breathe();

    const ctx = this.ctx;
    begin(this.canvas, ctx);
    for (const st of ink.fresh) if (!this.erasing?.has(st.id)) drawStroke(ctx, st);
    const others = this.progress.visible(page.id, performance.now());
    for (const ls of others) drawStroke(ctx, { ...ls, points: ls.points });
    clearTimeout(this.expiry);
    if (others.length) this.expiry = setTimeout(() => this.draw(), PROGRESS_TTL_MS + 50);
    if (this.builder && !this.tapOnly) drawStroke(ctx, this.builder.finish("live"));

    const sel = s.selections.filter((x) => x.pageId === page.id).slice(-1)[0];
    const poly = this.lasso ?? sel?.polygon;
    if (poly && poly.length > 1) {
      ctx.beginPath();
      ctx.moveTo(poly[0]!.x, poly[0]!.y);
      for (const p of poly.slice(1)) ctx.lineTo(p.x, p.y);
      ctx.closePath();
      ctx.fillStyle = theme.lassoFill;
      ctx.fill();
      ctx.setLineDash([8 / this.vp.scale, 6 / this.vp.scale]);
      ctx.strokeStyle = theme.selectionOutline;
      ctx.lineWidth = 1.5 / this.vp.scale;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
    for (const f of this.paintListeners) f();
  }

  /** The desk, the paper and every picture: drawn again only when one of them changed. */
  private paintBase(s: SessionState | null, page: Page | undefined, place: string, begin: (c: HTMLCanvasElement, g: CanvasRenderingContext2D, clip?: boolean) => void, w: number, h: number): void {
    const clear = this.opts.transparent?.() ?? false;
    const paper = this.opts.paperAlpha?.() ?? 1;
    const refAlpha = this.opts.refAlpha?.() ?? 1;
    const under = page && shownUnderlay(page);
    const underPath = under && (under.image ?? s!.rounds.flatMap((r) => r.options).find((o) => o.id === under.optionId)?.image);
    const placed = s && page ? shownImages(s, page.id).map((i) => (this.preview?.id === i.id ? this.preview : i)) : [];
    const key = JSON.stringify([place, page?.id, page?.aspect, page?.refImage, underPath, under?.opacity, placed, clear, paper, refAlpha, theme.bg, theme.paperShadow, this.loaded]);
    if (key === this.baseKey) return;
    this.baseKey = key;
    const ctx = this.base.getContext("2d")!;
    begin(this.base, ctx, false);
    if (!clear) {
      ctx.save();
      ctx.resetTransform();
      ctx.fillStyle = theme.bg;
      ctx.fillRect(0, 0, this.base.width || w, this.base.height || h);
      ctx.restore();
    }
    if (page) {
      const pw = 1000;
      const ph = 1000 / page.aspect;
      ctx.shadowColor = theme.paperShadow;
      ctx.shadowBlur = clear ? 0 : 12;
      ctx.fillStyle = theme.paper;
      ctx.globalAlpha = paper;
      ctx.fillRect(0, 0, pw, ph);
      ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.rect(0, 0, pw, ph);
      ctx.clip();
      const contain = (path: string | undefined, alpha: number) => {
        const img = this.image(path);
        if (!img || alpha <= 0) return;
        const k = Math.min(pw / img.naturalWidth, ph / img.naturalHeight);
        const dw = img.naturalWidth * k;
        const dh = img.naturalHeight * k;
        ctx.globalAlpha = alpha;
        ctx.drawImage(img, (pw - dw) / 2, (ph - dh) / 2, dw, dh);
        ctx.globalAlpha = 1;
      };
      contain(page.refImage, refAlpha);
      if (under) contain(underPath, under.opacity);
      for (const im of placed) {
        const img = this.image(im.image);
        if (!img) continue;
        ctx.save();
        ctx.translate(im.x, im.y);
        ctx.rotate((im.rot * Math.PI) / 180);
        ctx.drawImage(img, -im.w / 2, -im.h / 2, im.w, im.h);
        ctx.restore();
      }
    }
    ctx.restore();
  }
}

/** Same look as the server's snapshot renderer: pressure-aware pen, translucent highlighter. `dashed`: old ink with Reduce Motion on. */
export function drawStroke(ctx: CanvasRenderingContext2D, s: Stroke, dashed = false): void {
  const pts = s.points;
  if (pts.length === 0) return;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  if (s.tool === "highlighter") {
    ctx.globalAlpha = theme.highlighterAlpha;
    ctx.lineWidth = s.width;
    ctx.beginPath();
    ctx.moveTo(pts[0]!.x, pts[0]!.y);
    for (const p of pts.slice(1)) ctx.lineTo(p.x, p.y);
    if (pts.length === 1) ctx.lineTo(pts[0]!.x + 0.01, pts[0]!.y);
    ctx.stroke();
    ctx.globalAlpha = 1;
    return;
  }
  if (dashed && pts.length > 1) {
    ctx.lineWidth = Math.max(1.5, s.width * 0.6);
    ctx.setLineDash([s.width + 5, s.width + 6]);
    ctx.beginPath();
    ctx.moveTo(pts[0]!.x, pts[0]!.y);
    for (const p of pts.slice(1)) ctx.lineTo(p.x, p.y);
    ctx.stroke();
    ctx.setLineDash([]);
    return;
  }
  const widthAt = (p: number) => Math.max(0.3, s.width * (theme.minPressureWidth + (1 - theme.minPressureWidth) * p));
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0]!.x, pts[0]!.y, widthAt(pts[0]!.p) / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  for (const r of strokeRuns(pts, s.width, theme.minPressureWidth)) {
    ctx.lineWidth = r.width;
    ctx.beginPath();
    ctx.moveTo(pts[r.from]!.x, pts[r.from]!.y);
    for (let i = r.from + 1; i <= r.to; i++) ctx.lineTo(pts[i]!.x, pts[i]!.y);
    ctx.stroke();
  }
}
