// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { electronHost } from "../../web/src/host/electron.js";
import { handleRects, install, pngBlob, startsDrag, type Init } from "./seam.js";

const ORIGIN = "http://127.0.0.1:7841";
const ALL = { popOut: true, alwaysOnTop: true, transparent: true, clickThrough: true, windowOpacity: true, captureUnder: true, resize: true };
const PLAIN = { width: 12, glass: false };
const OPEN = { poppedOut: true, clickThrough: false, windowOpacity: 1 };

type Answer = unknown | ((args: Record<string, unknown> | undefined) => unknown);

/** A window of its own, with the shell's side answered from a table. */
function setup(o: Partial<Init> & { at?: string; Sheet?: unknown; answers?: Record<string, Answer> } = {}) {
  const calls: [string, Record<string, unknown> | undefined][] = [];
  const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    calls.push([cmd, args]);
    const a = o.answers?.[cmd];
    return typeof a === "function" ? (a as (x: unknown) => unknown)(args) : (a ?? null);
  });
  const target = new EventTarget();
  const doc = document.implementation.createHTMLDocument("t");
  const win = Object.assign(target, { location: { origin: o.at ?? ORIGIN }, document: doc, CSSStyleSheet: o.Sheet, __TAURI_INTERNALS__: { invoke } }) as unknown as Window;
  const host = install(win, { origin: ORIGIN, role: "overlay", caps: ALL, state: OPEN, frame: { width: 12, glass: true }, shortcuts: { clickThrough: "⌥⇧⌘T", capture: "⌥⇧⌘C" }, ...o });
  return { win, doc, host: host!, calls, invoke, sent: (cmd: string) => calls.filter((c) => c[0] === cmd).map((c) => c[1]) };
}

function place(el: HTMLElement, r: { x: number; y: number; width: number; height: number }) {
  el.getBoundingClientRect = () => ({ ...r, left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height, toJSON: () => r }) as DOMRect;
}

describe("what the page gets", () => {
  it("is the seam's v 1 shape, kind desktop, and the client takes it", () => {
    const t = setup();
    expect(t.win.livepadHost).toBe(t.host);
    expect(t.host).toMatchObject({ v: 1, kind: "desktop", role: "overlay", caps: ALL, clickThroughShortcut: "⌥⇧⌘T", shortcuts: { clickThrough: "⌥⇧⌘T", capture: "⌥⇧⌘C" } });
    expect(t.host.state()).toEqual(OPEN);
    const seen = electronHost(t.host);
    expect(seen.kind).toBe("desktop");
    expect(seen.caps).toEqual(ALL);
  });
  it("is nothing on any other origin, or without the shell", () => {
    const t = setup({ at: "https://evil.example" });
    expect(t.host).toBeNull();
    expect(t.win.livepadHost).toBeUndefined();
    expect(t.win.__livepadSeam).toBeUndefined();
    expect(t.invoke).not.toHaveBeenCalled();
    expect(install({ location: { origin: ORIGIN }, document } as unknown as Window, { origin: ORIGIN, role: "main", caps: ALL, state: OPEN, frame: PLAIN, shortcuts: {} })).toBeNull();
  });
  it("has no click-through hint when that shortcut is off", () => {
    expect(setup({ shortcuts: {} }).host).not.toHaveProperty("clickThroughShortcut");
  });
  it("cannot be swapped by the page", () => {
    const t = setup();
    expect(() => {
      "use strict";
      (t.win as { livepadHost: unknown }).livepadHost = {};
    }).toThrow();
  });
});

describe("commands", () => {
  it("pop out sends plain values and gives the answer back", async () => {
    const t = setup({ role: "main", answers: { seam_pop_out: true } });
    expect(await t.host.popOut({ sessionId: "s_1", pageId: "p_1", aspect: 4 / 3 })).toBe(true);
    expect(t.sent("seam_pop_out")).toEqual([{ o: { sessionId: "s_1", pageId: "p_1", aspect: 4 / 3 } }]);
    const refused = setup({ role: "main", answers: { seam_pop_out: false } });
    expect(await refused.host.popOut({ sessionId: "s_1", pageId: "p_1", aspect: NaN })).toBe(false);
    expect(refused.sent("seam_pop_out")).toEqual([{ o: { sessionId: "s_1", pageId: "p_1", aspect: 0 } }]);
  });
  it("the state is up to date once a command has answered", async () => {
    const t = setup({ answers: { seam_click_through: { ...OPEN, clickThrough: true } } });
    const heard: unknown[] = [];
    t.host.onState((s) => heard.push(s));
    await t.host.setClickThrough(true);
    expect(t.host.state().clickThrough).toBe(true);
    expect(heard).toEqual([{ ...OPEN, clickThrough: true }]);
    await t.host.setClickThrough(true);
    expect(heard).toHaveLength(1);
    await t.host.setClickThrough(false);
  });
  it("size, opacity and pop in go through", async () => {
    const t = setup();
    await t.host.setSize({ width: 300, height: 100 });
    await t.host.setWindowOpacity(0.6);
    await t.host.popIn();
    expect(t.calls.slice(1)).toEqual([
      ["seam_size", { o: { width: 300, height: 100 } }],
      ["seam_opacity", { v: 0.6 }],
      ["seam_pop_in", undefined],
    ]);
  });
  it("asks for the state once at the start, for a page loaded again later", async () => {
    const t = setup({ role: "main", state: { poppedOut: false, clickThrough: false, windowOpacity: 1 }, answers: { seam_state: OPEN } });
    await vi.waitFor(() => expect(t.host.state().poppedOut).toBe(true));
  });
});

