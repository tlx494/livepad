import { describe, expect, it } from "vitest";
import { effectiveIgnore, OverlayController, type DisplayInfo, type OverlayDeps, type OverlayWin } from "../src/main/overlay.js";
import type { Rect } from "../src/main/geometry.js";
import type { SavedOverlay } from "../src/main/settings.js";

class FakeWin implements OverlayWin {
  ignore: { on: boolean; forward?: boolean }[] = [];
  opacity = 1;
  visible = false;
  destroyed = false;
  constructor(public bounds: Rect, public url: string) {}
  setIgnoreMouseEvents(on: boolean, opts?: { forward: boolean }) {
    this.ignore.push({ on, ...(opts ? { forward: opts.forward } : {}) });
  }
  get ignoring() {
    return this.ignore.at(-1)?.on ?? false;
  }
  setOpacity(v: number) {
    this.opacity = v;
  }
  getBounds() {
    return { ...this.bounds };
  }
  setBounds(b: Rect) {
    this.bounds = { ...b };
  }
  showInactive() {
    this.visible = true;
  }
  hide() {
    this.visible = false;
  }
  isVisible() {
    return this.visible;
  }
  close() {
    this.destroyed = true;
  }
  isDestroyed() {
    return this.destroyed;
  }
}

const display: DisplayInfo = { id: "1", workArea: { x: 0, y: 25, width: 1440, height: 875 }, bounds: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 2 };

function setup(o: Partial<OverlayDeps> = {}) {
  const wins: FakeWin[] = [];
  const saved = new Map<string, SavedOverlay>();
  let poppedIn = 0;
  const deps: OverlayDeps = {
    create: ({ bounds, url }) => {
      const w = new FakeWin(bounds, url);
      wins.push(w);
      return w;
    },
    overlayUrl: (p) => `http://127.0.0.1:7793/?view=overlay&session=${p.sessionId}`,
    displayFor: () => display,
    anchorDisplay: () => display,
    primaryDisplay: () => display,
    saved: (id) => saved.get(id),
    save: (id, v) => void saved.set(id, v),
    testMode: false,
    onPopIn: () => void poppedIn++,
    ...o,
  };
  const c = new OverlayController(deps);
  const states: unknown[] = [];
  c.onState((s) => states.push(s));
  return { c, wins, saved, states, poppedIn: () => poppedIn };
}

const pop = { sessionId: "s_1", pageId: "p_1", aspect: 4 / 3 };

describe("pop out and pop in", () => {
  it("opens one overlay at the page's shape, shown without focus", () => {
    const { c, wins, states } = setup();
    expect(c.popOut(pop)).toBe(true);
    expect(wins).toHaveLength(1);
    const w = wins[0]!;
    expect(w.url).toBe("http://127.0.0.1:7793/?view=overlay&session=s_1");
    expect(w.visible).toBe(true);
    expect(Math.abs(w.bounds.width / w.bounds.height - 4 / 3)).toBeLessThan(0.01);
    expect(c.state()).toEqual({ poppedOut: true, clickThrough: false, windowOpacity: 1 });
    expect(states.at(-1)).toEqual({ poppedOut: true, clickThrough: false, windowOpacity: 1 });
  });
  it("refuses a second pop-out while one is open", () => {
    const { c, wins } = setup();
    c.popOut(pop);
    expect(c.popOut(pop)).toBe(false);
    expect(wins).toHaveLength(1);
  });
  it("pop in closes the overlay and brings the main window forward", () => {
    const t = setup();
    t.c.popOut(pop);
    t.c.popIn();
    expect(t.wins[0]!.destroyed).toBe(true);
    expect(t.poppedIn()).toBe(1);
    expect(t.c.state().poppedOut).toBe(false);
    expect(t.c.popOut(pop)).toBe(true);
  });
  it("a window closed by the system resets the state", () => {
    const t = setup();
    t.c.popOut(pop);
    t.c.setClickThrough(true);
    t.wins[0]!.destroyed = true;
    t.c.closed();
    expect(t.c.state()).toEqual({ poppedOut: false, clickThrough: false, windowOpacity: 1 });
  });
  it("a test instance opens at most 480 by 360, bottom-right, and remembers nothing", () => {
    const t = setup({ testMode: true });
    t.c.popOut({ ...pop, aspect: 3 / 4 });
    const b = t.wins[0]!.bounds;
    expect(b.width).toBeLessThanOrEqual(480);
    expect(b.height).toBeLessThanOrEqual(360);
    expect(b.x + b.width).toBe(1440);
    expect(b.y + b.height).toBe(900);
    t.c.setOpacity(0.5);
    t.c.moved();
    expect(t.saved.size).toBe(0);
  });
});

