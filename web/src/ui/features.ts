// The seam between the shell (app.ts, builder N) and the feature panels
// (gallery, pages, history, settings, names, export, import, shortcuts,
// badges, offline line). The shell builds a FeatureContext, calls
// mountFeatures once, places `menu` in the top bar, appends `panels` to #app
// and forwards every state and message.
import "../features.css";
import type { ServerMessage, SessionState } from "../../../shared/src/protocol.js";
import { offlineReason, type OfflineProbe } from "../logic/offline.js";
import { tokenNow } from "../logic/token.js";
import { throttle } from "../logic/throttle.js";
import { Api } from "../net/api.js";
import type { Connection } from "../net/connection.js";
import { strings } from "../strings.js";
import { fs } from "../strings.features.js";
import { VERSION } from "../../../shared/src/version.js";
import { Updates } from "../logic/update.js";
import { AboutSheet } from "./about.js";
import { Badges } from "./badges.js";
import type { CanvasView, ToolState } from "./canvas.js";
import { Commands } from "./commands.js";
import { button, h, Sheet } from "./dom.js";
import { popoverAbove, statusDot, type ToastAction } from "./kit.js";
import { closeMenus, menuButton } from "./menu.js";
import { Exporter } from "./exporter.js";
import { Gallery } from "./gallery.js";
import { History } from "./history.js";
import { Importer } from "./importer.js";
import { KeysSheet } from "./keys.js";
import { Names } from "./names.js";
import { NewDesign } from "./new-design.js";
import { Pages } from "./pages.js";
import { Pictures } from "./pictures.js";
import { readPref, Settings, STRIP_KEY, type StripPref } from "./settings.js";
import { Shortcuts } from "./shortcuts.js";
import { mountPopOut, type PopOut } from "../host/popout.js";

export interface FeatureContext {
  conn: Connection;
  token: string;
  baseUrl: string;
  state(): SessionState | undefined;
  canvas: CanvasView;
  /** no computer paired: what needs one is left out */
  local: boolean;
  /** settles when the design is on screen */
  joinSession(id: string): Promise<void>;
  toast(text: string, level?: "info" | "warn", action?: ToastAction): void;
  /** the transcript beside the page */
  transcript: { shown(): boolean; show(on: boolean): void };
  /** Optional: set the tool through the shell so its toolbar shows the change. Without it, shortcuts click `[data-tool]` / `[data-width]`. */
  tools?: { set(patch: Partial<ToolState>): void };
  /** a key was saved, tested or removed on the Keys screen */
  keysChanged?(): void;
}

export interface Features {
  /** The "more" button with its menu; the shell places it in the top bar. */
  menu: HTMLElement;
  /** Why the computer is away, with Retry: the shell puts it first in the lane. */
  offline: HTMLElement;
  /** Overlays and side panels owned here; the shell appends them to #app. */
  panels: HTMLElement[];
  /** the box round the picture in hand; the shell puts it over the canvas */
  pictureBox: HTMLElement;
  pictures: Pictures;
  commands: Commands;
  onState(s: SessionState): void;
  onMessage(m: ServerMessage): void;
  actions: {
    openGallery(): void;
    openHistory(): void;
    openSettings(): void;
    openKeys(): void;
    exportPage(): void;
    insertPicture(): void;
    newDesign(anchor: HTMLElement): void;
    setUnderlayOpacity(v: number): void;
  };
  /** Pop out and pop in (round 3, builder W); its button sits in `menu` beside the "more" button. */
  popOut: PopOut;
}