describe("from the shell", () => {
  it("state reaches every listener until it lets go", () => {
    const t = setup();
    const a = vi.fn();
    const off = t.host.onState(a);
    t.win.__livepadSeam!.state({ ...OPEN, windowOpacity: 0.5 });
    off();
    t.win.__livepadSeam!.state({ ...OPEN, windowOpacity: 0.7 });
    expect(a).toHaveBeenCalledTimes(1);
    expect(t.host.state().windowOpacity).toBe(0.7);
  });
  it("commands become the DOM events the client listens for", () => {
    const t = setup();
    const heard: string[] = [];
    t.win.addEventListener("livepadhost:capture", () => heard.push("capture event"));
    t.win.addEventListener("livepadhost:popout", () => heard.push("popout event"));
    t.host.onCommand((c) => heard.push(c));
    t.win.__livepadSeam!.command("capture");
    t.win.__livepadSeam!.command("popOut");
    expect(heard).toEqual(["capture", "capture event", "popOut", "popout event"]);
  });
  it("opacity sits on the overlay's root, never on the main window's", () => {
    const t = setup({ state: { ...OPEN, windowOpacity: 0.4 } });
    expect(t.doc.documentElement.style.opacity).toBe("0.4");
    t.win.__livepadSeam!.state({ ...OPEN, windowOpacity: 0.6 });
    expect(t.doc.documentElement.style.opacity).toBe("0.6");
    t.win.__livepadSeam!.state(OPEN);
    expect(t.doc.documentElement.style.opacity).toBe("");
    const m = setup({ role: "main", state: { ...OPEN, windowOpacity: 0.4 } });
    expect(m.doc.documentElement.style.opacity).toBe("");
  });
});

describe("capture", () => {
  it("comes back as a PNG blob, from raw bytes or a list of numbers", async () => {
    const bytes = [137, 80, 78, 71];
    for (const v of [new Uint8Array(bytes).buffer, bytes, new Uint8Array(bytes)]) {
      const b = pngBlob(v)!;
      expect([b.type, b.size]).toEqual(["image/png", 4]);
    }
    const t = setup({ answers: { seam_capture: new Uint8Array(bytes).buffer } });
    expect((await t.host.captureUnder({ x: 1, y: 2, width: 3, height: 4 }))?.size).toBe(4);
    expect(t.sent("seam_capture")).toEqual([{ rect: { x: 1, y: 2, width: 3, height: 4 } }]);
  });
  it("refused, failed or asked for nonsense: null, so Send still goes out", async () => {
    expect(await setup({ answers: { seam_capture: new ArrayBuffer(0) } }).host.captureUnder({ x: 0, y: 0, width: 1, height: 1 })).toBeNull();
    const broken = setup({
      answers: {
        seam_capture: () => {
          throw new Error("not allowed");
        },
      },
    });
    expect(await broken.host.captureUnder({ x: 0, y: 0, width: 1, height: 1 })).toBeNull();
    expect(await broken.host.captureUnder({ x: NaN, y: 0, width: 1, height: 1 })).toBeNull();
    expect(broken.sent("seam_capture")).toHaveLength(1);
  });
});

