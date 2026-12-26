// The web client shell in the Native look (docs/design-native.md): top bar
// with the lane, the stage with the floating tool pill, the options with their
// footer of readouts, and the transcript, all driven by one Connection.
import { MIC_IDLE_MS, type ClientMessage, type ServerMessage, type SessionState } from "../../../shared/src/protocol.js";
import { Connection } from "../net/connection.js";
import { LocalConnection } from "../net/local-connection.js";
import { LocalSession } from "../logic/local.js";
import { oldInkSwitch } from "../logic/layers.js";
import { claudeLine, shouldSwitchPage } from "../logic/status.js";
import { onComputer, ownGpu, sendShown } from "../logic/host-side.js";
import { micTrouble } from "../logic/mic.js";
import { SlotMemory, stripSide } from "../logic/strip.js";
import { readToken, tokenNow } from "../logic/token.js";
import { towards } from "../logic/steer.js";
import { isRoundNotice, roundNews, speechTrouble, TroubleWatch, type Cause } from "../logic/trouble.js";
import { Api } from "../net/api.js";
import { strings } from "../strings.js";
import { ks } from "../strings.keys.js";
import { theme } from "../theme.js";
import { CanvasView, newId, type ToolName, type ToolState } from "./canvas.js";
import { Mic } from "./mic.js";
import { MicLine } from "./mic-line.js";
import { mountFeatures, type Features } from "./features.js";
import { outLink, picturesNeed } from "./keys.js";
import { inkOn } from "./scribble.js";
import { lookAtKeys, speechWords, troubleWords, type TroubleWords } from "./trouble.js";
import { pairButton } from "./pair.js";
import { TitleBar } from "./title-bar.js";
import { Layers } from "./layers.js";
import { readPref } from "./settings.js";
import { Sliders } from "./sliders.js";
import { StripView } from "./strip.js";
import {
  aud,
  chip,
  contrast,
  duration,
  h as el,
  icon,
  iconButton,
  level,
  outlineButton,
  pill,
  pillDivider,
  popoverAbove,
  secondsLeft,
  spendTone,
  statusDot,
  timecode,
  toast,
  warmFraction,
} from "./kit.js";

/** "closed": the transcript stays away in a wide window */
const TALK_KEY = "livepad.transcript";

/** "gone": the line that says pictures need two keys was put away, for good */
const KEYS_LINE = "livepad.keysLine";

const TOOL_ICONS = { pen: "pen", highlighter: "highlighter", eraser: "eraser", examine: "examine" } as const;

export class App {
  private conn!: Connection;
  private canvas!: CanvasView;
  private token: string | null;
  private tools: ToolState = { tool: "pen", color: theme.inks[0]!, widthIdx: 1 };
  private slots = new SlotMemory();
  private pendingRefPage: string | null = null;
  private mic: Mic | null = null;
  private etaAt = 0;
  private etaFor: number | undefined;
  private closeStyle: (() => void) | null = null;

  // DOM
  private connDot = el("span", { id: "conn", class: "conn", role: "img", "aria-label": strings.connecting });
  private titleBar = new TitleBar(
    () => this.conn.state,
    (pageId) => void this.conn.send({ v: 1, type: "page.select", pageId }),
    () => this.features,
    (b) => (this.localMode ? this.needsComputer(b, strings.need.gallery) : this.features.actions.openGallery()),
  );
  private newBtn = el("button", { class: "lp-outline new-design", id: "new-design", type: "button", title: strings.newDesign });
  private lane = el("div", { class: "lane", id: "lane" });
  private liveBtn = el("button", { id: "live", class: "live", type: "button", role: "switch", "aria-checked": "false" });
  private micBtn = iconButton("mic", strings.micOff, { id: "mic", "aria-pressed": "false" });
  /** there only while a session on the computer is connected to answer it */
  private sendBtn = outlineButton(strings.send, { id: "send", "aria-label": strings.sendLabel, title: strings.sendLabel, hidden: "" });
  /** why no options come, with the one thing to do; it stays until an option lands or he puts it away */
  private troubleEl = el("span", { class: "lane-item trouble", id: "trouble", role: "status", hidden: "" });
  private trouble!: TroubleWatch;
  private roundNotice = "";
  /** the design on screen; the same one sent again (a session came, a key was set) moves nothing */
  private shownId = "";
  private topRight = el("div", { class: "top-right" });
  private claudeEl = el("span", { class: "claude-status", id: "claude-status", role: "status" });
  private pausedEl = el("span", { class: "lane-item paused", hidden: "" });
  private refChip = chip(strings.newPageFromAi, "accent", { id: "ref-chip", hidden: "" });
  private tallyChip = el("span", { class: "lane-item", id: "tally-chip", hidden: "" });
  private clearInkBtn = chip(strings.clearOldInk, "neutral", { id: "clear-ink", hidden: "" }, "layers_clear");
  /** no computer paired: what needs one says so in place (round 4 U) */
  private localMode = false;
  private addNoteBtn = outlineButton(strings.addNote, { type: "submit" });
  /** zoomed or panned: back to the whole page (Android shows the same chip) */
  private fitChip = chip(strings.fit, "neutral", { id: "fit-chip", hidden: "" }, "fit");
  private stage = el("main", { class: "stage" });
  private toolbar = pill({ class: "lp-pill toolbar", id: "pill", role: "toolbar", "aria-label": strings.toolsLabel });
  private canvasEl = el("canvas", { id: "canvas" });
  private strip = el("section", { class: "strip", id: "strip", "aria-label": strings.options });
  private options = new StripView({
    imageUrl: (p) => this.imageUrl(p),
    menu: (optionId, under, anchor) => [
      { id: "pick", label: under ? strings.takeOut : strings.putUnder, icon: "layers", run: () => this.ask({ v: 1, type: "option.pick", optionId: under ? null : optionId }, anchor) },
      { id: "refine", label: strings.refine, icon: "reset", run: () => this.refine(optionId) },
      !!this.optionOf(optionId)?.steer && { id: "made", label: strings.madeWith, icon: "tune", run: () => this.showMadeWith(optionId, anchor) },
    ],
    pick: (optionId) => void this.ask({ v: 1, type: "option.pick", optionId }, this.strip),
    refine: (optionId) => this.refine(optionId),
  });
  private foot = el("div", { class: "strip-foot" });
  private side = el("aside", { class: "side" });
  private talk = el("section", { class: "talk", "aria-label": strings.transcript });
  private sliders!: Sliders;
  private layers!: Layers;
  private layersBtn: HTMLButtonElement | null = null;
  /** a window with no room beside the page shows one part of the column over it */
  private over: "steer" | "layers" | "talk" | null = null;
  /** in a tall window the sliders have the place under the options, until he asks for the transcript */
  private talkTall = false;
  private spendEl = el("span", { class: "spend-place" });
  private tuneBtn = iconButton("tune", strings.steer.title, { id: "tune", class: "lp-icon-btn small" });
  private transcriptEl = el("div", { class: "transcript", id: "transcript" });
  private noteInput = el("input", { type: "text", id: "note", placeholder: strings.typedNote, "aria-label": strings.typedNote });
  private noteStartedAt: number | null = null;
  /** what each part of the shell shows now, so it is drawn again only when that changes */
  private drawn = new Map<string, string>();
  private features!: Features;

