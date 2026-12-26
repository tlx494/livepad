import { describe, expect, it } from "vitest";
import { Pace } from "../src/logic/pace.js";

describe("how long a picture takes", () => {
  it("expects 8 s until it has seen some", () => expect(new Pace().expectedMs).toBe(8000));
  it("goes by the last few it saw, within reason", () => {
    const p = new Pace();
    for (const [i, ms] of [5000, 5500, 6000].entries()) {
      p.see(`o${i}`, true, 0);
      p.see(`o${i}`, false, ms);
    }
    expect(p.expectedMs).toBe(5500);
    p.see("quick", true, 0);
    p.see("quick", false, 40);
    expect(p.expectedMs).toBeGreaterThanOrEqual(3000);
  });
  it("counts from when the picture was first asked for, however often it is drawn", () => {
    const p = new Pace();
    p.see("a", true, 1000);
    p.see("a", true, 4000);
    expect(p.waited("a", 4000)).toBe(3000);
    expect(p.waited("b", 4000)).toBe(0);
  });
  it("one that was given up or failed teaches nothing", () => {
    const p = new Pace();
    p.see("a", true, 0);
    p.drop("a");
    p.see("a", false, 30_000);
    expect(p.expectedMs).toBe(8000);
  });
});
