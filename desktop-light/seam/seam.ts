// The light desktop app's side of the host seam (web/src/host/host.ts,
// architecture-review-3 section 4). Bundled into one script that the shell
// runs at document start in the main window and the overlay. What the page
// asks for synchronously (role, caps, state, shortcut labels) is baked in when
// the window is made. On any other origin it does nothing, and the shell
// checks the window and its address again on every command.

import type { FlightSide, HostCaps, HostFrame, HostState, LivepadHost, PagePicture, PopOutOptions, Rect } from "../../web/src/host/host.js";

export interface Init {
  /** the chosen server's origin; nothing is exposed anywhere else */
  origin: string;
  role: "main" | "overlay";
  caps: HostCaps;
  state: HostState;
  /** as the system writes them: { clickThrough: "⌥⇧⌘T", ... }; only registered ones */
  shortcuts: Record<string, string>;
  /** the edge round the overlay's page; a width of 0 in the main window */
  frame: HostFrame;
}

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

/** What the shell calls into the page with `eval`. */
export interface FromShell {
  state(s: HostState): void;
  command(c: string): void;
  frame(f: HostFrame): void;
  /** for the way out and back; `null` when the page has nothing to show */
  picture(leaving: boolean): PagePicture | null;
  place(): Rect | null;
  /** says "ready" once the page has drawn what it shows now */
  settle(): void;
}

export interface DesktopHost extends LivepadHost {
  role: "main" | "overlay";
  shortcuts: Record<string, string>;
  onCommand(fn: (c: string) => void): () => void;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: { invoke: Invoke };
    __livepadSeam?: FromShell;
  }
}

/** how often the handle's place is looked at while click-through is on */
const HANDLE_EVERY_MS = 500;
/** a page that draws no frames counts as settled after this long */
const SETTLE_MS = 250;
const NO_DRAG = "button, input, select, textarea, a, label, [data-lp-clickable], .lp-ov-drop, .lp-ov-grip";

/** A press that moves the window: the primary button, inside [data-lp-drag], not on a control. */
export function startsDrag(e: MouseEvent): boolean {
  const t = e.target as Element | null;
  if (e.button !== 0 || !t || typeof t.closest !== "function") return false;
  return !!t.closest("[data-lp-drag]") && !t.closest(NO_DRAG);
}

/** The visible [data-lp-clickable] elements, in the window's CSS px. */
export function handleRects(doc: Document): Rect[] {
  return Array.from(doc.querySelectorAll<HTMLElement>("[data-lp-clickable]"))
    .filter((el) => !el.closest("[hidden]"))
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0)
    .map((r) => ({ x: r.left, y: r.top, width: r.width, height: r.height }));
}

/** The picture as the command sends it: raw bytes, or a list of numbers when WebKit blocks the fast path. */
export function pngBlob(v: unknown): Blob | null {
  const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : v instanceof Uint8Array || Array.isArray(v) ? new Uint8Array(v as ArrayLike<number>) : null;
  return bytes?.length ? new Blob([bytes], { type: "image/png" }) : null;
}