  constructor(private root: HTMLElement) {
    this.token = readToken(location.hash, localStorage, (h) => history.replaceState(null, "", location.pathname + location.search + h));
  }

  start(): void {
    let clientId = sessionStorage.getItem("livepad.clientId");
    if (!clientId) sessionStorage.setItem("livepad.clientId", (clientId = newId("web")));
    const id = clientId;
    if (!this.token) {
      // local mode (round 3 F): draw with no computer; the page is kept in this browser until pairing
      this.localMode = true;
      const local = new LocalConnection(LocalSession.load(localStorage), id);
      local.onNeedsComputer = (m) => this.needsComputerFor(m);
      this.conn = local;
    } else {
      const wsUrl = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
      const last = localStorage.getItem("livepad.session") ?? undefined;
      // a page drawn here before pairing goes to the computer first, as session.import
      this.conn = new Connection({ url: wsUrl, token: this.token, clientId: id, role: "web", ...(last ? { sessionId: last } : {}), first: () => LocalSession.pendingImport(localStorage, id, performance.now()), keep: sessionStorage });
    }
    this.build();
    this.canvas = new CanvasView(this.canvasEl, this.conn, () => this.toolState(), (p) => this.imageUrl(p), () => this.onActivity(), {
      onMoved: (moved) => (this.fitChip.hidden = !moved),
    });
    const api = new Api(location.origin, this.token ?? "");
    // only the computer itself may test its keys
    this.trouble = new TroubleWatch(
      () => (onComputer() ? lookAtKeys(api) : Promise.resolve<Cause>({ what: "unknown" })),
      (c) => this.showTrouble(troubleWords(c)),
      () => this.hideTrouble(),
    );
    this.features = mountFeatures({
      conn: this.conn,
      token: this.token ?? "",
      baseUrl: location.origin,
      state: () => this.conn.state ?? undefined,
      canvas: this.canvas,
      local: this.localMode,
      joinSession: (id) => {
        localStorage.setItem("livepad.session", id);
        const here = new Promise<void>((ok, fail) => {
          const t = setTimeout(() => fail(new TypeError("timeout")), 8000);
          this.arrivals.set(id, () => {
            clearTimeout(t);
            ok();
          });
        });
        here.catch(() => this.arrivals.delete(id));
        this.conn.join(id);
        return here;
      },
      toast: (text, level, action) => toast(text, level ?? "info", action),
      transcript: { shown: () => !this.talk.hidden && !this.side.hidden, show: (on) => this.showTranscript(on) },
      tools: { set: (patch) => this.setTools(patch) },
      keysChanged: () => this.trouble.landed(),
    });
    const ctx = { conn: this.conn, state: () => this.conn.state ?? undefined };
    this.sliders = new Sliders(ctx);
    this.layers = new Layers(ctx, (p) => this.imageUrl(p), this.features.pictures, (v) => this.features.actions.setUnderlayOpacity(v), (on) => this.layersShown(on));
    this.side.prepend(this.sliders.el, this.layers.el);
    this.topRight.append(pairButton(this.token));
    if (!this.localMode) this.topRight.append(this.features.menu);
    if (!this.localMode) this.lane.prepend(this.features.offline, this.troubleEl);
    this.micLine.share(true);
    this.stage.append(this.features.pictureBox);
    this.root.append(...this.features.panels);
    this.conn.onState = (s, m) => this.onState(s, m);
    this.conn.onConnection = (up) => this.renderConn(this.localMode ? "local" : up ? "ok" : "warn");
    this.conn.start();
    window.addEventListener("resize", () => this.layout());
    for (const e of ["pointerdown", "pointermove", "wheel"]) {
      window.addEventListener(
        e,
        () => {
          this.handAt = performance.now();
          this.micLine.seen();
        },
        { capture: true, passive: true },
      );
    }
    // the canvas paints its desk from the theme: repaint when light and dark switch
    const repaint = () => {
      this.canvas.draw();
      this.inkMic();
    };
    this.inkMic();
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", repaint);
    window.addEventListener("livepad:theme", () => setTimeout(repaint, 0));
    window.addEventListener("livepad-theme", repaint);
    this.layout();
    setInterval(() => {
      this.renderClaude();
      if (this.conn.state?.gpu === "warming") {
        this.renderFoot(this.conn.state);
        this.renderStrip(this.conn.state);
      }
    }, 1000);
    // debugging and headless checks
    (window as unknown as { livepad: unknown }).livepad = { conn: this.conn, app: this };
  }

