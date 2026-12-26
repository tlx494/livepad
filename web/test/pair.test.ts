import { describe, expect, it } from "vitest";
import { PairWatch, spaced } from "../src/logic/pair.js";

describe("the pairing panel", () => {
  it("closes when a phone joins, not for one that was already there", () => {
    const w = new PairWatch();
    expect([1, 1, 2].map((n) => w.joined(n))).toEqual([false, false, true]);
  });
  it("a phone that leaves and one that comes back", () => {
    const w = new PairWatch();
    expect([1, 0, 0, 1].map((n) => w.joined(n))).toEqual([false, false, false, true]);
  });
  it("shows the digits in two groups", () => expect(spaced("048213")).toEqual(["048", "213"]));
});
