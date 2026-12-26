import { describe, expect, it } from "vitest";
import { band, body, close, closing, refPlan } from "../../src/live/amount.js";

describe("how much to change", () => {
  it("keeps the layout low down and lets go of it higher up", () => {
    expect([10, 35, 65, 95].map(band)).toEqual(["same", "finish", "free", "new"]);
    const sizes = [10, 35, 65, 95].map((a) => refPlan(a, 1).page);
    expect(sizes).toEqual([512, 512, 160, 0]);
    expect(refPlan(95, 0).page).toBe(128);
    expect(closing(10)).toMatch(/Keep the sketch's layout/);
    expect(closing(95)).not.toMatch(/keep/i);
  });

  it("sends a picked picture along on its own only when it is to stay the same", () => {
    expect(refPlan(20, 0, true)).toEqual({ page: 512, picture: true });
    expect(refPlan(70, 0, true).picture).toBe(false);
    expect(refPlan(95, 2, true).page).toBe(128);
  });

  it("replaces the closing sentence instead of adding a second", () => {
    const p = close("A moon over a bay", 10);
    expect(close(p, 95)).toBe(`A moon over a bay. ${closing(95)}`);
    expect(body(close(p, 20, true))).toBe("A moon over a bay.");
    expect(body("no closing here")).toBe("no closing here");
  });
});