  imageUrl(path: string): string {
    const s = this.conn.state;
    return `/img/${s?.id ?? ""}/${path}?token=${encodeURIComponent(tokenNow(this.token ?? ""))}`;
  }

  /** The highlighter is always yellow; the pen colour does not apply to it. */
  private toolState(): ToolState {
    if (this.tools.tool === "highlighter") return { ...this.tools, color: theme.highlighter };
    return this.tools;
  }

  private setTools(patch: Partial<ToolState>): void {
    Object.assign(this.tools, patch);
    this.buildToolbar();
    this.inkMic();
  }

  /** The mic that is on is filled with the pen's colour, like the line beside it. */
  private inkMic(): void {
    const ink = inkOn(this.tools.color, theme.surface);
    this.micBtn.style.setProperty("--ink", ink);
    this.micBtn.style.setProperty("--on-ink", contrast("#ffffff", ink) >= 3 ? "#ffffff" : "#1c1c1e");
  }

  private showTrouble(w: TroubleWords | null): void {
    // both keys are well: the strip says that these failed, and a notice of the server's is passed on
    if (!w) {
      const text = onComputer() ? this.roundNotice : ks.troubleElsewhere;
      return text ? toast(text, "warn") : undefined;
    }
    const a = w.act;
    const way = !a ? null : "keys" in a ? outlineButton(ks.open, { id: "trouble-keys" }) : outLink(ks.addCredit, a.billing, { class: "lp-outline" });
    if (a && "keys" in a) way!.onclick = () => this.features.actions.openKeys();
    const shut = iconButton("close", ks.hide, { class: "lp-icon-btn small" });
    shut.onclick = () => this.hideTrouble();
    this.troubleEl.replaceChildren(el("span", { class: "trouble-text" }, way ? w.news : `${w.news} ${w.way}`), ...(way ? [way] : []), shut);
    this.troubleEl.hidden = false;
    this.options.explained = true;
    if (this.conn.state) this.renderStrip(this.conn.state);
  }

  private hideTrouble(): void {
    this.troubleEl.hidden = true;
    this.options.explained = false;
  }

  private layout(): void {
    const side = stripSide(window.innerWidth, window.innerHeight);
    this.root.className = (side === "right" ? "wide" : "tall") + (this.localMode ? " local" : "") + this.stripClass();
    this.layoutSide();
    this.canvas?.refit();
    this.fitClaude();
  }

  /** With no pictures the options' place holds only its line, and once that is put away the page has the room. */
  private stripClass(): string {
    const s = this.conn?.state;
    if (this.localMode || !s || !this.noPictures(s)) return "";
    return localStorage.getItem(KEYS_LINE) === "gone" ? " no-strip" : " keys-line";
  }

  private noPictures(s: SessionState): boolean {
    return s.picturesAvailable === false && !s.rounds.some((r) => r.pageId === s.currentPageId && r.options.length > 0);
  }

  /** True where the column beside the page (or under the options) has no room: its parts then open over the page. */
  private small(): boolean {
    return this.root.classList.contains("wide") ? window.innerWidth <= 791 : window.innerHeight <= 560;
  }

  /** Which of sliders, Layers and transcript show: in a wide window one above the other, else one at a time. */
  private layoutSide(): void {
    if (!this.layers) return;
    const wide = this.root.classList.contains("wide");
    const small = this.small();
    if (!small) this.over = null;
    const can = !this.localMode && this.conn.state?.picturesAvailable !== false;
    let steer = can;
    let layers = this.layers.open;
    let talk = readPref(TALK_KEY, ["open", "closed"], "open") === "open";
    if (small || !wide) {
      const one = small ? this.over : layers ? "layers" : this.talkTall || !can ? "talk" : "steer";
      steer = one === "steer";
      talk = one === "talk";
      layers = one === "layers";
    }
    this.sliders.el.hidden = !steer;
    this.layers.el.classList.toggle("away", !layers);
    this.talk.hidden = !talk;
    this.side.hidden = !(steer || layers || talk);
    this.root.classList.toggle("no-side", this.side.hidden && !small);
    this.root.classList.toggle("side-over", small && !this.side.hidden);
    this.tuneBtn.hidden = !(small && can);
    this.layersBtn?.setAttribute("aria-pressed", String(this.layers.open));
  }

  private showTranscript(on: boolean): void {
    if (this.small()) this.over = on ? "talk" : null;
    else if (this.root.classList.contains("wide")) localStorage.setItem(TALK_KEY, on ? "open" : "closed");
    else {
      this.talkTall = on;
      if (on && this.layers.open) this.layers.show(false);
    }
    this.layoutSide();
    if (on && this.conn.state) {
      this.renderTranscript(this.conn.state);
      this.transcriptEl.scrollTop = this.transcriptEl.scrollHeight;
    }
  }

  private layersShown(on: boolean): void {
    if (this.small()) this.over = on ? "layers" : null;
    this.layoutSide();
  }

  private optionOf(id: string) {
    return this.conn.state?.rounds.flatMap((r) => r.options).find((o) => o.id === id);
  }

  private refine(optionId: string): void {
    if (this.conn.state?.picturesAvailable === false) return void this.needsKeys(this.strip, ks.picturesOff);
    // at the spend cap the computer makes no picture: show the figures, with the button that adds to them
    const spend = this.foot.querySelector<HTMLElement>("#spend");
    if (this.conn.state?.budget.paused && spend) return this.openSpend(spend);
    this.slots.refining(optionId);
    this.ask({ v: 1, type: "option.refine", optionId }, this.strip);
  }