export function mountFeatures(ctx: FeatureContext): Features {
  const api = new Api(ctx.baseUrl, ctx.token);
  const importer = new Importer(ctx, api, (id) => pictures.select(id));
  const exporter = new Exporter(ctx, api);
  const commands: Commands = new Commands(ctx, api, {
    exportPage: (id) => exporter.open(id),
    insertPicture: (at) => importer.pick(at),
    paste: (at) => void importer.paste(at),
    newDesign: (anchor) => create.open(anchor ?? document.getElementById("new-design") ?? document.body),
    changed: () => gallery.sheet.isOpen && void gallery.refresh(),
  });
  const create = new NewDesign(ctx, api, importer, (e) => commands.fail(e), () => gallery.sheet.close());
  const pictures = new Pictures(ctx, commands);
  const gallery = new Gallery(ctx, api, commands, (anchor) => create.open(anchor));
  const pages = new Pages(ctx, api, commands);
  const history = new History(ctx, api);
  const names = new Names(ctx, api);
  const badges = new Badges(ctx);
  const stripSide = new StripSide();
  const keys = new KeysSheet(api, () => ctx.keysChanged?.());
  const updates = new Updates(VERSION, localStorage);
  const about = new AboutSheet(VERSION, updates);
  const settings = new Settings(ctx, api, { names: () => names.open(), keys: () => keys.open(), about: () => about.open() }, updates, (v) => stripSide.set(v));
  const offline = new Offline(ctx);

  // ---- underlay opacity, throttled: one option.pick per 150 ms, always the last value ----
  const sendOpacity = throttle((v: number) => {
    const s = ctx.state();
    const u = s?.pages.find((p) => p.id === s.currentPageId)?.underlay;
    if (u) ctx.conn.send({ v: 1, type: "option.pick", optionId: u.optionId, opacity: Math.round(v * 100) / 100 });
  }, 150);

  // ---- the menu ----
  const menuList = () => [
    { id: "pages", label: fs.menu.pages, icon: "page" as const, run: () => pages.open() },
    { id: "history", label: fs.menu.history, icon: "history" as const, run: () => history.open() },
    { id: "export", label: fs.menu.export, icon: "download" as const, run: () => exporter.open() },
    null,
    { id: "transcript", label: ctx.transcript.shown() ? strings.closeTranscript : strings.openTranscript, icon: "mic" as const, run: () => ctx.transcript.show(!ctx.transcript.shown()) },
    { id: "badges", label: badges.enabled ? fs.menu.badgesOff : fs.menu.badgesOn, icon: "sell" as const, run: () => badges.setEnabled(!badges.enabled) },
    { id: "shortcuts", label: fs.menu.shortcuts, icon: "keyboard" as const, run: () => shortcuts.open() },
    { id: "settings", label: fs.menu.settings, icon: "settings" as const, run: () => settings.open() },
  ];
  const popOut = mountPopOut({ conn: ctx.conn, token: ctx.token, baseUrl: ctx.baseUrl, stage: () => ctx.canvas.element.parentElement, canvas: ctx.canvas, onPopIn: () => ctx.canvas.refit() });
  const menu = h("span", { class: "lp-more" }, popOut.button, menuButton("more", fs.more, menuList, { class: "lp-icon-btn", id: "lp-more" }));
  const shortcuts = new Shortcuts(ctx, { closeMenu: closeMenus });

  // ---- presence and waking tabs ----
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    ctx.conn.reconnectNow();
    ctx.conn.send({ v: 1, type: "presence", active: true });
  });
  ctx.conn.addConnectionListener((up) => {
    if (up && document.visibilityState === "visible") ctx.conn.send({ v: 1, type: "presence", active: true });
  });

  const features: Features = {
    menu,
    commands,
    pictureBox: pictures.el,
    pictures,
    offline: offline.el,
    panels: [badges.layer, gallery.sheet.el, pages.sheet.el, history.sheet.el, exporter.sheet.el, settings.sheet.el, keys.sheet.el, about.sheet.el, names.sheet.el, shortcuts.sheet.el, importer.input, importer.dropHint],
    onState(s) {
      badges.onState(s);
      pages.onState();
      stripSide.apply();
    },
    onMessage(m) {
      if (m.type === "stroke.progress") {
        ctx.canvas.progress.apply(m, performance.now());
        ctx.canvas.draw();
      } else if (m.type === "op" && m.op.type === "stroke.add") ctx.canvas.progress.finish(m.op.stroke.id);
      else if (m.type === "settings") settings.onSettings(m.settings);
      else if (m.type === "state" && m.state.settings) settings.onSettings(m.state.settings);
      if (m.type === "op" && m.op.type === "session.update" && gallery.sheet.isOpen) void gallery.refresh();
      if (m.type === "state" && gallery.sheet.isOpen) void gallery.refresh(); // another design is open now
      if (m.type === "state") keys.changed();
      history.onMessage(m);
    },
    actions: {
      openGallery: () => gallery.open(),
      openHistory: () => history.open(),
      openSettings: () => settings.open(),
      openKeys: () => keys.open(),
      exportPage: () => exporter.open(),
      insertPicture: () => importer.pick(),
      newDesign: (anchor) => create.open(anchor),
      setUnderlayOpacity: (v) => sendOpacity(v),
    },
    popOut,
  };
  // for headless checks and debugging
  (window as unknown as { livepadFeatures: unknown }).livepadFeatures = { gallery, pages, history, exporter, importer, pictures, commands, create, settings, keys, about, names, shortcuts, badges, offline, actions: features.actions, closeSheets: () => Sheet.closeOpen() };
  return features;
}

