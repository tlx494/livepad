// The overlay view (`?view=overlay`): the page edge to edge and nothing else
// until the pointer is over the window; then one compact bar in the Native
// look with the drawing controls and the window controls the host supports.
// The same view runs in the desktop app's floating window, in a Document PiP
// window and in a popup; each is its own client of the session.
import { onHostCommand } from "../host/commands.js";
import type { Page, ServerMessage, SessionState } from "../../../shared/src/protocol.js";
import { Connection } from "../net/connection.js";
import { readToken, tokenNow } from "../logic/token.js";
import { theme } from "../theme.js";
import { strings } from "../strings.js";
import { fs } from "../strings.features.js";
import { overlayStrings as s } from "../strings.overlay.js";
import { Api } from "../net/api.js";
import type { HostFrame, HostState, LivepadHost } from "../host/host.js";
import { claudeLine } from "../logic/status.js";
import { SlotMemory } from "../logic/strip.js";
import {
  captureBeforeSend,
  clampOpacity,
  clampTint,
  gripSize,
  pageRectInView,
  paperAlpha,
  parsePrefs,
  pictureAlpha,
  prefsText,
  presetSize,
  SIZE_PRESETS,
  TINT_MAX,
  TINT_MIN,
  tipPlace,
  windowControls,
  within,
  type BarControl,
  type CaptureResult,
  type Prefs,
} from "../logic/overlay.js";
import { onComputer, sendShown } from "../logic/host-side.js";
import { isRoundNotice, roundNews, speechTrouble, TroubleWatch, type Cause } from "../logic/trouble.js";
import { ks } from "../strings.keys.js";
import { lookAtKeys, speechWords, troubleWords } from "./trouble.js";
import { MicLine } from "./mic-line.js";
import { CanvasView, newId, type ToolName, type ToolState } from "./canvas.js";
import { Importer } from "./importer.js";
import { h, icon, iconButton as kitButton, outlineButton, type IconName } from "./kit.js";
import "../overlay.css";

export interface OverlayOptions {
  /** Container in the window's own document; the view fills it. */
  root: HTMLElement;
  host: LivepadHost;
  token: string;
  /** Session to join; null joins whatever the server opens. */
  sessionId: string | null;
  /** Origin of the server, e.g. http://localhost:7777 */
  baseUrl: string;
}

export interface OverlayMount {
  unmount(): void;
  readonly view: OverlayView;
}

const PREFS_KEY = "livepad.overlay";
/** Send does not wait longer than this for the picture */
const CAPTURE_WAIT_MS = 6000;
const HIDE_AFTER_MS = 500;
/** the pointer rests this long on a control before its name shows */
const TIP_AFTER_MS = 350;

/** The system draws its own tooltips under a window that stays on top, so nothing here has one. */
function iconButton(name: IconName, label: string, attrs: Record<string, string> = {}): HTMLButtonElement {
  const b = kitButton(name, label, { "data-tip": label, ...attrs });
  b.removeAttribute("title");
  return b;
}

interface MenuEntry {
  ctl: BarControl;
  icon: IconName;
  label: string;
  run(): void;
  /** it stays on until chosen again */
  on?: boolean;
}

/**
 * The overlay page itself (`/?view=overlay&session=<id>`, token in the hash
 * or already stored): what main.ts starts instead of the full shell.
 */
export function startOverlayPage(root: HTMLElement, host: LivepadHost, sessionId: string | null): OverlayMount | null {
  const token = readToken(location.hash, localStorage, (hh) => history.replaceState(null, "", location.pathname + location.search + hh));
  if (!token) {
    root.replaceChildren(h("div", { class: "lp-ov-unpaired" }));
    root.firstElementChild!.append(h("p", {}, strings.noToken));
    return null;
  }
  return mountOverlay({ root, host, token, sessionId, baseUrl: location.origin });
}

export function mountOverlay(o: OverlayOptions): OverlayMount {
  const view = new OverlayView(o);
  view.start();
  return { view, unmount: () => view.stop() };
}

export class OverlayView {
  readonly conn: Connection;
  canvas!: CanvasView;
  readonly doc: Document;
  readonly win: Window;
  private host: LivepadHost;
  private tools: ToolState = { tool: "pen", color: theme.inks[0]!, widthIdx: 1 };
  private prefs: Prefs;
  private sending = false;
  private slots = new SlotMemory();
  private thumbsDrawn = "";
  /** the AI status when Send was pressed here; null when nothing sent from here waits for an answer */
  private sentOver: { t: number | undefined } | null = null;
  private aiShown = "";
  /** a line about a fault keeps its place until then */
  private holdUntil = 0;
  private away = false;
  private awayTimer: ReturnType<typeof setTimeout> | undefined;
  private clientId = newId("ovl");