export function install(win: Window, init: Init): DesktopHost | null {
  const invoke = win.__TAURI_INTERNALS__?.invoke;
  if (win.location.origin !== init.origin || !invoke) return null;
  const doc = win.document;
  let state: HostState = { ...init.state };
  const stateFns = new Set<(s: HostState) => void>();
  const commandFns = new Set<(c: string) => void>();
  let frame: HostFrame = { ...init.frame };
  const frameFns = new Set<(f: HostFrame) => void>();
  let side: FlightSide | null = null;
  const ready = async () => void (await invoke("seam_ready"));
  /** a page that cannot answer costs the animation, never the pop out */
  const attempt = <T>(fn: () => T | null | undefined): T | null => {
    try {
      return fn() ?? null;
    } catch {
      return null;
    }
  };

  // ---- opacity: the window itself has none to set, so the page's root carries it
  const paint = () => {
    if (init.role === "overlay" && doc.documentElement) doc.documentElement.style.opacity = state.windowOpacity < 1 ? String(state.windowOpacity) : "";
  };

  // ---- the handle: while click-through is on the shell watches the pointer and needs to know where it is
  let timer: ReturnType<typeof setInterval> | undefined;
  let sent = "";
  const report = () => {
    const rects = handleRects(doc);
    const now = JSON.stringify(rects);
    if (now === sent) return;
    sent = now;
    void invoke("seam_handle_rects", { rects }).catch(() => {});
  };
  const watchHandle = () => {
    if (init.role !== "overlay") return;
    if (state.clickThrough && timer === undefined) {
      sent = "";
      timer = setInterval(report, HANDLE_EVERY_MS);
      // after the page has drawn it
      setTimeout(report, 0);
    } else if (!state.clickThrough && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  const apply = (v: unknown) => {
    const s = v as HostState | null;
    if (!s || typeof s.poppedOut !== "boolean") return;
    const same = s.poppedOut === state.poppedOut && s.clickThrough === state.clickThrough && s.windowOpacity === state.windowOpacity;
    state = { poppedOut: s.poppedOut, clickThrough: s.clickThrough, windowOpacity: s.windowOpacity };
    if (same) return;
    paint();
    for (const fn of [...stateFns]) fn({ ...state });
    watchHandle();
  };
  const ask = async (cmd: string, args?: Record<string, unknown>) => apply(await invoke(cmd, args));

  const shell: FromShell = {
    state: apply,
    command: (c) => {
      const cmd = String(c);
      for (const fn of [...commandFns]) fn(cmd);
      // the client listens for these: "livepadhost:capture", "livepadhost:popout"
      win.dispatchEvent(new Event(`livepadhost:${cmd.toLowerCase()}`));
    },
    frame: (f) => {
      frame = { width: Number(f.width) || 0, glass: !!f.glass };
      for (const fn of [...frameFns]) fn({ ...frame });
    },
    picture: (leaving) => attempt(() => side?.picture(leaving)),
    place: () => attempt(() => side?.place()),
    settle: () => {
      // two frames: the first may have been under way before the change. A hidden page has none.
      let done = false;
      const say = () => {
        if (!done) void ready().catch(() => {});
        done = true;
      };
      win.requestAnimationFrame(() => win.requestAnimationFrame(say));
      setTimeout(say, SETTLE_MS);
    },
  };
  Object.defineProperty(win, "__livepadSeam", { value: Object.freeze(shell), enumerable: false });

  if (init.role === "overlay") {
    // The shell moves the window. WKWebView knows no -webkit-app-region; WebView2
    // does, and would take the press before the page and the shell hear of it.
    const Sheet = (win as Window & { CSSStyleSheet?: typeof CSSStyleSheet }).CSSStyleSheet;
    if (Sheet) {
      const s = new Sheet();
      s.replaceSync("[data-lp-drag]{-webkit-app-region:no-drag!important}");
      doc.adoptedStyleSheets = [...(doc.adoptedStyleSheets ?? []), s];
    }
    win.addEventListener(
      "mousedown",
      (e) => {
        if (!startsDrag(e)) return;
        e.preventDefault();
        void invoke("seam_drag").catch(() => {});
      },
      { capture: true },
    );
    win.addEventListener("resize", () => timer !== undefined && setTimeout(report, 0));
    paint();
    if (!doc.documentElement) doc.addEventListener("readystatechange", paint, { once: true });
    watchHandle();
  }

  const on = <T>(set: Set<T>, fn: T) => {
    set.add(fn);
    return () => {
      set.delete(fn);
    };
  };
  const host: DesktopHost = {
    v: 1,
    kind: "desktop",
    caps: { ...init.caps },
    role: init.role,
    popOut: async (o: PopOutOptions) =>
      !!(await invoke("seam_pop_out", { o: { sessionId: String(o?.sessionId ?? ""), pageId: String(o?.pageId ?? ""), aspect: Number(o?.aspect) || 0 } })),
    popIn: () => ask("seam_pop_in"),
    state: () => ({ ...state }),
    onState: (fn) => on(stateFns, fn),
    setClickThrough: (v) => ask("seam_click_through", { on: !!v }),
    setWindowOpacity: (v) => ask("seam_opacity", { v: Number(v) || 0 }),
    setSize: (o) => ask("seam_size", { o: { width: Number(o?.width) || 0, height: Number(o?.height) || 0 } }),
    captureUnder: async (r) => {
      const rect = { x: Number(r?.x), y: Number(r?.y), width: Number(r?.width), height: Number(r?.height) };
      if (!Object.values(rect).every(Number.isFinite)) return null;
      return pngBlob(await invoke("seam_capture", { rect }).catch(() => null));
    },
    onCommand: (fn) => on(commandFns, fn),
    get frame() {
      return { ...frame };
    },
    onFrame: (fn) => on(frameFns, fn),
    setLook: async (o) => void (await invoke("seam_look", { o: { dark: !!o?.dark, clear: !!o?.clear } })),
    ready,
    setFlight: (s) => void (side = s),
    ...(init.shortcuts.clickThrough ? { clickThroughShortcut: init.shortcuts.clickThrough } : {}),
    shortcuts: { ...init.shortcuts },
  };
  Object.defineProperty(win, "livepadHost", { value: host, enumerable: true });
  // the baked state is from when the window was made; after a reload it can be old
  void ask("seam_state").catch(() => {});
  return host;
}
