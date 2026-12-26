import { describe, expect, it } from "vitest";
import { alignEdit } from "../../src/fusion/align.js";
import type { Word } from "../../../shared/src/protocol.js";

const words = (s: string, t0 = 1000, step = 300): Word[] =>
  s.split(" ").map((w, i) => ({ w, t0: t0 + i * step, t1: t0 + i * step + 250 }));

describe("alignEdit", () => {
  it("keeps times for unchanged words and gives a replacement the span it replaced", () => {
    const old = words("a big toothy grim"); // grim 1900-2150
    const out = alignEdit(old, "a big toothy grin");
    expect(out.map((w) => w.w)).toEqual(["a", "big", "toothy", "grin"]);
    expect(out.slice(0, 3)).toEqual(old.slice(0, 3));
    expect(out[3]).toMatchObject({ t0: 1900, t1: 2150 });
  });

  it("splits a replaced span evenly among more words", () => {
    const old = words("tree teeth"); // tree 1000-1250
    const out = alignEdit(old, "three small teeth");
    expect(out.map((w) => [w.w, w.t0, w.t1])).toEqual([
      ["three", 1000, 1125],
      ["small", 1125, 1250],
      ["teeth", 1300, 1550],
    ]);
  });

  it("inserted words get zero length at the boundary", () => {
    const old = words("make it red");
    const out = alignEdit(old, "make it bright red");
    expect(out[2]).toMatchObject({ w: "bright", t0: 1550, t1: 1550 });
    expect(out[3]).toEqual({ ...old[2], w: "red" });
    const front = alignEdit(old, "please make it red");
    expect(front[0]).toMatchObject({ w: "please", t0: 1000, t1: 1000 });
  });

  it("deleted words drop out, others keep their times", () => {
    const old = words("make it um red");
    const out = alignEdit(old, "make it red");
    expect(out.map((w) => w.t0)).toEqual([1000, 1300, 1900]);
  });

  it("matches case-insensitively and ignores punctuation for anchoring, but keeps the new spelling", () => {
    const old = words("meg berry apron");
    const out = alignEdit(old, "Meg Berry's apron,");
    expect(out.map((w) => w.w)).toEqual(["Meg", "Berry's", "apron,"]);
    expect(out[0]!.t0).toBe(1000);
    expect(out[2]!.t0).toBe(1600);
  });

  it("an empty old word list spreads nothing (all zero-length at 0)", () => {
    expect(alignEdit([], "hello there", 500)).toEqual([
      { w: "hello", t0: 500, t1: 500 },
      { w: "there", t0: 500, t1: 500 },
    ]);
  });
});
