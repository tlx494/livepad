import { describe, expect, it } from "vitest";
import { PALM_MS, secondFingerPans, touchDown } from "../src/logic/touch.js";
import { strokeRuns } from "../src/logic/stroke.js";

// one finger or the pen draws, two fingers move and zoom (Android core/TouchRule.kt)
describe("touch rule", () => {
  it("one finger uses the tool", () => {
    expect(touchDown({ fingers: 1, penDown: false, sincePenMs: Infinity })).toBe("tool");
  });
  it("a palm beside or right after the pen does nothing", () => {
    expect(touchDown({ fingers: 1, penDown: true, sincePenMs: 0 })).toBe("ignore");
    expect(touchDown({ fingers: 1, penDown: false, sincePenMs: PALM_MS - 1 })).toBe("ignore");
    expect(touchDown({ fingers: 1, penDown: false, sincePenMs: PALM_MS })).toBe("tool");
  });
  it("two fingers move the page, also when the first was taken for a palm, never while the pen draws", () => {
    expect(touchDown({ fingers: 2, penDown: false, sincePenMs: 10 })).toBe("pan");
    expect(touchDown({ fingers: 2, penDown: true, sincePenMs: 0 })).toBe("ignore");
  });
  it("a second finger late in a line leaves the line alone", () => {
    expect(secondFingerPans(4)).toBe(true);
    expect(secondFingerPans(40)).toBe(false);
  });
});

describe("strokeRuns", () => {
  const p = (x: number, pr: number) => ({ x, y: 0, p: pr, t: x });
  it("a mouse line is one run, so its joints are not painted twice", () => {
    expect(strokeRuns([p(0, 0.5), p(1, 0.5), p(2, 0.5)], 4, 0.35)).toEqual([{ width: expect.any(Number), from: 0, to: 2 }]);
  });
  it("splits where the pressure changes the width by more than a step, and covers every point", () => {
    const pts = [p(0, 0.2), p(1, 0.2), p(2, 0.9), p(3, 0.9)];
    const runs = strokeRuns(pts, 9, 0.35);
    expect(runs.length).toBeGreaterThan(1);
    expect(runs[0]!.from).toBe(0);
    expect(runs.at(-1)!.to).toBe(3);
    for (let i = 1; i < runs.length; i++) expect(runs[i]!.from).toBe(runs[i - 1]!.to);
  });
});