  /** The sliders an option was made with, as they stood. */
  private showMadeWith(optionId: string, anchor: HTMLElement): void {
    const st = this.optionOf(optionId)?.steer;
    if (!st) return;
    const box = el("div", { class: "made-with", id: "made-with" });
    box.append(el("h2", {}, strings.madeWith));
    for (const x of [{ low: strings.madeLittle, high: strings.steer.high, value: st.change }, ...st.sliders]) {
      const row = el("div", { class: "steer-row still", role: "img", "aria-label": towards(x.low, x.high, x.value) });
      row.style.setProperty("--at", String(x.value));
      const track = el("div", { class: "steer-track" });
      track.append(el("i", { class: "steer-handle" }));
      row.append(el("span", { class: "steer-low" }, x.low), el("span", { class: "steer-high" }, x.high), track);
      box.append(row);
    }
    popoverAbove(anchor, box);
  }

  /** A popover on the control: what it needs, and the way to pair. */
  private needsComputer(anchor: HTMLElement, text: string): void {
    const box = el("div", { class: "need" });
    box.append(el("span", {}, text), this.pairLink());
    popoverAbove(anchor, box);
  }

  /** A popover on the control that has no key to work with, and the way to the Keys screen. */
  private needsKeys(anchor: HTMLElement, text: string, more = ""): void {
    const box = el("div", { class: "need", id: "need-keys" });
    box.append(el("span", {}, text), ...(more ? [el("span", { class: "lp-dim" }, more)] : []));
    const close = popoverAbove(anchor, box);
    const open = outlineButton(ks.open, { class: "lp-outline accent" });
    open.onclick = () => {
      close();
      this.features.actions.openKeys();
    };
    box.append(open);
  }

  /** Send a message; when the computer is away and it cannot wait, say so on the control. */
  private ask(m: ClientMessage, anchor: HTMLElement): void {
    if (this.conn.send(m) || this.localMode) return;
    popoverAbove(anchor, el("div", { class: "need" }, m.type === "send" ? strings.notSent : strings.notChanged));
  }

  /** True when [key] is not what [part] showed last. */
  private changed(part: string, key: unknown): boolean {
    const k = JSON.stringify(key);
    if (this.drawn.get(part) === k) return false;
    this.drawn.set(part, k);
    return true;
  }

  private pairLink(): HTMLElement {
    return el("a", { class: "lp-outline accent", href: "/pair" }, strings.localPair);
  }

  /** The control behind a message the local connection dropped. */
  private needsComputerFor(m: ClientMessage): void {
    if (m.type === "live.set") this.needsComputer(this.liveBtn, strings.need.live);
    else if (m.type === "send") return; // no computer, so no Send to press
    else if (m.type === "note.add") this.needsComputer(this.addNoteBtn, strings.need.note);
    else this.needsComputer(this.strip, strings.need.options);
  }

  private renderConn(tone: "ok" | "dim" | "warn" | "local"): void {
    // connected says nothing, and a computer that does not answer has the line in the bar: the dot is for the wait between
    this.connDot.className = `conn lp-dot lp-dot-${tone === "local" ? "dim" : tone}${tone === "dim" ? "" : " quiet"}`;
    const label = tone === "local" ? strings.localStatus : tone === "ok" ? strings.connected : tone === "warn" ? strings.offline : strings.connecting;
    this.connDot.setAttribute("aria-label", label);
    this.connDot.title = label;
  }

  private build(): void {
    const top = el("header", { class: "topbar" });
    this.renderConn("dim");
    this.newBtn.append(icon("new_design", 18), el("span", {}, strings.newDesign));
    this.newBtn.onclick = () => (this.localMode ? this.needsComputer(this.newBtn, strings.need.design) : this.features.actions.newDesign(this.newBtn));
    this.liveBtn.append(el("span", { class: "live-label" }, strings.live), el("span", { class: "live-track", "aria-hidden": "true" }));
    this.liveBtn.setAttribute("aria-label", strings.live);
    this.liveBtn.onclick = () => this.conn.send({ v: 1, type: "live.set", on: !(this.conn.state?.live ?? false) });
    this.sendBtn.onclick = () => this.ask({ v: 1, type: "send" }, this.sendBtn);
    this.micBtn.onclick = () => (this.localMode ? this.needsComputer(this.micBtn, strings.need.speech) : void this.toggleMic());
    this.micBtn.hidden = !onComputer();
    const left = this.titleBar.el;
    left.prepend(this.connDot);
    this.topRight.append(this.spendEl, this.newBtn);
    this.topRight.append(this.liveBtn, this.sendBtn);
    this.refChip.onclick = () => this.switchToPending();
    this.clearInkBtn.onclick = () => {
      const s = this.conn.state;
      const old = s && oldInkSwitch(s, s.currentPageId);
      if (old) this.conn.send({ v: 1, type: "layer.show", pageId: s.currentPageId, ...old });
    };
    this.fitChip.onclick = () => this.canvas?.refit();
    this.lane.append(this.pausedEl, this.claudeEl, this.refChip, this.tallyChip, this.clearInkBtn, this.fitChip);
    if (this.localMode) for (const b of [this.liveBtn, this.micBtn, this.addNoteBtn]) b.classList.add("unpaired");
    // the mic is at the right of its words, and stays where it is when they come
    top.append(left, this.lane, this.micLine.el, this.micBtn, this.topRight, el("i", { class: "bar-break", "aria-hidden": "true" }));

    this.buildToolbar();
    this.stage.append(this.canvasEl, this.toolbar);

    this.strip.append(this.options.el, this.foot);

    const head = el("header");
    const shut = iconButton("close", strings.closeTranscript, { class: "lp-icon-btn small", id: "close-transcript" });
    shut.onclick = () => this.showTranscript(false);
    head.append(el("h2", {}, strings.transcript), shut);
    this.talk.append(head, this.transcriptEl);
    this.tuneBtn.onclick = () => {
      this.over = this.over === "steer" ? null : "steer";
      this.layoutSide();
    };
    // a press on the page puts away what was over it
    this.stage.addEventListener("pointerdown", (e) => {
      if (!this.over || this.toolbar.contains(e.target as Node)) return;
      if (this.over === "layers") this.layers.show(false);
      this.over = null;
      this.layoutSide();
    });
    const note = el("form", { class: "note" });
    note.append(this.noteInput, this.addNoteBtn);
    this.noteInput.addEventListener("input", () => {
      if (this.noteStartedAt === null && this.noteInput.value) this.noteStartedAt = this.conn.clock.now();
    });
    note.onsubmit = (e) => {
      e.preventDefault();
      // dimmed, so a click says what it needs even with nothing typed
      if (this.localMode) return this.needsComputer(this.addNoteBtn, strings.need.note);
      const text = this.noteInput.value.trim();
      if (!text) return;
      this.conn.send({ v: 1, type: "note.add", id: newId("note"), text, t: this.noteStartedAt ?? this.conn.clock.now() });
      this.noteInput.value = "";
      this.noteStartedAt = null;
    };
    this.talk.append(note);
    this.side.append(this.talk);

    this.root.append(top, this.stage, this.strip, this.side);
  }