  // DOM
  readonly el: HTMLDivElement;
  private canvasEl: HTMLCanvasElement;
  /** the page and all that lies on it, inside the edge */
  private sheet: HTMLDivElement;
  private edge: HTMLDivElement;
  private tip: HTMLDivElement;
  private tipTimer: ReturnType<typeof setTimeout> | undefined;
  private bar: HTMLDivElement;
  private drawGroup: HTMLDivElement;
  private thumbs: HTMLDivElement;
  private moreBtn: HTMLButtonElement;
  private popInBtn: HTMLButtonElement;
  private drop: HTMLDivElement;
  private handle: HTMLButtonElement;
  private line: HTMLDivElement;
  private grip: HTMLButtonElement | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | undefined;
  private lineTimer: ReturnType<typeof setTimeout> | undefined;
  private dropFor: string | null = null;
  private offs: (() => void)[] = [];
  /** the words, in a row of their own under the page; a click goes back to the app with its transcript open */
  private mic = new MicLine(
    () => {
      this.win.localStorage.setItem("livepad.transcript", "open");
      void this.host.popIn();
    },
    (on) => this.el.classList.toggle("lp-ov-mic", on),
    () => this.tools.color,
  );
  private roundNotice = "";
  /** why no options come, said once (logic/trouble.ts) */
  private trouble = new TroubleWatch(
    () => (onComputer(new URL(this.o.baseUrl).hostname) ? lookAtKeys(new Api(this.o.baseUrl, this.o.token)) : Promise.resolve<Cause>({ what: "unknown" })),
    (c) => {
      const w = troubleWords(c);
      const text = w ? `${w.news} ${w.way}` : onComputer(new URL(this.o.baseUrl).hostname) ? this.roundNotice : ks.troubleElsewhere;
      if (text) this.say(text, { warn: true, ms: 10_000 });
    },
    () => {},
  );
  /** tools the bar has no room for: they are in the menu */
  private folded: BarControl[] = [];

  constructor(private o: OverlayOptions) {
    this.host = o.host;
    this.doc = o.root.ownerDocument;
    this.win = this.doc.defaultView ?? window;
    this.prefs = readPrefs(this.win);
    const wsUrl = `${o.baseUrl.replace(/^http/, "ws")}/ws`;
    this.conn = new Connection({ url: wsUrl, token: o.token, clientId: this.clientId, role: "web", ...(o.sessionId ? { sessionId: o.sessionId } : {}) });

    this.el = h("div", { class: "lp-ov", "data-host": this.host.kind });
    this.sheet = h("div", { class: "lp-ov-sheet" });
    this.edge = h("div", { class: "lp-ov-edge", "data-lp-drag": "" });
    this.tip = h("div", { class: "lp-ov-tip", "aria-hidden": "true", hidden: "" });
    this.canvasEl = h("canvas", { class: "lp-ov-canvas", id: "canvas" });
    this.bar = h("div", { class: "lp-ov-bar lp-pill", role: "toolbar", "aria-label": s.barLabel, "data-lp-drag": "" });
    this.drawGroup = h("div", { class: "lp-ov-group" });
    this.thumbs = h("div", { class: "lp-ov-thumbs" });
    this.moreBtn = iconButton("more", s.more, { class: "lp-icon-btn lp-ov-more", "aria-haspopup": "menu", "aria-expanded": "false" });
    this.popInBtn = iconButton("pip_exit", s.popInLabel, { "data-ctl": "popIn" });
    this.drop = h("div", { class: "lp-ov-drop", hidden: "" });
    this.handle = h("button", { class: "lp-ov-handle", type: "button", hidden: "", "data-lp-clickable": "" });
    this.line = h("div", { class: "lp-ov-line", role: "status", hidden: "" });
  }