describe("click-through and the ways back", () => {
  it("effectiveIgnore: on unless the pointer is over the handle", () => {
    expect(effectiveIgnore(false, false)).toBe(false);
    expect(effectiveIgnore(true, false)).toBe(true);
    expect(effectiveIgnore(true, true)).toBe(false);
    expect(effectiveIgnore(false, true)).toBe(false);
  });
  it("on forwards mouse moves so the page still sees the pointer", () => {
    const t = setup();
    t.c.popOut(pop);
    t.c.setClickThrough(true);
    expect(t.wins[0]!.ignore.at(-1)).toEqual({ on: true, forward: true });
    expect(t.c.state().clickThrough).toBe(true);
  });
  it("the handle: clicks come back while the pointer is over it, click-through stays on", () => {
    const t = setup();
    t.c.popOut(pop);
    t.c.setClickThrough(true);
    t.c.setHandleHover(true);
    expect(t.wins[0]!.ignoring).toBe(false);
    expect(t.c.state().clickThrough).toBe(true);
    t.c.setHandleHover(false);
    expect(t.wins[0]!.ignoring).toBe(true);
  });
  it("the handle clicked: click-through off", () => {
    const t = setup();
    t.c.popOut(pop);
    t.c.setClickThrough(true);
    t.c.setHandleHover(true);
    t.c.setClickThrough(false);
    t.c.setHandleHover(false);
    expect(t.wins[0]!.ignoring).toBe(false);
  });
  it("the shortcut and the tray toggle it without the overlay", () => {
    const t = setup();
    t.c.toggleClickThrough(); // nothing popped out: nothing happens
    expect(t.c.state().clickThrough).toBe(false);
    t.c.popOut(pop);
    t.c.toggleClickThrough();
    expect(t.wins[0]!.ignoring).toBe(true);
    t.c.toggleClickThrough();
    expect(t.wins[0]!.ignoring).toBe(false);
  });
  it("hide and show by the shortcut", () => {
    const t = setup();
    t.c.popOut(pop);
    t.c.toggleHidden();
    expect(t.c.hidden).toBe(true);
    t.c.toggleHidden();
    expect(t.c.hidden).toBe(false);
  });
});

describe("opacity, size, snap, memory per display", () => {
  it("opacity is 20 to 100 % and remembered for the display", () => {
    const t = setup();
    t.c.popOut(pop);
    t.c.setOpacity(0.05);
    expect(t.wins[0]!.opacity).toBe(0.2);
    t.c.setOpacity(0.6);
    expect(t.saved.get("1")!.opacity).toBe(0.6);
    t.c.popIn();
    t.c.popOut(pop);
    expect(t.wins[1]!.opacity).toBe(0.6);
  });
  it("setSize keeps the page's shape and a 240 px long side", () => {
    const t = setup();
    t.c.popOut(pop);
    const r = t.c.setSize({ width: 900, height: 200 })!;
    expect(Math.abs(r.width / r.height - 4 / 3)).toBeLessThan(0.01);
    const small = t.c.setSize({ width: 10, height: 10 })!;
    expect(small).toMatchObject({ width: 240, height: 180 });
  });
  it("snaps to an edge within 24 px at the end of a move and remembers it", () => {
    const t = setup();
    t.c.popOut(pop);
    t.wins[0]!.bounds = { x: 15, y: 40, width: 480, height: 360 };
    expect(t.c.moved()).toEqual({ x: 0, y: 25, width: 480, height: 360 });
    expect(t.wins[0]!.bounds).toEqual({ x: 0, y: 25, width: 480, height: 360 });
    expect(t.saved.get("1")).toMatchObject({ x: 0, y: 25 });
    t.c.popIn();
    t.c.popOut(pop);
    expect(t.wins[1]!.bounds).toMatchObject({ x: 0, y: 25, width: 480, height: 360 });
  });
});