  /** Pen, highlighter, eraser, Examine; the style button; undo and redo. */
  private buildToolbar(): void {
    const tb = this.toolbar;
    tb.replaceChildren();
    for (const t of ["pen", "highlighter", "eraser", "examine"] as ToolName[]) {
      const b = iconButton(TOOL_ICONS[t], strings.tools[t], { "data-tool": t, "aria-pressed": String(this.tools.tool === t) });
      b.onclick = () => this.setTools({ tool: t });
      if (t === "examine") b.title = strings.examineHint;
      if (this.localMode && t === "examine") {
        b.classList.add("unpaired");
        b.onclick = () => this.needsComputer(b, strings.need.examine);
      }
      tb.append(b);
    }
    tb.append(pillDivider());
    const style = el("button", { class: "lp-icon-btn style", id: "style", type: "button", "aria-label": strings.style, title: strings.style });
    const dot = el("span", { class: "style-dot" });
    dot.style.background = this.toolState().color;
    style.append(dot);
    style.onclick = () => {
      if (this.closeStyle) this.closeStyle();
      else this.openStyle(style);
    };
    const picture = iconButton("add_picture", strings.insertPicture, { id: "insert-picture" });
    picture.onclick = () => (this.localMode ? this.needsComputer(picture, strings.need.picture) : this.features.actions.insertPicture());
    if (this.localMode) picture.classList.add("unpaired");
    tb.append(style, picture, pillDivider());
    const undo = iconButton("undo", strings.undo, { id: "undo" });
    undo.onclick = () => this.conn.send({ v: 1, type: "undo", clientId: sessionStorage.getItem("livepad.clientId")! });
    const redo = iconButton("redo", strings.redo, { id: "redo" });
    redo.onclick = () => this.conn.send({ v: 1, type: "redo", clientId: sessionStorage.getItem("livepad.clientId")! });
    const layers = iconButton("layers", strings.layers, { id: "layers-btn", "aria-pressed": String(this.layers?.open ?? false) });
    layers.onclick = () => this.layers.show(!this.layers.open);
    this.layersBtn = layers;
    tb.append(undo, redo, pillDivider(), layers);
    this.renderUndo();
  }

  /** With nothing to take back the two are dimmed, so a press that does nothing is never a surprise. */
  private renderUndo(): void {
    const can = this.conn?.canUndo;
    for (const k of ["undo", "redo"] as const) {
      const b = this.toolbar.querySelector<HTMLButtonElement>(`#${k}`);
      if (b) b.disabled = !can?.[k];
    }
  }

  /** Six ink swatches (not for the highlighter, which is always yellow), then width as a slider. */
  private openStyle(anchor: HTMLElement): void {
    const box = el("div", { class: "style-pop" });
    const sw = el("div", { class: "swatches" });
    const paint = () => {
      sw.replaceChildren(
        ...theme.inks.map((c, i) => {
          const b = el("button", { class: "swatch", type: "button", "data-color": c, "aria-pressed": String(this.tools.color === c), "aria-label": `${strings.colour} ${i + 1}`, title: `${strings.colour} ${i + 1}` });
          b.style.setProperty("--swatch", c);
          b.onclick = () => {
            const tool = this.tools.tool === "eraser" || this.tools.tool === "examine" ? "pen" : this.tools.tool;
            this.setTools({ color: c, tool });
            paint();
          };
          return b;
        }),
      );
    };
    if (this.tools.tool !== "highlighter") {
      paint();
      box.append(sw);
    }
    const label = el("label", { class: "width-label" }, strings.width);
    const range = el("input", { type: "range", min: "0", max: String(theme.widths.length - 1), step: "0.01", value: String(this.tools.widthIdx), "aria-label": strings.width });
    range.oninput = () => this.setTools({ widthIdx: Number(range.value) });
    label.append(range);
    box.append(label);
    this.closeStyle = popoverAbove(anchor, box, () => (this.closeStyle = null));
  }

  private onActivity(): void {
    // a pushed page waits for 3 s of pointer idle
    if (this.pendingRefPage) setTimeout(() => this.maybeSwitch(), 3100);
  }

  private maybeSwitch(): void {
    if (this.pendingRefPage && shouldSwitchPage({ lastPointerAt: this.canvas.lastPointerAt, pointerDown: this.canvas.pointerDown }, performance.now())) {
      this.switchToPending();
    }
  }

