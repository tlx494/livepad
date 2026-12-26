// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newSteer } from "../../shared/src/steer.js";
import type { SessionState, Slider, Stroke } from "../../shared/src/protocol.js";
import { layerRows, oldInkSwitch } from "../src/logic/layers.js";
import { makeRoom, towards } from "../src/logic/steer.js";
import { strings } from "../src/strings.js";
import { ebbMode } from "../src/ui/ebb.js";
import { MicLine } from "../src/ui/mic-line.js";
import { Sliders } from "../src/ui/sliders.js";

const sl = (id: string, low: string, high: string, o: Partial<Slider> = {}): Slider => ({ id, low, high, value: 50, read: 50, locked: false, touched: false, ...o }) as Slider;
const ink = (id: string, t: number, layer?: string): Stroke => ({ id, pageId: "pg_1", tool: "pen", color: "#000000", width: 4, points: [], t, ...(layer ? { layerId: layer } : {}) }) as unknown as Stroke;
const state = (o: Partial<SessionState> = {}): SessionState =>
  ({ id: "ses_1", title: "t", currentPageId: "pg_1", pages: [{ id: "pg_1", aspect: 1 }], strokes: [], rounds: [], segments: [], images: [], ...o }) as unknown as SessionState;

describe("old ink", () => {
  const at = { any: true, reduced: false, penDown: false, sincePenMs: 5000, front: true };
  it("breathes, holds while the pen is down and a second after, and stops when the app is not in front", () => {
    expect(ebbMode(at)).toBe("breathe");
    expect(ebbMode({ ...at, penDown: true })).toBe("hold");
    expect(ebbMode({ ...at, sincePenMs: 999 })).toBe("hold");
    expect(ebbMode({ ...at, sincePenMs: 1000 })).toBe("breathe");
    expect(ebbMode({ ...at, front: false })).toBe("hold");
  });
  it("is still with Reduce Motion, and nothing without old ink", () => {
    expect(ebbMode({ ...at, reduced: true })).toBe("dashed");
    expect(ebbMode({ ...at, any: false, reduced: true })).toBe("off");
  });
});

describe("layers", () => {
  it("a page with one layer has one row and nothing to clear", () => {
    const s = state({ strokes: [ink("a", 1)] });
    expect(layerRows(s, "pg_1").map((r) => r.kind)).toEqual(["ink"]);
    expect(oldInkSwitch(s, "pg_1")).toBeNull();
  });
});

describe("the mood row", () => {
  it("makes room by the last slider he has not touched, never a locked one", () => {
    const five = [sl("a", "a", "b"), sl("b", "a", "c"), sl("c", "a", "d", { touched: true }), sl("d", "a", "e", { locked: true }), sl("e", "a", "f", { touched: true })];
    expect(makeRoom(five.slice(0, 2))).toEqual({ full: false });
    expect(makeRoom(five)).toEqual({ full: true, replace: "b" });
    expect(makeRoom(five.map((x) => ({ ...x, locked: true })))).toEqual({ full: true });
  });
  it("says how far towards an end", () => {
    expect(towards("calm", "tense", 85)).toBe("70 % tense");
    expect(towards("calm", "tense", 10)).toBe("80 % calm");
    expect(towards("calm", "tense", 50)).toBe("calm / tense");
  });

  it("a swapped slider waits while he is on the panel, then comes in with the first still first", () => {
    const steer = (sliders: Slider[]) => state({ steers: [{ ...newSteer("pg_1"), sliders }] });
    let now = steer([sl("a", "calm", "tense"), sl("b", "day", "night")]);
    const panel = new Sliders({ conn: { send: vi.fn() } as never, state: () => now });
    document.body.append(panel.el);
    const lows = () => [...panel.el.querySelectorAll(".steer-mood .steer-low")].map((e) => e.textContent);
    panel.onState(now);
    expect(lows()).toEqual(["calm", "day"]);
    panel.el.querySelector<HTMLInputElement>(".steer-mood input")!.focus();
    now = steer([sl("a", "calm", "tense"), sl("c", "old", "new")]);
    panel.onState(now);
    expect(lows()).toEqual(["calm", "day"]);
    (document.activeElement as HTMLElement).blur();
    panel.el.dispatchEvent(new Event("pointerleave"));
    expect(lows()).toEqual(["calm", "old"]);
    panel.el.remove();
  });
});

describe("the line beside the mic", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  it("shows the words, says when it hears sound but no words, and goes when the mic is off", () => {
    const shown: boolean[] = [];
    const line = new MicLine(() => {}, (on) => shown.push(on));
    expect(line.el.hidden).toBe(true);
    line.on(true);
    expect(line.el.hidden).toBe(false);
    for (let i = 0; i < 70; i++) {
      line.level(0.2);
      vi.advanceTimersByTime(100);
    }
    expect(line.el.textContent).toBe(strings.hearing.noWords);
    line.say("a steeper roof");
    expect(line.el.textContent).toBe("a steeper roof");
    line.on(false);
    vi.advanceTimersByTime(5000);
    expect(line.el.hidden).toBe(true);
    expect(shown).toEqual([true, false]);
  });
  it("stays while a mic elsewhere is on, so the pop out does not jump between sentences", () => {
    const line = new MicLine(() => {});
    line.other(true);
    line.say("a door");
    vi.advanceTimersByTime(5000);
    expect(line.el.hidden).toBe(false);
    expect(line.el.textContent).toBe(strings.hearing.listening);
    line.other(false);
    vi.advanceTimersByTime(500);
    expect(line.el.hidden).toBe(true);
  });
});