describe("the handle's place", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const on = { ...OPEN, clickThrough: true };

  it("is sent when click-through goes on, again only when it moves, and never while it is off", () => {
    const t = setup();
    const el = t.doc.body.appendChild(t.doc.createElement("button"));
    el.setAttribute("data-lp-clickable", "");
    place(el, { x: 100, y: 8, width: 180, height: 32 });
    vi.advanceTimersByTime(3000);
    expect(t.sent("seam_handle_rects")).toEqual([]);
    t.win.__livepadSeam!.state(on);
    vi.advanceTimersByTime(3000);
    expect(t.sent("seam_handle_rects")).toEqual([{ rects: [{ x: 100, y: 8, width: 180, height: 32 }] }]);
    place(el, { x: 40, y: 8, width: 180, height: 32 });
    vi.advanceTimersByTime(500);
    expect(t.sent("seam_handle_rects")).toHaveLength(2);
    t.win.__livepadSeam!.state(OPEN);
    place(el, { x: 0, y: 8, width: 180, height: 32 });
    vi.advanceTimersByTime(3000);
    expect(t.sent("seam_handle_rects")).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("leaves out hidden and empty ones", () => {
    const doc = document.implementation.createHTMLDocument("t");
    for (const [hidden, width] of [[false, 10], [true, 10], [false, 0]] as const) {
      const el = doc.body.appendChild(doc.createElement("div"));
      el.setAttribute("data-lp-clickable", "");
      el.hidden = hidden;
      place(el, { x: 1, y: 1, width, height: 5 });
    }
    expect(handleRects(doc)).toEqual([{ x: 1, y: 1, width: 10, height: 5 }]);
  });
});

describe("the web view's own window dragging", () => {
  it("is off in the overlay, so that the press reaches the page and the shell", () => {
    const rules: string[] = [];
    class Sheet {
      replaceSync(css: string) {
        rules.push(css);
      }
    }
    const t = setup({ Sheet });
    expect(t.doc.adoptedStyleSheets).toHaveLength(1);
    expect(rules).toEqual(["[data-lp-drag]{-webkit-app-region:no-drag!important}"]);
    expect(setup({ Sheet, role: "main" }).doc.adoptedStyleSheets ?? []).toHaveLength(0);
  });
});

describe("dragging by the bar", () => {
  const html = `<div data-lp-drag id="bar"><span id="gap"></span><button id="b"><i id="icon"></i></button><input id="i"><div data-lp-clickable id="c"></div></div><canvas id="canvas"></canvas>`;
  const press = (t: ReturnType<typeof setup>, id: string, button = 0) => {
    t.doc.body.innerHTML = html;
    const e = new MouseEvent("mousedown", { button, cancelable: true });
    Object.defineProperty(e, "target", { value: t.doc.getElementById(id) });
    t.win.dispatchEvent(e);
    return e;
  };
  it("starts on the bar itself, not on its controls, the page or another button", () => {
    const t = setup();
    for (const id of ["bar", "gap"]) press(t, id);
    expect(t.sent("seam_drag")).toHaveLength(2);
    for (const id of ["b", "icon", "i", "c", "canvas"]) expect(startsDrag(press(t, id)), id).toBe(false);
    press(t, "bar", 2);
    expect(t.sent("seam_drag")).toHaveLength(2);
  });
  it("does nothing in the main window", () => {
    const t = setup({ role: "main" });
    press(t, "bar");
    expect(t.sent("seam_drag")).toEqual([]);
  });
});

describe("the edge round the page", () => {
  it("is known at once and follows the shell; the client sees both", () => {
    const t = setup();
    const seen = electronHost(t.host);
    expect(seen.frame).toEqual({ width: 12, glass: true });
    const heard: unknown[] = [];
    seen.onFrame!((f) => heard.push(f));
    t.win.__livepadSeam!.frame(PLAIN);
    expect(heard).toEqual([PLAIN]);
    expect(seen.frame).toEqual(PLAIN);
  });
  it("is told the page's theme and whether the middle must stay clear", async () => {
    const t = setup();
    await t.host.setLook!({ dark: true, clear: false });
    expect(t.sent("seam_look")).toEqual([{ o: { dark: true, clear: false } }]);
  });
});

describe("the way out and back", () => {
  const rect = { x: 1, y: 2, width: 3, height: 4 };
  const picture = { rect, part: { x: 0, y: 0, width: 1, height: 1 }, image: "data:image/png;base64,AA==" };
  it("the shell gets the page's picture and place, and says when the window is going", () => {
    const t = setup();
    const asked: boolean[] = [];
    t.host.setFlight!({ picture: (leaving) => (asked.push(leaving), picture), place: () => rect });
    expect(t.win.__livepadSeam!.picture(true)).toEqual(picture);
    expect(t.win.__livepadSeam!.place()).toEqual(rect);
    expect(asked).toEqual([true]);
  });
  it("a page with no part in it, or with a fault, answers null", () => {
    const t = setup();
    expect(t.win.__livepadSeam!.picture(false)).toBeNull();
    t.host.setFlight!({
      picture: () => {
        throw new Error("no canvas");
      },
      place: () => null,
    });
    expect(t.win.__livepadSeam!.picture(false)).toBeNull();
    expect(t.win.__livepadSeam!.place()).toBeNull();
  });
  it("settle says ready once, after two frames or, in a page that draws none, after a while", async () => {
    vi.useFakeTimers();
    const t = setup();
    const frames: (() => void)[] = [];
    (t.win as unknown as { requestAnimationFrame: (f: () => void) => void }).requestAnimationFrame = (f) => void frames.push(f);
    t.win.__livepadSeam!.settle();
    frames.shift()!();
    expect(t.sent("seam_ready")).toHaveLength(0);
    frames.shift()!();
    vi.advanceTimersByTime(1000);
    expect(t.sent("seam_ready")).toHaveLength(1);
    t.win.__livepadSeam!.settle();
    vi.advanceTimersByTime(1000);
    expect(t.sent("seam_ready")).toHaveLength(2);
    vi.useRealTimers();
  });
});