  private switchToPending(): void {
    if (!this.pendingRefPage) return;
    this.conn.send({ v: 1, type: "page.select", pageId: this.pendingRefPage });
    this.pendingRefPage = null;
    this.refChip.hidden = true;
  }

  private onState(s: SessionState, m: ServerMessage): void {
    if (m.type === "state" && !this.localMode) {
      // the computer has the session the browser drew before pairing: the local copy can go
      LocalSession.imported(localStorage, s.id);
      localStorage.setItem("livepad.session", s.id);
      this.arrivals.get(s.id)?.();
      this.arrivals.delete(s.id);
      if (s.id !== this.shownId) {
        this.shownId = s.id;
        this.slots = new SlotMemory();
        this.canvas.refit();
      }
    }
    // a hand at this window that drew nothing is news to the computer: the mic stays on then
    if (m.type === "mic.off" && this.mic && !(m.why === "idle" && performance.now() - this.handAt < MIC_IDLE_MS)) {
      void this.stopMic();
      if (m.why === "idle") this.micLine.leave(strings.micIdle);
      else toast(strings.micTwice);
    }
    if (m.type === "ref.pushed") {
      this.pendingRefPage = m.page.id;
      if (shouldSwitchPage({ lastPointerAt: this.canvas.lastPointerAt, pointerDown: this.canvas.pointerDown }, performance.now())) this.switchToPending();
      else this.refChip.hidden = false;
    }
    if (m.type === "op" && m.op.type === "page.select") {
      this.canvas.refit();
      if (this.pendingRefPage === m.op.pageId) {
        this.pendingRefPage = null;
        this.refChip.hidden = true;
      }
    }
    // the paused chip in the lane already says this one, with the button that ends it
    if (m.type === "notice") this.onNotice(s, m.text, m.level);
    const news = roundNews(s, m);
    if (news === "good") {
      this.roundNotice = "";
      this.trouble.landed();
    } else if (news === "bad") void this.trouble.failed();
    this.features.onMessage(m);
    this.features.onState(s);
    this.sliders.onState(s);
    this.layers.onState();
    // pictures may have come or gone: their place with them
    if ((m.type === "state" || m.type === "round.started" || m.type === "op") && this.changed("strip-class", this.stripClass())) this.layout();
    else if (m.type === "state") this.layoutSide();
    this.canvas.draw();
    this.renderUndo();
    this.renderTop(s);
    this.renderStrip(s);
    this.renderFoot(s);
    if (m.type === "transcript.partial" || m.type === "transcript.final") this.micLine.say(m.segment.text);
    // speech went away while the mic was on: do not go on pretending
    if (m.type === "state" && s.speechAvailable === false && this.mic) {
      void this.stopMic();
      this.needsKeys(this.micBtn, ks.noSpeech, ks.noSpeechPhone);
    }
    if (m.type === "transcript.partial" && this.renderPartial()) return;
    if (m.type === "state" || m.type === "transcript.final" || m.type === "transcript.partial" || (m.type === "op" && m.op.type === "transcript.edit")) this.renderTranscript(s);
  }

  private onNotice(s: SessionState, text: string, tone: "info" | "warn"): void {
    if (s.budget.paused && text.startsWith("Live paused")) return; // lp-literal-ok: a server text
    if (isRoundNotice(text)) {
      this.roundNotice = text;
      return;
    }
    const speech = speechTrouble(text);
    if (!speech) return toast(text, tone);
    const w = speechWords(speech);
    const act = w.act!;
    if (!onComputer()) toast(w.news, "warn");
    else toast(w.news, "warn", "keys" in act ? { label: ks.open, run: () => this.features.actions.openKeys() } : { label: ks.addCredit, run: () => void window.open(act.billing, "_blank", "noopener,noreferrer") });
  }

  private renderTop(s: SessionState): void {
    this.titleBar.render(s);
    if (!this.localMode) this.sendBtn.hidden = !sendShown(s);
    this.liveBtn.hidden = !this.localMode && s.picturesAvailable === false;
    this.liveBtn.setAttribute("aria-checked", String(s.live));
    this.liveBtn.title = s.live ? strings.liveOn : strings.liveOff;

    const b = s.budget;
    if (this.changed("paused", [b.paused, b.capDayAud, b.capSessionAud, b.dayAud >= b.capDayAud])) {
      if (b.paused) {
        const day = b.capDayAud > 0 && b.dayAud >= b.capDayAud;
        const add = outlineButton(strings.addTwo, { id: "budget-extend" });
        add.onclick = () => this.ask({ v: 1, type: "budget.extend", aud: 2 }, add);
        this.pausedEl.replaceChildren(chip(day ? strings.pausedDay(aud(b.capDayAud)) : strings.pausedSession(aud(b.capSessionAud)), "warn"), add);
      }
      this.pausedEl.hidden = !b.paused;
    }

    // the tally chip: the option under the drawing has left the strip
    const picked = s.pages.find((p) => p.id === s.currentPageId)?.underlay?.optionId;
    const gone = !!picked && !this.slots.view(s.currentPageId, s.rounds).some((v) => v.optionId === picked);
    if (this.changed("tally", gone)) {
      const c = chip(strings.underDrawing, "tally");
      const x = iconButton("close", strings.underDrawingClear, { class: "lp-icon-btn small" });
      x.onclick = () => this.conn.send({ v: 1, type: "option.pick", optionId: null });
      c.append(x);
      this.tallyChip.replaceChildren(c);
      this.tallyChip.hidden = !gone;
    }

    const old = oldInkSwitch(s, s.currentPageId);
    this.clearInkBtn.hidden = !old;
    if (old) this.clearInkBtn.querySelector(".lp-chip-text")!.textContent = old.on ? strings.showOldInk : strings.clearOldInk;
    this.renderClaude();
  }

