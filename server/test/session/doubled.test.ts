import { describe, expect, it } from "vitest";
import type { Segment } from "../../../shared/src/protocol.js";
import { withoutDoubled } from "../../src/session/doubled.js";

const line = (id: string, t0: number, text: string): Segment => {
  const words = text.split(" ").map((w, i) => ({ w, t0: t0 + i * 300, t1: t0 + i * 300 + 250 }));
  return { id, text, words, final: true, t0, t1: words[words.length - 1]!.t1 };
};

describe("one voice in two mics (round 6)", () => {
  it("the same line, heard a little differently and later, is kept once", () => {
    const r = withoutDoubled(line("p", 1400, "Okay, I want the wolf to have one of these."), [line("w", 1000, "I want the wolf to have one of those")]);
    expect(r.segment.text).toBe("");
    expect(r.sure).toBe(true);
  });

  it("two people saying different things at once both stay", () => {
    const seg = line("p", 1000, "make the sky darker and the moon bigger");
    const r = withoutDoubled(seg, [line("w", 1000, "can you put the kettle on please")]);
    expect(r).toEqual({ segment: seg, sure: false });
  });

  it("the same words said again later stay", () => {
    const seg = line("p", 20000, "make the wolf do a backflip");
    expect(withoutDoubled(seg, [line("w", 1000, "make the wolf do a backflip")]).segment).toBe(seg);
  });

  it("a longer line keeps what only its own mic heard", () => {
    const r = withoutDoubled(line("p", 1000, "I want a red hat on him and then a long blue scarf"), [line("w", 1000, "I want a red hat on him")]);
    expect(r.segment.text).toBe("and then a long blue scarf");
    expect(r.sure).toBe(true);
  });

  it("one short word in common turns no mic off", () => {
    const r = withoutDoubled(line("p", 1000, "Yes"), [line("w", 1100, "yes")]);
    expect(r.segment.text).toBe("");
    expect(r.sure).toBe(false);
  });
});
