import { describe, expect, it } from "vitest";
import type { Round, SessionState, Stroke } from "../../shared/src/protocol.js";
import { newSessionState } from "../../shared/src/protocol.js";
import { ClockSync } from "../src/logic/clock.js";
import { Viewport } from "../src/logic/viewport.js";
import { stripSide, SlotMemory } from "../src/logic/strip.js";
import { hitStrokes, pointInPolygon } from "../src/logic/geometry.js";
import { readToken } from "../src/logic/token.js";
import { oldInkSwitch } from "../src/logic/layers.js";
import { claudeLine, shouldSwitchPage, INITIAL_POINTER_AT } from "../src/logic/status.js";
import { Resampler, Framer } from "../src/logic/audio.js";
import { decodeAudioFrame } from "../../shared/src/audio.js";
import { StrokeBuilder } from "../src/logic/stroke.js";
import { HIGHLIGHTER_ALPHA } from "../../shared/src/look.js";
import { theme } from "../src/theme.js";

const stroke = (id: string, pts: [number, number, number][], pageId = "pg_1"): Stroke => ({
  id,
  pageId,
  tool: "pen",
  color: "#000000",
  width: 4,
  points: pts.map(([x, y, t]) => ({ x, y, p: 0.5, t })),
});

describe("ClockSync", () => {
  it("keeps the offset from the lowest round-trip sample", () => {
    const c = new ClockSync();
    c.sample(1000, 1100, 50_000); // rtt 100 -> offset 50000 - 1050
    c.sample(2000, 2020, 51_000); // rtt 20 -> offset 51000 - 2010 = 48990
    c.sample(3000, 3300, 99_999); // rtt 300, ignored
    expect(c.offset).toBe(48990);
    expect(c.toSession(5000)).toBe(53990);
    expect(c.rtt).toBe(20);
  });
});