/** Options on the left of the page in wide windows (this browser only). The shell's layout sets #app's class on resize, so the class is re-added after it. */
class StripSide {
  private root: HTMLElement | null = null;
  private obs = new MutationObserver(() => this.apply());

  set(v: StripPref): void {
    void v;
    this.apply();
  }

  apply(): void {
    const root = document.getElementById("app");
    if (!root) return;
    if (root !== this.root) {
      this.root = root;
      this.obs.observe(root, { attributes: true, attributeFilter: ["class"] });
    }
    const want = readPref<StripPref>(STRIP_KEY, ["right", "left"], "right") === "left" && root.classList.contains("wide");
    if (root.classList.contains("lp-strip-left") !== want) root.classList.toggle("lp-strip-left", want);
  }
}

/** The offline line in the lane: which case it is, the changes waiting, and the way out. */
class Offline {
  readonly el = h("div", { class: "lane-item offline", role: "status", hidden: "", id: "lp-offline" });
  private text = h("span", { class: "offline-text" });
  private pendingEl = h("span", { class: "lp-tnum lp-dim" });
  private why = button(fs.offline.why, () => this.explain(), { class: "lp-outline" });
  private retry = button(fs.offline.retry, () => this.ctx.conn.reconnectNow(), { class: "lp-outline", id: "lp-retry" });
  private pair = h("a", { class: "lp-outline accent", href: "/pair", hidden: "" }, strings.localPair);
  private probe: OfflineProbe | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private downSince = 0;
  private probedAt = Number.NEGATIVE_INFINITY;

  constructor(private ctx: FeatureContext) {
    this.el.append(statusDot("warn"), this.text, this.pendingEl, this.retry, this.why, this.pair);
    ctx.conn.addConnectionListener((up) => (up ? this.up() : this.down()));
  }

  private explain(): void {
    const r = offlineReason(this.probe, this.ctx.conn.nextRetryAt, performance.now(), this.ctx.conn.pending);
    popoverAbove(this.why, h("div", { class: "need" }, h("span", {}, fs.offline.help), r.kind === "unreachable" ? h("span", { class: "lp-dim" }, fs.offline.retryIn(r.retryInS)) : null));
  }

  private up(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.downSince = 0;
    this.probedAt = Number.NEGATIVE_INFINITY;
    this.probe = null;
    this.el.hidden = true;
  }

  private down(): void {
    if (!this.downSince) this.downSince = performance.now();
    void this.check();
    if (!this.timer) this.timer = setInterval(() => this.render(), 1000);
  }

  private async check(): Promise<void> {
    if (performance.now() - this.probedAt < 2500) return;
    this.probedAt = performance.now();
    const ctl = (ms: number) => {
      const c = new AbortController();
      setTimeout(() => c.abort(), ms);
      return c.signal;
    };
    let healthOk = false;
    let authStatus: number | undefined;
    try {
      healthOk = (await fetch(`${this.ctx.baseUrl}/healthz`, { signal: ctl(2000), cache: "no-store" })).ok;
      if (healthOk) authStatus = (await fetch(`${this.ctx.baseUrl}/api/settings`, { signal: ctl(2000), cache: "no-store", headers: { authorization: `Bearer ${tokenNow(this.ctx.token)}` } })).status;
    } catch {
      /* not answering */
    }
    this.probe = authStatus === undefined ? { healthOk } : { healthOk, authStatus };
    this.render();
  }

  private render(): void {
    if (this.ctx.conn.connected) return this.up();
    // a blip under a second is not worth a line
    if (performance.now() - this.downSince < 1000) return;
    const r = offlineReason(this.probe, this.ctx.conn.nextRetryAt, performance.now(), this.ctx.conn.pending);
    const refused = r.kind === "refused";
    const text = refused ? fs.offline.refused : r.kind === "unreachable" ? fs.offline.unreachable : fs.offline.reconnecting;
    if (this.text.textContent !== text) this.text.textContent = text; // a status region reads every change aloud
    const waiting = r.pending ? fs.offline.pending(r.pending) : "";
    if (this.pendingEl.textContent !== waiting) this.pendingEl.textContent = waiting;
    this.pendingEl.hidden = !waiting;
    this.el.classList.toggle("warn", r.kind !== "reconnecting");
    this.retry.hidden = refused;
    this.why.hidden = r.kind !== "unreachable";
    this.pair.hidden = !refused;
    this.el.hidden = false;
    if (r.kind !== "refused" && r.retryInS === 0) void this.check();
  }
}
