import { describe, expect, it } from "vitest";
import type { Segment } from "../../../shared/src/protocol.js";
import { withoutHeard } from "../../src/session/overlap.js";

/** One word every 400 ms from t0, each 300 ms long. */
const line = (id: string, text: string, t0: number, timed = true): Segment => {
  const words = text.split(" ").map((w, i) => ({ w, t0: t0 + i * 400, t1: t0 + i * 400 + 300 }));
  return { id, text, words: timed ? words : [], final: true, src: "stt", t0, t1: words[words.length - 1]!.t1 };
};

describe("withoutHeard (round 4 U)", () => {
  it("leaves a line alone that nothing overlaps", () => {
    const seg = line("segp_1", "and a red door", 5000);
    expect(withoutHeard(seg, [line("a", "the roof is flat", 1000)])).toBe(seg);
  });

  it("the phone's line loses the words the computer had already finished", () => {
    // the computer got "the roof is" before the drop, the phone heard the phrase from its start
    const got = withoutHeard(line("segp_1", "the roof is flat with a chimney", 1000), [line("a", "the roof is", 1000)]);
    expect(got).toMatchObject({ text: "flat with a chimney", t0: 2200, id: "segp_1" });
    expect(got.words.map((w) => w.w)).toEqual(["flat", "with", "a", "chimney"]);
    expect(got.edited).toBeUndefined();
  });

  it("works the other way round, when the computer's line arrives second", () => {
    const got = withoutHeard(line("a", "the roof is flat", 1000), [line("segp_1", "is flat with a chimney", 1800)]);
    expect(got.text).toBe("the roof");
  });

  it("with no word times the cut meets the other line's last word", () => {
    const phone: Segment = { ...line("segp_1", "the extraordinarily tall roof is flat", 1000, false), t1: 4500 };
    const pc: Segment = { ...line("a", "the extraordinarily tall", 1000), t1: 3000 };
    const got = withoutHeard(phone, [pc]);
    expect(got.text).toBe("roof is flat");
    expect(got.words).toEqual([]);
  });

  it("a line heard whole by the other comes back emptied, so every client hides it", () => {
    expect(withoutHeard(line("segp_1", "is flat", 1800), [line("a", "the roof is flat", 1000)])).toMatchObject({ text: "", words: [], edited: true });
  });

  it("typed notes, unfinished lines and lines of the same maker cut nothing", () => {
    const seg = line("segp_1", "the roof", 1000);
    const same = line("x", "the roof", 1000);
    expect(withoutHeard(seg, [{ ...same, src: "typed" }, { ...same, final: false }, { ...same, id: "segp_2" }])).toBe(seg);
    const note: Segment = { ...seg, src: "typed" };
    expect(withoutHeard(note, [same])).toBe(note);
  });
});
