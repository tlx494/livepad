import { createCanvas, loadImage } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import type { SessionState } from "../../../shared/src/protocol.js";
import { cropFor, pickTime, pixelScale, renderRegion, strokesSincePick, subjectBox } from "../../src/mcp/markup.js";
import { line } from "../helpers.js";

function state(over: Partial<SessionState> = {}): SessionState {
  return {
    id: "ses_1",
    title: "t",
    rev: 0,
    pages: [{ id: "pg_1", aspect: 0.75 }],
    currentPageId: "pg_1",
    strokes: [],
    selections: [],
    segments: [],
    rounds: [],
    intents: [],
    live: true,
    budget: { sessionAud: 0, capSessionAud: 3, dayAud: 0, capDayAud: 8, paused: false },
    gpu: "cold",
    ...over,
  };
}

describe("strokes since the last pick", () => {
  it("is every stroke of the page when nothing is picked", () => {
    const st = state({ strokes: [line(0, 0, 10, 10, 100, 200, { id: "a" }), line(0, 0, 10, 10, 300, 400, { id: "b", pageId: "pg_2" })] });
    expect(strokesSincePick(st, "pg_1").map((s) => s.id)).toEqual(["a"]);
    expect(pickTime(st, "pg_1")).toBeUndefined();
  });

  it("is the strokes that end after the picked option's round started", () => {
    const st = state({
      pages: [{ id: "pg_1", aspect: 0.75, underlay: { optionId: "op_1", opacity: 0.5 } }],
      rounds: [{ id: "rd_1", pageId: "pg_1", mode: "live", t: 1000, options: [{ id: "op_1", roundId: "rd_1", slot: 0, status: "ready", image: "gens/rd_1/op_1.png", source: "gen" }] }],
      strokes: [line(0, 0, 10, 10, 100, 1000, { id: "old" }), line(0, 0, 10, 10, 900, 1100, { id: "spans" }), line(0, 0, 10, 10, 1200, 1300, { id: "new" })],
      layers: [{ id: "ly_1_1", pageId: "pg_1", n: 1, t0: 0, t1: 1000 }, { id: "ly_1_2", pageId: "pg_1", n: 2, t0: 1000, roundId: "rd_1" }],
    });
    expect(pickTime(st, "pg_1")).toBe(1000);
    expect(strokesSincePick(st, "pg_1").map((s) => s.id)).toEqual(["spans", "new"]);
  });
});

describe("crop", () => {
  it("crops small marks to their box plus 15 % margin", () => {
    // page 1000 x 1333; marks 100 x 200 near the middle = 1.5 % of the page
    const r = cropFor([450, 500, 550, 700], 1333)!;
    // margin = 15 % of the longer side (30) on every side; width 160 grows to the 200 minimum, centred
    expect(r.x).toBeCloseTo(400, 5);
    expect(r.w).toBeCloseTo(200, 5);
    expect(r.y).toBeCloseTo(500 - 30, 5);
    expect(r.h).toBeCloseTo(260, 5);
  });

  it("keeps a minimum size around a dot and stays on the page", () => {
    const r = cropFor([2, 2, 6, 6], 1333)!;
    expect(r.x).toBe(0);
    expect(r.y).toBe(0);
    expect(r.w).toBeGreaterThanOrEqual(200);
    expect(r.h).toBeGreaterThanOrEqual(200);
  });

  it("does not crop when the marks cover 40 % of the page or more", () => {
    expect(cropFor([0, 0, 800, 800], 1333)).toBeNull();
    expect(cropFor(undefined, 1333)).toBeNull();
  });

  it("scales a crop to at most 1568 px on the long side and about 1.15 MP", () => {
    const k = pixelScale({ x: 0, y: 0, w: 300, h: 300 });
    expect(300 * k).toBeLessThanOrEqual(1568);
    expect(300 * k * 300 * k).toBeLessThanOrEqual(1_150_000);
    expect(300 * k * 300 * k).toBeGreaterThan(1_100_000);
    const wide = pixelScale({ x: 0, y: 0, w: 900, h: 150 });
    expect(Math.round(900 * wide)).toBe(1568);
  });
});

describe("renderRegion", () => {
  it("renders the crop at the given scale with strokes and boxes", async () => {
    const png = await renderRegion({
      page: { id: "pg_1", aspect: 0.75 },
      strokes: [line(450, 500, 550, 700, 0, 100)],
      rect: { x: 400, y: 450, w: 200, h: 300 },
      scale: 4,
      boxes: [{ n: 1, bbox: [450, 500, 550, 700] }],
    });
    const img = await loadImage(png);
    expect([img.width, img.height]).toEqual([800, 1200]);
  });
});

/** A figure view like Market Day's: mid-grey ground, a dark figure in the middle, a 1 px floor line across. */
async function figurePng(): Promise<Buffer> {
  const c = createCanvas(900, 1300);
  const g = c.getContext("2d");
  g.fillStyle = "#808080";
  g.fillRect(0, 0, 900, 1300);
  g.fillStyle = "#3a3030";
  g.fillRect(380, 150, 140, 1000); // body
  g.fillRect(300, 450, 80, 12); // an arm out to the left, hand at x 300
  g.fillStyle = "#6a6a6a";
  g.fillRect(0, 1150, 900, 1);
  return c.encode("png");
}

describe("crop context on a reference page", () => {
  it("finds the subject's box in page units, ignoring a thin floor line", async () => {
    // page 1000 x 1444 (aspect 900/1300); the image fills it at 1000/900 units per pixel
    const b = (await subjectBox(await figurePng(), 900 / 1300))!;
    const k = 1000 / 900;
    expect(b[0]).toBeGreaterThan(290 * k);
    expect(b[0]).toBeLessThan(310 * k);
    expect(b[2]).toBeGreaterThan(510 * k);
    expect(b[2]).toBeLessThan(535 * k);
    expect(b[1]).toBeGreaterThan(140 * k);
    expect(b[3]).toBeLessThan(1160 * k);
  });

  it("has no subject on a plain page", async () => {
    const c = createCanvas(400, 300);
    const g = c.getContext("2d");
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, 400, 300);
    expect(await subjectBox(await c.encode("png"), 4 / 3)).toBeUndefined();
  });

  it("a stroke drawn out past the figure gets a crop that shows the figure too", async () => {
    const pageH = 1000 / (900 / 1300);
    const subject = await subjectBox(await figurePng(), 900 / 1300);
    // a line from the hand out into empty ground, as in Builder G's dry run
    const marks: [number, number, number, number] = [160, 480, 333, 575];
    const tight = cropFor(marks, pageH)!;
    expect(tight.x + tight.w).toBeLessThan(380); // the old crop: hand only, no body
    const r = cropFor(marks, pageH, undefined, subject);
    // either a crop that holds the body, or the whole page
    if (r) {
      expect(r.x).toBeLessThanOrEqual(160);
      expect(r.x + r.w).toBeGreaterThanOrEqual(subject![2]);
      expect(r.y).toBeLessThanOrEqual(subject![1]);
    }
  });

  it("keeps the tight crop when the marks sit inside the subject (a circle on a busy screenshot)", () => {
    const subject: [number, number, number, number] = [0, 0, 1000, 2400];
    expect(cropFor([450, 500, 550, 600], 2463, undefined, subject)).toEqual(cropFor([450, 500, 550, 600], 2463));
  });
});