  private renderClaude(): void {
    const s = this.conn?.state;
    const line = claudeLine(s?.claude, this.conn?.clock.now() ?? 0);
    this.claudeEl.classList.toggle("warn", line?.key === "notListening");
    let text = "";
    if (line) text = line.key === "done" || line.key === "received" ? (line.text ?? strings.ai[line.key]) : strings.ai[line.key];
    if (this.claudeEl.dataset.text !== text) {
      this.claudeEl.dataset.text = text;
      const words = el("span", { class: "claude-text" }, text);
      const all = outlineButton(strings.readAll, { id: "claude-all" });
      all.onclick = () => popoverAbove(all, el("div", { class: "claude-full" }, text));
      this.claudeEl.replaceChildren(...(text ? [statusDot(line?.key === "notListening" ? "warn" : "accent"), words, all] : []));
    }
    this.claudeEl.classList.toggle("short", text.length <= 24);
    // offline, the lane is for that; an old answer under it would read as news
    this.claudeEl.hidden = !text || !this.features?.offline.hidden;
    this.fitClaude();
  }

  /** Read all shows only when the answer is longer than its two lines. */
  private fitClaude(): void {
    const words = this.claudeEl.querySelector<HTMLElement>(".claude-text");
    const all = this.claudeEl.querySelector<HTMLElement>("#claude-all");
    if (!words || !all || this.claudeEl.hidden) return;
    const cut = words.scrollHeight > words.clientHeight + 2;
    if (all.hidden === cut) all.hidden = !cut;
  }

  private renderStrip(s: SessionState): void {
    if (this.localMode) {
      this.options.instead("local", () => {
        const need = el("div", { class: "need in-strip" });
        need.append(el("span", {}, strings.need.options), this.pairLink());
        return need;
      });
      return;
    }
    if (this.noPictures(s)) {
      this.options.instead("none", () => this.keysLine());
      return;
    }
    const picked = s.pages.find((p) => p.id === s.currentPageId)?.underlay?.optionId;
    const empty = s.budget.paused ? strings.noOptionsPaused : s.live ? (ownGpu(s) ? strings.noOptions : strings.noOptionsPublic) : strings.noOptionsOff;
    this.options.render(this.slots.view(s.currentPageId, s.rounds), picked, empty, s.gpu === "warming" ? this.gpuText(s) : "");
  }

  /** The first start: pictures need two keys, one button to set them, and a way to put the line away for good. */
  private keysLine(): HTMLElement {
    const box = el("div", { class: "need in-strip", id: "no-pictures" });
    const here = onComputer();
    const text = el("span", {}, here ? ks.needTwo : ks.picturesOffElsewhere);
    const add = outlineButton(ks.add, { class: "lp-outline accent", id: "add-keys" });
    add.onclick = () => this.features.actions.openKeys();
    const hide = el("button", { class: "lp-text-btn", id: "hide-keys-line", type: "button" }, ks.hide);
    hide.onclick = () => {
      localStorage.setItem(KEYS_LINE, "gone");
      this.changed("strip-class", this.stripClass());
      this.layout();
    };
    box.append(text, ...(here ? [add] : []), hide);
    // one of the two may be there already
    if (here) void new Api(location.origin, this.token ?? "").keys().then((r) => (text.textContent = picturesNeed(r.keys))).catch(() => {});
    return box;
  }

  /** What a cold GPU has left, from the estimate and when it came; with the estimate used up, that it goes on. */
  private gpuText(s: SessionState): string {
    const left = this.gpuLeft(s);
    return left === undefined ? strings.gpu.warming : left === 0 ? strings.gpuSlow : strings.gpuLeft(duration(left));
  }

  private gpuLeft(s: SessionState): number | undefined {
    if (s.gpuEtaMs !== this.etaFor) {
      this.etaFor = s.gpuEtaMs;
      this.etaAt = performance.now();
    }
    return secondsLeft(s.gpuEtaMs, performance.now() - this.etaAt);
  }

  /** The reserved row under the options: GPU warm-up and spend. */
  private renderFoot(s: SessionState): void {
    const r = theme.readouts;
    const parts: HTMLElement[] = [];
    const left = s.gpu === "warming" ? this.gpuLeft(s) : undefined;
    const bud = s.budget;
    if (!this.changed("foot", [r, s.gpu, left, aud(bud.sessionAud), bud.capSessionAud, bud.paused, s.picturesAvailable])) return;
    const onSpend = document.activeElement?.id === "spend";
    this.spendEl.replaceChildren();
    if (s.gpu === "warming") {
      const elapsed = performance.now() - this.etaAt;
      const g = el("span", { class: "readout gpu", role: "status" });
      if (r !== "off" && s.gpuEtaMs !== undefined) g.append(level(warmFraction(s.gpuEtaMs, elapsed), r === "full" ? "accent" : "dim"));
      g.append(el("span", { class: "fig" }, r === "full" || left === undefined || left === 0 ? this.gpuText(s) : r === "off" ? strings.gpu.warming : duration(left)));
      g.setAttribute("aria-label", strings.gpu.warming);
      parts.push(g);
    } else {
      this.etaFor = undefined;
    }
    parts.push(this.tuneBtn);
    const b = s.budget;
    // nothing is spent where nothing can be made
    if (!this.localMode && !(s.picturesAvailable === false && b.sessionAud === 0) && (b.paused || r !== "off")) {
      const tone = spendTone(b.sessionAud, b.capSessionAud, b.paused);
      const btn = el("button", { class: `readout spend${tone !== "normal" ? " warn" : ""}`, type: "button", id: "spend", "aria-label": strings.spendLabel, title: strings.spendLabel });
      btn.append(el("span", { class: "fig" }, r === "full" ? strings.spendOf(aud(b.sessionAud), aud(b.capSessionAud)) : aud(b.sessionAud)));
      btn.onclick = () => this.openSpend(btn);
      this.spendEl.append(btn);
    }
    this.foot.replaceChildren(...parts);
    if (onSpend) this.spendEl.querySelector<HTMLElement>("#spend")?.focus();
  }

