import { describe, expect, it } from "vitest";
import { Scribble } from "../src/logic/scribble.js";

const run = (s: Scribble, level: number, seconds: number, on = true) => {
  for (let t = 0; t < seconds; t += 1 / 60) s.step(1 / 60, level, on);
};
/** how far the line moves up and down */
const swing = (s: Scribble) => Math.max(...s.points().map((p) => p.y)) - Math.min(...s.points().map((p) => p.y));

describe("Scribble beside the mic", () => {
  it("has nothing to draw before the mic is on", () => {
    expect(new Scribble().points()).toEqual([]);
  });
  it("louder is a bigger loop, silence is nearly flat but alive", () => {
    const quiet = new Scribble();
    const loud = new Scribble();
    run(quiet, 0, 2);
    run(loud, 0.8, 2);
    expect(swing(quiet)).toBeGreaterThan(0);
    expect(swing(quiet)).toBeLessThan(2);
    expect(swing(loud)).toBeGreaterThan(20);
    expect(swing(loud)).toBeLessThan(48);
  });
  it("runs away to the left and never leaves the strip on the right", () => {
    const s = new Scribble();
    run(s, 1, 6);
    const xs = s.points().map((p) => p.x);
    expect(Math.max(...xs)).toBeLessThan(104);
    expect(xs[0]).toBeLessThan(5);
    expect(s.points().length).toBeLessThan(260);
  });
  it("with the mic off the line runs out, and then it is done", () => {
    const s = new Scribble();
    run(s, 0.6, 2);
    expect(s.done).toBe(false);
    run(s, 0.6, 5, false);
    expect(s.done).toBe(true);
  });
  it("a late frame does not tear the loop", () => {
    const s = new Scribble();
    s.step(0.2, 0.5, true);
    expect(s.points().length).toBeGreaterThan(8);
  });
  it("hears a quiet room as nothing, and talking as a lot", () => {
    expect(Scribble.heard(0.004)).toBe(0);
    expect(Scribble.heard(0.1)).toBeCloseTo(0.47, 1);
    expect(Scribble.heard(0.9)).toBe(1);
  });
  it("stands still as five dots when motion is off", () => {
    expect(Scribble.dots(0)).toBe(0);
    expect(Scribble.dots(0.36)).toBe(3);
    expect(Scribble.dots(1)).toBe(5);
  });
});