  start(): void {
    const { el, doc } = this;
    doc.documentElement.classList.add("lp-ov-doc");
    if (this.host.caps.transparent) doc.documentElement.classList.add("lp-ov-clear");
    this.o.root.replaceChildren(el);
    this.mic.el.removeAttribute("title");
    // the mic is the main window's; how loud it hears comes from there
    this.mic.share(false);
    this.offs.push(() => this.mic.close());
    this.sheet.append(this.canvasEl, this.bar, this.drop, this.handle, this.mic.el, this.line, this.tip);
    el.append(this.edge, this.sheet);
    if (this.host.caps.resize) {
      // the corner of the edge; by keyboard the window is sized from the menu
      this.grip = h("button", { class: "lp-ov-grip", type: "button", tabindex: "-1", "aria-label": s.resize, "data-tip": s.resize });
      this.wireGrip(this.grip);
      el.append(this.grip);
    }
    this.renderFrame(this.host.frame ?? { width: 0, glass: false });
    const offFrame = this.host.onFrame?.((f) => this.renderFrame(f));
    if (offFrame) this.offs.push(offFrame);
    this.canvas = new CanvasView(this.canvasEl, this.conn, () => this.toolState(), (p) => this.imageUrl(p), () => {}, {
      margin: 0,
      transparent: () => this.host.caps.transparent,
      paperAlpha: () => paperAlpha(this.host.caps.transparent, this.prefs.tint),
      refAlpha: () => pictureAlpha({ showCapture: this.prefs.showCapture, underlay: 1, isOption: false }),
    });
    this.buildBar();
    this.wireHover();
    this.wireTips();
    this.wireLook();
    this.wirePictures();
    this.host.setFlight?.({
      picture: (leaving) => {
        if (leaving) this.canvas.finish();
        return this.canvas.picture();
      },
      place: () => this.canvas.place(),
    });
    this.handle.onclick = () => void this.host.setClickThrough(false);
    this.offs.push(this.host.onState((st) => this.renderHost(st)));
    this.renderHost(this.host.state());
    this.line.onclick = () => (this.line.hidden = true);
    this.conn.onState = (st, m) => this.onState(st, m);
    let said = false;
    this.canvas.onPaint(() => {
      if (said || !this.page() || !this.canvas.complete) return;
      said = true;
      void this.host.ready?.();
    });
    this.conn.onConnection = (up) => this.onConnection(up);
    this.conn.start();
    const tick = setInterval(() => this.renderAi(), 1000);
    this.offs.push(() => clearInterval(tick));
    const onResize = () => {
      this.canvas.refit();
      this.fit();
    };
    this.win.addEventListener("resize", onResize);
    this.offs.push(() => this.win.removeEventListener("resize", onResize));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") this.closeDrop();
    };
    this.doc.addEventListener("keydown", onKey);
    this.offs.push(() => this.doc.removeEventListener("keydown", onKey));
    // the desktop app's Capture shortcut, menu item and tray item
    this.offs.push(onHostCommand(this.win, "capture", () => this.capture()));
    (this.win as unknown as { livepadOverlay: unknown }).livepadOverlay = { conn: this.conn, view: this };
    this.fit();
  }

  stop(): void {
    for (const f of this.offs.splice(0)) f();
    clearTimeout(this.hideTimer);
    clearTimeout(this.tipTimer);
    clearTimeout(this.lineTimer);
    clearTimeout(this.awayTimer);
    this.conn.stop();
    this.el.remove();
  }

  imageUrl(path: string): string {
    const st = this.conn.state;
    return `${this.o.baseUrl}/img/${st?.id ?? ""}/${path}?token=${encodeURIComponent(tokenNow(this.o.token))}`;
  }

  private toolState(): ToolState {
    if (this.tools.tool === "highlighter") return { ...this.tools, color: theme.highlighter };
    return this.tools;
  }

  private page(): Page | undefined {
    const st = this.conn.state;
    return st?.pages.find((p) => p.id === st.currentPageId);
  }

  // ---- bar ----

  private buildBar(): void {
    this.drawGroup.replaceChildren();
    for (const t of ["pen", "highlighter", "eraser"] as ToolName[]) {
      const b = iconButton(t, toolLabel(t), { "data-tool": t, "aria-pressed": String(this.tools.tool === t) });
      b.onclick = () => this.setTool(t);
      this.drawGroup.append(b);
    }
    const style = h("button", { class: "lp-icon-btn lp-ov-style", type: "button", "data-ctl": "colour", "aria-label": s.colour, "data-tip": s.colour });
    const dot = h("span", { class: "lp-ov-dot" });
    dot.style.background = this.toolState().color;
    style.append(dot);
    style.onclick = () => this.toggleDrop("colour", () => this.colourPanel());
    const undo = iconButton("undo", toolLabel("undo"), { "data-ctl": "undo" });
    undo.onclick = () => this.undo();
    this.drawGroup.append(style, undo);

    const send = outlineButton(sendLabel(), { class: "lp-outline lp-ov-send", "data-ctl": "send", "aria-label": sendSpoken() });
    send.hidden = !sendShown(this.conn.state);
    send.onclick = () => void this.send();

    this.moreBtn.onclick = () => this.toggleDrop("more", () => this.morePanel());
    this.popInBtn.onclick = (e) => void (e.detail > 1 || this.host.popIn());
    this.popInBtn.hidden = !this.host.caps.popOut;
    this.bar.replaceChildren(this.drawGroup, this.thumbs, send, this.moreBtn, this.popInBtn);
    this.thumbsDrawn = "";
    this.renderThumbs();
    this.renderUndo();
    this.fit();
  }

  /** What the menu holds: the tools the bar had no room for, then what the window can do. */
  private entries(): MenuEntry[] {
    const all: MenuEntry[] = [
      { ctl: "highlighter", icon: "highlighter", label: toolLabel("highlighter"), run: () => this.setTool("highlighter") },
      { ctl: "undo", icon: "undo", label: toolLabel("undo"), run: () => this.undo() },
      { ctl: "seeThrough", icon: "opacity", label: s.seeThrough, run: () => this.toggleDrop("seeThrough", () => this.seeThroughPanel()) },
      { ctl: "clickThrough", icon: "ads_click", label: s.clickThrough, run: () => void this.host.setClickThrough(true) },
      { ctl: "showCapture", icon: "image", label: s.showCapture, on: this.prefs.showCapture, run: () => this.toggleCapture() },
      { ctl: "capture", icon: "screenshot_region", label: s.captureLabel, run: () => void this.capture() },
      { ctl: "sizes", icon: "aspect_ratio", label: s.sizes, run: () => this.toggleDrop("sizes", () => this.sizesPanel()) },
    ];
    const has = new Set<BarControl>([...this.folded, ...windowControls(this.host.caps)]);
    return all.filter((e) => has.has(e.ctl));
  }

  private toggleCapture(): void {
    this.prefs.showCapture = !this.prefs.showCapture;
    savePrefs(this.win, this.prefs);
    this.canvas.draw();
  }

  private undo(): void {
    this.conn.send({ v: 1, type: "undo", clientId: this.clientId });
  }

  private renderUndo(): void {
    for (const b of Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-ctl="undo"]'))) b.disabled = !this.conn.canUndo.undo;
  }

  private setTool(t: ToolName): void {
    this.tools.tool = t;
    for (const b of Array.from(this.drawGroup.querySelectorAll<HTMLElement>("[data-tool]"))) b.setAttribute("aria-pressed", String(b.dataset.tool === t));
  }

  /** Until the bar fits one row: the option thumbs go, then highlighter and undo move into the menu. */
  private fit(): void {
    const bar = this.bar;
    const spare: [HTMLElement | null, BarControl][] = [
      [this.drawGroup.querySelector('[data-tool="highlighter"]'), "highlighter"],
      [this.drawGroup.querySelector('[data-ctl="undo"]'), "undo"],
    ];
    for (const [b] of spare) if (b) b.hidden = false;
    this.folded = [];
    this.thumbs.hidden = false;
    this.moreBtn.hidden = this.entries().length === 0;
    bar.style.maxWidth = "";
    const max = this.sheet.clientWidth - 16;
    if (max <= 0) return;
    const over = () => bar.scrollWidth > max;
    if (over()) this.thumbs.hidden = true;
    if (over()) {
      this.moreBtn.hidden = false;
      for (const [b, ctl] of spare)
        if (b) {
          b.hidden = true;
          this.folded.push(ctl);
        }
    }
    bar.style.maxWidth = `${max}px`;
  }

  private renderThumbs(): void {
    const st = this.conn.state;
    if (!st) {
      this.thumbs.replaceChildren();
      return;
    }
    const picked = this.page()?.underlay?.optionId;
    const shown = this.slots.view(st.currentPageId, st.rounds).filter((v) => v.optionId && v.image);
    const key = JSON.stringify([picked, shown.map((v) => [v.slot, v.optionId])]);
    if (key === this.thumbsDrawn) return;
    this.thumbsDrawn = key;
    const cells = shown.map((v) => {
      const under = v.optionId === picked;
      const label = under ? s.optionUnder(v.slot + 1) : s.option(v.slot + 1);
      const b = h("button", { class: "lp-ov-thumb", type: "button", "data-option": v.optionId!, "aria-pressed": String(under), "aria-label": label, "data-tip": label });
      b.append(h("img", { src: this.imageUrl(v.image!), alt: "", draggable: "false" }));
      b.onclick = () => this.conn.send({ v: 1, type: "option.pick", optionId: under ? null : v.optionId! });
      return b;
    });
    const before = this.thumbs.childElementCount;
    this.thumbs.replaceChildren(...cells);
    if (before !== cells.length) this.fit();
  }

  // ---- drop-down panels under the bar ----

  private toggleDrop(key: string, build: () => HTMLElement[]): void {
    if (this.dropFor === key) {
      this.closeDrop();
      return;
    }
    this.dropFor = key;
    this.drop.replaceChildren(...build());
    this.drop.hidden = false;
    this.drop.dataset.for = key;
    this.hideTip();
    this.moreBtn.setAttribute("aria-expanded", String(key === "more"));
    this.showBar();
  }

  private closeDrop(): void {
    this.dropFor = null;
    this.moreBtn.setAttribute("aria-expanded", "false");
    this.drop.hidden = true;
    this.drop.replaceChildren();
  }

  private colourPanel(): HTMLElement[] {
    const sw = h("div", { class: "lp-ov-swatches" });
    theme.inks.forEach((c, i) => {
      const b = h("button", { class: "lp-ov-swatch", type: "button", "data-color": c, "aria-pressed": String(this.tools.color === c), "aria-label": s.colourN(i + 1) });
      b.style.setProperty("--swatch", c);
      b.onclick = () => {
        this.tools.color = c;
        if (this.tools.tool === "eraser") this.tools.tool = "pen";
        this.closeDrop();
        this.buildBar();
      };
      sw.append(b);
    });
    const widths = h("div", { class: "lp-ov-widths", role: "radiogroup", "aria-label": s.width });
    theme.widths.forEach((_, i) => {
      const b = h("button", { class: "lp-ov-width", type: "button", "data-width": String(i), "aria-pressed": String(this.tools.widthIdx === i), "aria-label": widthName(i) });
      const d = h("span");
      const px = 4 + i * 4;
      d.style.cssText = `width:${px}px;height:${px}px`;
      b.append(d);
      b.onclick = () => {
        this.tools.widthIdx = i;
        this.closeDrop();
        this.buildBar();
      };
      widths.append(b);
    });
    return [sw, widths];
  }

  private slider(label: (v: number) => string, min: number, max: number, value: number, on: (v: number) => void): HTMLElement[] {
    const text = h("span", { class: "lp-ov-slider-label" }, label(value));
    const r = h("input", { type: "range", min: String(min), max: String(max), step: "1", value: String(value), "aria-label": label(value) });
    r.oninput = () => {
      const v = Number(r.value);
      text.textContent = label(v);
      r.setAttribute("aria-label", label(v));
      on(v);
    };
    const row = h("label", { class: "lp-ov-slider" });
    row.append(text, r);
    return [row];
  }

  /** For tracing over another app: the paper alone, or the window with the ink. Both are solid unless he moves them. */
  private seeThroughPanel(): HTMLElement[] {
    const out: HTMLElement[] = [];
    if (this.host.caps.transparent)
      out.push(
        ...this.slider(s.tintValue, TINT_MIN, TINT_MAX, this.prefs.tint, (v) => {
          this.prefs.tint = clampTint(v);
          savePrefs(this.win, this.prefs);
          this.canvas.draw();
          this.tellLook();
        }),
      );
    if (this.host.caps.windowOpacity) out.push(...this.slider(s.opacityValue, 20, 100, Math.round(this.host.state().windowOpacity * 100), (v) => void this.host.setWindowOpacity(clampOpacity(v / 100))));
    return out;
  }

  private sizesPanel(): HTMLElement[] {
    const row = h("div", { class: "lp-ov-sizes" });
    for (const p of SIZE_PRESETS) {
      const b = h("button", { class: "lp-chip lp-neutral", type: "button", "data-size": p.key }, s.size[p.key]);
      b.onclick = () => {
        void this.host.setSize(presetSize(p.key, this.page()?.aspect ?? 4 / 3));
        this.closeDrop();
      };
      row.append(b);
    }
    return [row];
  }

  /** The menu: every entry says in words what it does, so nothing there needs a label on hover. */
  private morePanel(): HTMLElement[] {
    const list = h("div", { class: "lp-ov-menu", role: "menu", "aria-label": s.more });
    for (const e of this.entries()) {
      const b = h("button", { class: "lp-ov-item", type: "button", role: e.on === undefined ? "menuitem" : "menuitemcheckbox", "data-ctl": e.ctl });
      if (e.on !== undefined) b.setAttribute("aria-checked", String(e.on));
      b.append(icon(e.icon, 20), h("span", {}, e.label));
      if (e.on) b.append(icon("check", 18));
      if (e.ctl === "undo") b.disabled = !this.conn.canUndo.undo;
      b.onclick = () => {
        this.closeDrop();
        e.run();
      };
      list.append(b);
    }
    list.addEventListener("keydown", (ev) => {
      const step = ev.key === "ArrowDown" ? 1 : ev.key === "ArrowUp" ? -1 : 0;
      if (!step) return;
      ev.preventDefault();
      const items = Array.from(list.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
      const at = items.indexOf(this.doc.activeElement as HTMLButtonElement);
      items[(at + step + items.length) % items.length]?.focus();
    });
    return [list];
  }

  // ---- the names of the icon buttons, drawn in the window ----

  private wireTips(): void {
    const of = (e: Event) => (e.target as Element | null)?.closest?.<HTMLElement>("[data-tip]") ?? null;
    let on: HTMLElement | null = null;
    this.el.addEventListener("pointerover", (e) => {
      const b = e.pointerType === "touch" ? null : of(e);
      if (b === on) return;
      on = b;
      clearTimeout(this.tipTimer);
      if (!b) return this.hideTip();
      // from one control to the next there is no wait
      if (this.tip.hidden) this.tipTimer = setTimeout(() => this.showTip(b), TIP_AFTER_MS);
      else this.showTip(b);
    });
    this.el.addEventListener("pointerleave", () => {
      on = null;
      this.hideTip();
    });
    this.el.addEventListener("pointerdown", () => this.hideTip());
    this.el.addEventListener("focusin", (e) => {
      const b = of(e);
      if (b?.matches(":focus-visible")) this.showTip(b);
    });
    this.el.addEventListener("focusout", () => this.hideTip());
  }

  private showTip(b: HTMLElement): void {
    // a control with its panel open says what it is already
    if (!b.isConnected || (this.dropFor !== null && b.closest(".lp-ov-bar"))) return;
    const v = this.sheet.getBoundingClientRect();
    const r = b.getBoundingClientRect();
    this.tip.textContent = b.dataset.tip ?? "";
    this.tip.hidden = false;
    const at = tipPlace({ x: r.left - v.left, y: r.top - v.top, width: r.width, height: r.height }, { width: this.tip.offsetWidth, height: this.tip.offsetHeight }, { width: v.width, height: v.height });
    this.tip.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`;
  }

  private hideTip(): void {
    clearTimeout(this.tipTimer);
    this.tip.hidden = true;
  }

  // ---- the edge round the page ----

  private renderFrame(f: HostFrame): void {
    this.el.style.setProperty("--ov-edge", `${f.width}px`);
    this.el.classList.toggle("lp-ov-framed", f.width > 0);
    this.el.classList.toggle("lp-ov-plain", f.width > 0 && !f.glass);
  }

  /** The desktop app's glass follows the page's theme, which he may have set apart from the system's. */
  private wireLook(): void {
    if (!this.host.setLook) return;
    const root = this.doc.documentElement;
    const seen = new MutationObserver(() => this.tellLook());
    seen.observe(root, { attributes: true, attributeFilter: ["data-scheme"] });
    this.offs.push(() => seen.disconnect());
    this.tellLook();
  }

  private tellLook(): void {
    const clear = this.prefs.tint < TINT_MAX || this.host.state().windowOpacity < 1;
    void this.host.setLook?.({ dark: this.doc.documentElement.dataset.scheme === "dark", clear });
  }

  // ---- pictures dropped or pasted here ----

  private wirePictures(): void {
    const importer = new Importer(
      {
        canvas: this.canvas,
        conn: this.conn,
        local: false,
        state: () => this.conn.state ?? undefined,
        toast: (text, level) => this.say(text, { warn: level === "warn" }),
      },
      new Api(this.o.baseUrl, this.o.token),
      () => {},
      this.win,
    );
    this.el.append(importer.dropHint);
  }

  // ---- hover ----

  private wireHover(): void {
    const el = this.el;
    const show = () => this.showBar();
    el.addEventListener("pointerenter", show);
    el.addEventListener("pointermove", (e) => {
      if (!this.canvas.pointerDown || e.target !== this.canvasEl) show();
    });
    el.addEventListener("pointerleave", () => this.scheduleHide());
    this.canvasEl.addEventListener("pointerdown", () => {
      this.closeDrop();
      el.classList.add("lp-ov-drawing");
    });
    const up = () => el.classList.remove("lp-ov-drawing");
    this.canvasEl.addEventListener("pointerup", up);
    this.canvasEl.addEventListener("pointercancel", up);
    el.addEventListener("focusin", show);
  }

  private showBar(): void {
    clearTimeout(this.hideTimer);
    if (this.away && this.line.hidden) this.sayAway();
    this.el.classList.add("lp-ov-hover");
  }

  private scheduleHide(): void {
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => {
      if (this.dropFor || this.bar.contains(this.doc.activeElement)) return;
      this.el.classList.remove("lp-ov-hover");
    }, HIDE_AFTER_MS);
  }

  /** Test seam: true while the bar is shown. */
  barShown(): boolean {
    return this.el.classList.contains("lp-ov-hover");
  }

  /** Test seam: every control, those in the menu too. */
  drawnControls(): string[] {
    const bar = Array.from(this.bar.querySelectorAll<HTMLElement>("[data-tool],[data-ctl]")).filter((b) => !b.hidden);
    return [...bar.map((b) => b.dataset.tool ?? b.dataset.ctl ?? ""), ...this.entries().map((e) => e.ctl)];
  }

  // ---- host ----

  private renderHost(st: HostState): void {
    this.tellLook();
    const on = st.clickThrough && this.host.caps.clickThrough;
    this.el.classList.toggle("lp-ov-through", on);
    this.handle.hidden = !on;
    if (on) {
      const key = this.host.clickThroughShortcut;
      this.handle.replaceChildren(icon("drag_indicator", 18), h("span", { class: "lp-ov-handle-text" }, s.clickThroughOn), h("span", { class: "lp-ov-handle-hint" }, key ? s.clickThroughBack(key) : s.clickThroughBackNoKey));
      this.closeDrop();
    }
  }

  /** One line at the foot of the page. A fault is in the warning colour and is not talked over while it shows. */
  private say(text: string, o: { warn?: boolean; ms?: number } = {}): void {
    const ms = o.ms ?? 5000;
    this.holdUntil = o.warn ? performance.now() + ms : 0;
    this.line.textContent = text;
    this.line.classList.toggle("warn", o.warn === true);
    this.line.hidden = false;
    clearTimeout(this.lineTimer);
    this.lineTimer = setTimeout(() => (this.line.hidden = true), ms);
  }

  private onConnection(up: boolean): void {
    clearTimeout(this.awayTimer);
    if (up) {
      if (this.away) this.line.hidden = true;
      this.away = false;
    } else if (!this.away) {
      // a blip under a second is not worth a line
      this.awayTimer = setTimeout(() => {
        this.away = true;
        this.sayAway();
      }, 1000);
    }
  }

  private sayAway(): void {
    const n = this.conn.pending;
    this.say(n ? `${fs.offline.unreachable} ${fs.offline.pending(n)}.` : fs.offline.unreachable, { warn: true });
  }

  /** What became of a Send made here: received, answered, or nobody there. */
  private renderAi(): void {
    if (!this.sentOver || performance.now() < this.holdUntil) return;
    const c = this.conn.state?.claude;
    if (!c || c.t === this.sentOver.t) return;
    const line = claudeLine(c, this.conn.clock.now());
    if (!line) return;
    const text = line.key === "done" || line.key === "received" ? (line.text ?? strings.ai[line.key]) : strings.ai[line.key];
    if (text !== this.aiShown) {
      this.aiShown = text;
      // an answer is there to be read: longer for a long one, and a click puts it away
      this.say(text, { warn: line.key === "notListening", ms: line.key === "done" ? Math.max(12_000, text.length * 120) : 5000 });
    }
    if (line.key === "done") this.sentOver = null;
  }

  /** The page's rectangle in the view's CSS px. */
  pageRect(): { x: number; y: number; width: number; height: number } {
    const page = this.page();
    const r = this.canvasEl.getBoundingClientRect();
    const vp = this.canvas.vp;
    const ph = 1000 / (page?.aspect ?? 4 / 3);
    return pageRectInView({ x: r.left + vp.ox, y: r.top + vp.oy, width: 1000 * vp.scale, height: ph * vp.scale }, { width: this.win.innerWidth, height: this.win.innerHeight });
  }

  /** Capture what is under the page and make it the page's picture; says why when it cannot. */
  async capture(): Promise<boolean> {
    const r = await this.takePicture();
    if (r === "ok") this.say(s.captured);
    else this.say(r === "refused" ? s.captureRefused : s.captureFailed, { warn: true });
    return r === "ok";
  }

  private async takePicture(): Promise<CaptureResult> {
    const page = this.page();
    const st = this.conn.state;
    if (!page || !st || !this.host.caps.captureUnder) return "failed";
    const png = await this.host.captureUnder(this.pageRect());
    if (!png) return "refused";
    try {
      const r = await fetch(`${this.o.baseUrl}/api/sessions/${st.id}/pages/${page.id}/ref?kind=capture`, {
        method: "PUT",
        headers: { authorization: `Bearer ${tokenNow(this.o.token)}`, "content-type": "image/png" },
        body: png,
      });
      return r.ok ? "ok" : "failed";
    } catch {
      return "failed";
    }
  }

  /** Send, with a fresh picture of what is under the page. Without one it still sends, and says why. */
  async send(): Promise<void> {
    if (this.sending) return;
    if (!this.conn.connected) return this.say(strings.notSent, { warn: true });
    this.sending = true;
    const btn = this.bar.querySelector<HTMLElement>('[data-ctl="send"]');
    btn?.setAttribute("aria-busy", "true");
    const slow = setTimeout(() => this.say(s.capturing, { ms: CAPTURE_WAIT_MS }), 400);
    try {
      let got: CaptureResult = "ok";
      if (captureBeforeSend({ picture: this.page()?.refImage, canCapture: this.host.caps.captureUnder })) got = await within(this.takePicture(), CAPTURE_WAIT_MS);
      clearTimeout(slow);
      const over = { t: this.conn.state?.claude?.t };
      if (!this.conn.send({ v: 1, type: "send" })) return this.say(strings.notSent, { warn: true });
      this.sentOver = over;
      this.aiShown = strings.ai.sent;
      if (got === "ok") this.say(strings.ai.sent);
      else this.say(s.sentWithout[got], { warn: true, ms: 6000 });
    } finally {
      clearTimeout(slow);
      this.sending = false;
      btn?.removeAttribute("aria-busy");
    }
  }

  private wireGrip(g: HTMLButtonElement): void {
    let start: { x: number; y: number; w: number; h: number } | null = null;
    g.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      g.setPointerCapture(e.pointerId);
      start = { x: e.screenX, y: e.screenY, w: this.win.innerWidth, h: this.win.innerHeight };
    });
    g.addEventListener("pointermove", (e) => {
      if (!start) return;
      const edge = 2 * (this.host.frame?.width ?? 0);
      const size = gripSize({ width: start.w - edge, height: start.h - edge }, e.screenX - start.x, e.screenY - start.y, this.page()?.aspect ?? 4 / 3);
      void this.host.setSize(size);
    });
    const end = () => (start = null);
    g.addEventListener("pointerup", end);
    g.addEventListener("pointercancel", end);
  }

  /** Only what stops his pictures or his words; the rest is said in the app. */
  private onNotice(text: string): void {
    if (isRoundNotice(text)) {
      this.roundNotice = text;
      return;
    }
    const speech = speechTrouble(text);
    if (!speech) return;
    const w = speechWords(speech);
    this.say(`${w.news} ${w.way}`, { warn: true, ms: 10_000 });
  }

  private onState(st: SessionState, m: ServerMessage): void {
    if (m.type === "stroke.progress") this.canvas.progress.apply(m, performance.now());
    else if (m.type === "op" && m.op.type === "stroke.add") this.canvas.progress.finish(m.op.stroke.id);
    if (m.type === "transcript.partial" || m.type === "transcript.final") this.mic.say(m.segment.text);
    else if (m.type === "op" && m.op.type === "mic.state") this.mic.other(m.op.on);
    if (m.type === "notice") this.onNotice(m.text);
    const news = roundNews(st, m);
    if (news === "good") {
      this.roundNotice = "";
      this.trouble.landed();
    } else if (news === "bad") void this.trouble.failed();
    const send = this.bar.querySelector<HTMLElement>('[data-ctl="send"]');
    if (send && send.hidden === sendShown(st)) {
      send.hidden = !sendShown(st);
      this.fit();
    }
    if (m.type !== "stroke.progress") this.renderThumbs();
    this.renderUndo();
    this.renderAi();
    this.canvas.draw();
  }
}

// ---- helpers ----


function toolLabel(t: ToolName | "undo"): string {
  return t === "undo" ? strings.undo : strings.tools[t];
}
function sendLabel(): string {
  return strings.send;
}
function sendSpoken(): string {
  return strings.sendLabel;
}
function widthName(i: number): string {
  return strings.widthNames[i] ?? s.width;
}

function safeGet(win: Window, k: string): string | null {
  try {
    return win.localStorage.getItem(k);
  } catch {
    return null;
  }
}
function safeSet(win: Window, k: string, v: string): void {
  try {
    win.localStorage.setItem(k, v);
  } catch {
    /* storage off */
  }
}
function readPrefs(win: Window): Prefs {
  return parsePrefs(safeGet(win, PREFS_KEY));
}
function savePrefs(win: Window, p: Prefs): void {
  safeSet(win, PREFS_KEY, prefsText(p));
}