  private openSpend(anchor: HTMLElement): void {
    const b = this.conn.state?.budget;
    if (!b) return;
    const box = el("div", { class: "spend-pop" });
    box.append(
      el("h3", {}, strings.spend),
      el("p", { class: "fig" }, strings.spendSession(aud(b.sessionAud), aud(b.capSessionAud))),
      el("p", { class: "fig" }, strings.spendDay(aud(b.dayAud), aud(b.capDayAud))),
    );
    let close = () => {};
    if (b.paused) {
      const add = outlineButton(strings.addTwo, { class: "lp-outline accent" });
      add.onclick = () => {
        close();
        this.ask({ v: 1, type: "budget.extend", aud: 2 }, anchor);
      };
      box.append(add);
    }
    close = popoverAbove(anchor, box);
  }

  private renderTranscript(s: SessionState): void {
    const active = document.activeElement;
    if (active && this.transcriptEl.contains(active)) return; // don't disturb an edit in progress
    const box = this.transcriptEl;
    // new words pull the list along only for someone reading the end of it
    const top = box.scrollTop;
    const atEnd = box.scrollHeight - top - box.clientHeight < 48;
    const finals = s.segments.filter((x) => x.final).sort((a, b) => a.t0 - b.t0);
    const t0 = finals[0]?.t0 ?? 0;
    const rows: HTMLElement[] = [];
    for (const seg of finals) {
      if (!seg.text.trim()) continue;
      const row = el("div", { class: "seg", "data-segment": seg.id });
      row.append(el("span", { class: "time" }, timecode(seg.t0 - t0)));
      const text = el("span", { class: "text", contenteditable: "plaintext-only", spellcheck: "true" }, seg.text);
      const commit = () => {
        const v = (text.textContent ?? "").replace(/\s+/g, " ").trim();
        if (v && v !== seg.text) this.conn.send({ v: 1, type: "transcript.edit", segmentId: seg.id, text: v });
      };
      text.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          text.blur();
        }
        if (e.key === "Escape") {
          text.textContent = seg.text;
          text.blur();
        }
      });
      text.addEventListener("blur", () => {
        commit();
        setTimeout(() => this.conn.state && this.renderTranscript(this.conn.state), 0);
      });
      row.append(text);
      if (seg.src === "typed") row.append(el("span", { class: "tag" }, strings.typed));
      else if (seg.edited) row.append(el("span", { class: "tag" }, strings.edited));
      rows.push(row);
    }
    const p = this.conn.partial;
    if (p) {
      const row = el("div", { class: "seg partial" });
      row.append(el("span", { class: "time" }, ""), el("span", { class: "text" }, p.text));
      rows.push(row);
    }
    if (rows.length === 0) rows.push(el("div", { class: "empty" }, this.localMode ? strings.need.speech : strings.noTranscript));
    box.replaceChildren(...rows);
    const settle = () => (box.scrollTop = atEnd ? box.scrollHeight : top);
    settle();
    requestAnimationFrame(settle); // the badges come in after the rows and can wrap them
  }

  /** Words still being said change one row, so a selection further up is left alone. */
  private renderPartial(): boolean {
    const p = this.conn.partial;
    const row = this.transcriptEl.querySelector(".seg.partial .text");
    if (!p || !row) return false;
    const atEnd = this.transcriptEl.scrollHeight - this.transcriptEl.scrollTop - this.transcriptEl.clientHeight < 48;
    row.textContent = p.text;
    if (atEnd) this.transcriptEl.scrollTop = this.transcriptEl.scrollHeight;
    return true;
  }

  /** designs asked for and not here yet */
  private arrivals = new Map<string, () => void>();
  private micStarting = false;
  /** when a pen, mouse or finger last did something in this window */
  private handAt = 0;
  private micLine = new MicLine(() => this.showTranscript(true), () => {}, () => this.tools.color);

  private async toggleMic(): Promise<void> {
    if (this.micStarting) return;
    if (this.mic) return this.stopMic();
    if (this.conn.state?.speechAvailable === false) {
      // it would listen and make nothing of it: say so instead of going on
      return this.needsKeys(this.micBtn, ks.noSpeech, ks.noSpeechPhone);
    }
    this.micStarting = true;
    try {
      this.mic = await Mic.start(this.conn, {
        level: (v) => {
          this.micLine.level(v);
        },
        ended: () => {
          void this.stopMic();
          toast(strings.micEnded, "warn");
        },
      });
      this.conn.send({ v: 1, type: "mic.state", on: true });
      this.micLook(true);
    } catch (e) {
      toast({ denied: strings.micDenied, none: strings.micNone, busy: strings.micBusy }[micTrouble(e)], "warn");
    } finally {
      this.micStarting = false;
    }
  }

  private async stopMic(): Promise<void> {
    const mic = this.mic;
    this.mic = null;
    this.conn.send({ v: 1, type: "mic.state", on: false });
    this.micLook(false);
    await mic?.stop();
  }

  private micLook(on: boolean): void {
    const label = on ? strings.micOn : strings.micOff;
    this.micLine.on(on);
    this.micBtn.replaceChildren(icon(on ? "stop" : "mic"));
    this.micBtn.setAttribute("aria-pressed", String(on));
    this.micBtn.setAttribute("aria-label", label);
    this.micBtn.title = label;
  }
}
