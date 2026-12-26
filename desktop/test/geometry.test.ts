import { describe, expect, it } from "vitest";
import { clampInto, cropRect, defaultOverlayBounds, fitAspect, restoreBounds, snapToEdges, testBounds } from "../src/main/geometry.js";

const work = { x: 0, y: 25, width: 1440, height: 875 };

describe("snapToEdges", () => {
  it("moves to the left and top edges within 24 px", () => {
    expect(snapToEdges({ x: 20, y: 40, width: 300, height: 200 }, work)).toEqual({ x: 0, y: 25, width: 300, height: 200 });
  });
  it("moves to the right and bottom edges within 24 px", () => {
    expect(snapToEdges({ x: 1440 - 300 - 24, y: 900 - 200 - 10, width: 300, height: 200 }, work)).toEqual({ x: 1140, y: 700, width: 300, height: 200 });
  });
  it("leaves a window further than 24 px alone", () => {
    const b = { x: 25, y: 50, width: 300, height: 200 };
    expect(snapToEdges(b, work)).toEqual(b);
  });
  it("snaps from outside the work area too", () => {
    expect(snapToEdges({ x: -10, y: 30, width: 300, height: 200 }, work).x).toBe(0);
  });
  it("works on a second display with an offset", () => {
    const w2 = { x: 1440, y: -200, width: 1920, height: 1080 };
    expect(snapToEdges({ x: 1450, y: -190, width: 400, height: 300 }, w2)).toEqual({ x: 1440, y: -200, width: 400, height: 300 });
  });
});

describe("fitAspect", () => {
  const max = { width: 1440, height: 875 };
  it("keeps the aspect for any request", () => {
    for (const req of [{ width: 600, height: 300 }, { width: 300, height: 600 }, { width: 500, height: 500 }]) {
      const r = fitAspect(req, 4 / 3, max);
      expect(Math.abs(r.width / r.height - 4 / 3)).toBeLessThan(0.01);
    }
  });
  it("gives the request back when it already has the aspect", () => {
    expect(fitAspect({ width: 800, height: 600 }, 4 / 3, max)).toEqual({ width: 800, height: 600 });
  });
  it("holds a long side of at least 240 px", () => {
    expect(fitAspect({ width: 10, height: 10 }, 4 / 3, max)).toEqual({ width: 240, height: 180 });
    expect(fitAspect({ width: 10, height: 10 }, 3 / 4, max)).toEqual({ width: 180, height: 240 });
  });
  it("fits inside the work area", () => {
    const r = fitAspect({ width: 5000, height: 5000 }, 4 / 3, max);
    expect(r.width).toBeLessThanOrEqual(1440);
    expect(r.height).toBeLessThanOrEqual(875);
    expect(r.height).toBe(875);
  });
  it("treats a bad aspect as square", () => {
    expect(fitAspect({ width: 400, height: 400 }, 0, max)).toEqual({ width: 400, height: 400 });
    expect(fitAspect({ width: 400, height: 400 }, NaN, max)).toEqual({ width: 400, height: 400 });
  });
});

describe("placement", () => {
  it("puts a new overlay bottom-right with a margin, long side 480", () => {
    const b = defaultOverlayBounds(4 / 3, work);
    expect(b).toEqual({ x: 1440 - 480 - 24, y: 900 - 360 - 24, width: 480, height: 360 });
  });
  it("re-fits saved bounds to the page's aspect and keeps them on screen", () => {
    const b = restoreBounds({ x: 1300, y: 800, width: 400, height: 300 }, 1, work);
    expect(b.width).toBe(b.height);
    expect(b.x + b.width).toBeLessThanOrEqual(1440);
    expect(b.y + b.height).toBeLessThanOrEqual(900);
  });
  it("clampInto moves a window back inside", () => {
    expect(clampInto({ x: -50, y: 2000, width: 100, height: 100 }, work)).toEqual({ x: 0, y: 800, width: 100, height: 100 });
  });
  it("a test window is at most 480 by 360 in the bottom-right corner", () => {
    expect(testBounds({ width: 1200, height: 820 }, work)).toEqual({ x: 960, y: 540, width: 480, height: 360 });
    const portrait = testBounds({ width: 480, height: 360 }, work, 3 / 4);
    expect(portrait.width).toBeLessThanOrEqual(480);
    expect(portrait.height).toBeLessThanOrEqual(360);
    expect(portrait.x + portrait.width).toBe(1440);
    expect(portrait.y + portrait.height).toBe(900);
  });
});

describe("cropRect", () => {
  it("maps a rect in the overlay to physical pixels of the display frame", () => {
    const r = cropRect({ x: 10, y: 20, width: 100, height: 50 }, { x: 200, y: 100, width: 480, height: 360 }, { x: 0, y: 0, width: 1440, height: 900 }, 2, { width: 2880, height: 1800 });
    expect(r).toEqual({ x: 420, y: 240, width: 200, height: 100 });
  });
  it("uses display-relative coordinates on a second display", () => {
    const r = cropRect({ x: 0, y: 0, width: 100, height: 100 }, { x: 1540, y: 100, width: 480, height: 360 }, { x: 1440, y: 0, width: 1920, height: 1080 }, 1.5, { width: 2880, height: 1620 });
    expect(r).toEqual({ x: 150, y: 150, width: 150, height: 150 });
  });
  it("clips to the frame", () => {
    const r = cropRect({ x: 0, y: 0, width: 400, height: 400 }, { x: 1300, y: 800, width: 480, height: 360 }, { x: 0, y: 0, width: 1440, height: 900 }, 1, { width: 1440, height: 900 });
    expect(r).toEqual({ x: 1300, y: 800, width: 140, height: 100 });
  });
});