describe("Viewport", () => {
  it("fits the page and round-trips screen <-> page", () => {
    const v = new Viewport();
    v.fit(800, 600, 0.75); // page 1000 x 1333 into 800x600 -> scale 600/1333
    const p = v.toPage(400, 300);
    expect(p.x).toBeCloseTo(500, 0);
    expect(p.y).toBeCloseTo(666.7, 0);
    const s = v.toScreen(p.x, p.y);
    expect(s.x).toBeCloseTo(400);
    v.zoomAt(400, 300, 2);
    const p2 = v.toPage(400, 300);
    expect(p2.x).toBeCloseTo(p.x);
    expect(p2.y).toBeCloseTo(p.y);
    v.pan(100, 0);
    expect(v.toPage(500, 300).x).toBeCloseTo(p.x);
  });

  it("never fits to a zero or negative scale when the view is narrower than its margins", () => {
    // round3-d: a 480 px main window left a 48 px stage; margin 24 made the scale 0 and
    // every point Infinity, which JSON sends as null and the server drops.
    for (const [w, h] of [[48, 300], [30, 20], [0, 0], [1, 500]] as const) {
      const v = new Viewport();
      v.fit(w, h, 0.75, 24);
      expect(v.scale).toBeGreaterThan(0);
      const p = v.toPage(w / 2, h / 2);
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
  });

  it("knows when the user has moved it off the fitted view, until the next fit", () => {
    const v = new Viewport();
    v.fit(800, 600, 0.75);
    expect(v.moved).toBe(false);
    v.zoomAt(400, 300, 1.5);
    expect(v.moved).toBe(true);
    v.fit(800, 600, 0.75);
    expect(v.moved).toBe(false);
    v.pan(10, 0);
    expect(v.moved).toBe(true);
    v.fit(800, 600, 0.75);
    v.pan(0, 0);
    expect(v.moved).toBe(false);
  });

  it("keeps the margin when there is room for it", () => {
    const v = new Viewport();
    v.fit(1048, 2000, 1, 24);
    expect(v.scale).toBeCloseTo(1, 5);
    expect(v.ox).toBeCloseTo(24, 5);
  });
});

describe("ink look", () => {
  it("the canvas draws the highlighter at the shared opacity (the same as server frames)", () => {
    expect(theme.highlighterAlpha).toBe(HIGHLIGHTER_ALPHA);
  });
});

describe("StrokeBuilder guards", () => {
  it("drops points that are not finite numbers", () => {
    const b = new StrokeBuilder("pg_1", "pen", "#000000", 4);
    b.add({ x: Infinity, y: 10 }, 0.5, 1, "pen");
    b.add({ x: NaN, y: 10 }, 0.5, 2, "pen");
    b.add({ x: 10, y: 10 }, 0.5, 3, "pen");
    expect(b.current).toHaveLength(1);
    expect(JSON.stringify(b.finish("st_1"))).not.toContain("null");
  });
});

describe("strip", () => {
  it("goes below the canvas when the stage is tall, right when wide", () => {
    expect(stripSide(400, 900)).toBe("bottom");
    expect(stripSide(1400, 800)).toBe("right");
  });

  it("keeps a slot's old image until the new option for it is ready", () => {
    const mem = new SlotMemory();
    const r1: Round = { id: "r1", pageId: "p", mode: "live", t: 1, options: [
      { id: "a", roundId: "r1", slot: 0, status: "ready", image: "gens/r1/a.png", source: "gen" },
      { id: "b", roundId: "r1", slot: 1, status: "ready", image: "gens/r1/b.png", source: "gen" },
    ] };
    expect(mem.view("p", [r1]).map((s) => s.image)).toEqual(["gens/r1/a.png", "gens/r1/b.png"]);
    const r2: Round = { id: "r2", pageId: "p", mode: "live", t: 2, options: [
      { id: "c", roundId: "r2", slot: 0, status: "pending", source: "gen" },
      { id: "d", roundId: "r2", slot: 1, status: "ready", image: "gens/r2/d.png", source: "gen" },
      { id: "e", roundId: "r2", slot: 2, status: "pending", source: "gen" },
    ] };
    const v = mem.view("p", [r1, r2]);
    expect(v.map((s) => [s.slot, s.image, s.pending])).toEqual([
      [0, "gens/r1/a.png", true],
      [1, "gens/r2/d.png", false],
      [2, undefined, true],
    ]);
    expect(v[0]!.optionId).toBe("a"); // tapping the stale picture picks what it shows
  });

  const ready = (id: string, r: string, slot: number, prompt: string) => ({ id, roundId: r, slot, status: "ready" as const, image: `${id}.png`, source: "gen" as const, prompt });
  const three: Round = { id: "r1", pageId: "p", mode: "live", t: 1, options: [ready("a", "r1", 0, "A"), ready("b", "r1", 1, "B"), ready("c", "r1", 2, "C")] };

  it("a refine changes the option it was asked for and leaves the others", () => {
    const mem = new SlotMemory();
    mem.view("p", [three]);
    mem.refining("c");
    const pending: Round = { id: "r2", pageId: "p", mode: "refine", t: 2, options: [{ id: "x", roundId: "r2", slot: 0, status: "pending", source: "gen" }] };
    expect(mem.view("p", [three, pending]).map((v) => [v.slot, v.optionId, v.pending])).toEqual([[0, "a", false], [1, "b", false], [2, "c", true]]);
    const done: Round = { ...pending, options: [ready("x", "r2", 0, "C")] };
    expect(mem.view("p", [three, done]).map((v) => v.optionId)).toEqual(["a", "b", "x"]);
  });

  it("a refine asked for on another device finds its option by the prompt", () => {
    const done: Round = { id: "r2", pageId: "p", mode: "refine", t: 2, options: [ready("x", "r2", 0, "B")] };
    expect(new SlotMemory().view("p", [three, done]).map((v) => v.optionId)).toEqual(["a", "x", "c"]);
  });

  it("a live round after that lays out its own options again", () => {
    const two: Round = { id: "r3", pageId: "p", mode: "live", t: 3, options: [ready("m", "r3", 0, "M"), ready("n", "r3", 1, "N")] };
    expect(new SlotMemory().view("p", [three, two]).map((v) => v.optionId)).toEqual(["m", "n"]);
  });
});

describe("geometry", () => {
  it("point in polygon", () => {
    const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    expect(pointInPolygon({ x: 5, y: 5 }, sq)).toBe(true);
    expect(pointInPolygon({ x: 15, y: 5 }, sq)).toBe(false);
  });
  it("eraser hits strokes within radius of a segment, on the current page only", () => {
    const a = stroke("a", [[0, 0, 0], [100, 0, 1]]);
    const b = stroke("b", [[0, 50, 0], [100, 50, 1]]);
    const c = stroke("c", [[0, 0, 0], [100, 0, 1]], "other");
    expect(hitStrokes([a, b, c], "pg_1", { x: 50, y: 4 }, 6)).toEqual(["a"]);
    expect(hitStrokes([a, b, c], "pg_1", { x: 50, y: 25 }, 6)).toEqual([]);
  });
  it("Clear old ink hides the layers before the pick, and then offers to show them", () => {
    const s: SessionState = newSessionState("s", "t", { id: "pg_1", aspect: 1 });
    s.strokes = [stroke("old", [[0, 0, 100], [1, 1, 900]]), stroke("new", [[0, 0, 1500], [1, 1, 1600]]), stroke("p2", [[0, 0, 100], [1, 1, 200]], "pg_2")];
    s.rounds = [{ id: "r", pageId: "pg_1", mode: "live", t: 1000, options: [{ id: "o", roundId: "r", slot: 0, status: "ready", source: "gen" }] }];
    s.pages[0]!.underlay = { optionId: "o", opacity: 0.5 };
    expect(oldInkSwitch(s, "pg_1")).toBeNull(); // one layer: nothing is old
    s.layers = [{ id: "l1", pageId: "pg_1", n: 1, t0: 0 }, { id: "l2", pageId: "pg_1", n: 2, t0: 1000, roundId: "r" }];
    expect(oldInkSwitch(s, "pg_1")).toEqual({ ids: ["l1"], on: false });
    s.layers[0]!.hidden = true;
    expect(oldInkSwitch(s, "pg_1")).toEqual({ ids: ["l1"], on: true });
    // the way back stays when the pick is cleared; with nothing hidden, no ink is old then
    s.pages[0]!.underlay = undefined;
    expect(oldInkSwitch(s, "pg_1")).toEqual({ ids: ["l1"], on: true });
    s.layers[0]!.hidden = false;
    expect(oldInkSwitch(s, "pg_1")).toBeNull();
  });
});

describe("token", () => {
  it("reads #token= once, stores it, and strips the hash", () => {
    const store = new Map<string, string>();
    const ls = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    let replaced = "";
    expect(readToken("#token=abc123", ls, (h) => (replaced = h))).toBe("abc123");
    expect(replaced).toBe("");
    expect(readToken("", ls, () => {})).toBe("abc123");
  });
});

describe("status", () => {
  it("Claude line: sent, not listening after 20 s, received, done with text", () => {
    expect(claudeLine(undefined, 0)).toBeNull();
    expect(claudeLine({ state: "sent", t: 1000 }, 5000)).toEqual({ key: "sent" });
    expect(claudeLine({ state: "sent", t: 1000 }, 21_001)).toEqual({ key: "notListening" });
    expect(claudeLine({ state: "received", t: 1000 }, 60_000)).toEqual({ key: "received" });
    expect(claudeLine({ state: "received", text: "Looking at the arm", t: 1000 }, 60_000)).toEqual({ key: "received", text: "Looking at the arm" });
    expect(claudeLine({ state: "done", text: "pushed v2", t: 1000 }, 60_000)).toEqual({ key: "done", text: "pushed v2" });
  });
  it("switches to a pushed page only after 3 s of pointer idle", () => {
    expect(shouldSwitchPage({ lastPointerAt: 1000, pointerDown: false }, 4001)).toBe(true);
    expect(shouldSwitchPage({ lastPointerAt: 1000, pointerDown: false }, 3500)).toBe(false);
    expect(shouldSwitchPage({ lastPointerAt: 0, pointerDown: true }, 99999)).toBe(false);
  });
});

describe("browser mic framing", () => {
  it("resamples 48 kHz to 16 kHz and frames 100 ms LPA1 chunks stamped with session time", () => {
    const r = new Resampler(48000, 16000);
    const out = r.push(new Float32Array(4800).fill(0.5)); // 100 ms
    expect(out.length).toBe(1600);
    expect(out[10]).toBeCloseTo(0.5);
    const frames: Uint8Array[] = [];
    const f = new Framer(1600, (b) => frames.push(b));
    f.push(out.subarray(0, 1000), 10_000);
    expect(frames).toHaveLength(0);
    f.push(out.subarray(1000), 10_062.5);
    f.push(new Float32Array(1600).fill(-1), 10_100);
    expect(frames).toHaveLength(2);
    const d0 = decodeAudioFrame(frames[0]!)!;
    expect(d0.t).toBe(10_000);
    expect(d0.seq).toBe(0);
    expect(d0.pcm[0]).toBe(16384);
    const d1 = decodeAudioFrame(frames[1]!)!;
    expect(d1.seq).toBe(1);
    expect(d1.t).toBe(10_100);
    expect(d1.pcm[0]).toBe(-32768);
  });
});

describe("StrokeBuilder", () => {
  it("collects page points with pressure (mouse = 0.5) and session time, dropping near-duplicates", () => {
    const b = new StrokeBuilder("pg_1", "pen", "#112233", 4);
    b.add({ x: 10, y: 10 }, 0, 1000, "mouse");
    b.add({ x: 10.01, y: 10 }, 0, 1001, "mouse");
    b.add({ x: 20, y: 10 }, 0.8, 1010, "pen");
    const s = b.finish("st_1");
    expect(s.points).toEqual([
      { x: 10, y: 10, p: 0.5, t: 1000 },
      { x: 20, y: 10, p: 0.8, t: 1010 },
    ]);
  });
});

describe("page switch on load", () => {
  it("switches to a pushed page right after load when the pointer was never used", () => {
    expect(shouldSwitchPage({ lastPointerAt: INITIAL_POINTER_AT, pointerDown: false }, 500)).toBe(true);
  });
});
