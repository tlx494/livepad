import { describe, expect, it } from "vitest";
import { PenPressure, type Sample } from "../src/logic/pen.js";
import { StrokeBuilder } from "../src/logic/stroke.js";

const pen = (x: number, pressure: number): Sample => ({ x, y: 0, pressure, t: x, pointerType: "pen" });

describe("PenPressure", () => {
  it("holds a zero first sample and gives it the first real pressure", () => {
    const pp = new PenPressure();
    expect(pp.push(pen(0, 0))).toEqual([]);
    expect(pp.holding).toBe(1);
    expect(pp.push(pen(1, 0.2)).map((s) => s.pressure)).toEqual([0.2, 0.2]);
    expect(pp.push(pen(2, 0.6)).map((s) => s.pressure)).toEqual([0.6]);
  });
  it("a zero mid-stroke takes the last real pressure", () => {
    const pp = new PenPressure();
    pp.push(pen(0, 0.4));
    expect(pp.push(pen(1, 0)).map((s) => s.pressure)).toEqual([0.4]);
  });
  it("a contact that never reports pressure ends as a 0.5 dot", () => {
    const pp = new PenPressure();
    pp.push(pen(0, 0));
    expect(pp.end().map((s) => s.pressure)).toEqual([0.5]);
    expect(pp.push(pen(5, 0))).toEqual([]);
  });
  it("mouse and touch pass straight through", () => {
    const pp = new PenPressure();
    const m = { x: 0, y: 0, pressure: 0, t: 0, pointerType: "mouse" };
    expect(pp.push(m)).toEqual([m]);
  });
  it("with the builder, the stored stroke starts at the pen's pressure, not 0.5", () => {
    const pp = new PenPressure();
    const b = new StrokeBuilder("p", "pen", "#000", 4);
    for (const s of [pen(0, 0), pen(10, 0.2), pen(20, 0.5), pen(30, 0.9)]) for (const r of pp.push(s)) b.add(r, r.pressure, r.t, r.pointerType);
    expect(b.current.map((p) => p.p)).toEqual([0.2, 0.2, 0.5, 0.9]);
  });
});
