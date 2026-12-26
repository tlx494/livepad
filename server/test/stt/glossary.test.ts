import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { loadGlossary, parseGlossary } from "../../src/providers/stt-glossary.js";

const dir = mkdtempSync(join(tmpdir(), "livepad-g-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const repoGlossary = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "glossary");

describe("glossary", () => {
  it("keeps one term per line, drops comments, blanks and duplicates", () => {
    expect(parseGlossary("# c\nReedmen\n\n  Meg Berry  \nreedmen\nGardener\n")).toEqual(["Reedmen", "Meg Berry", "Gardener"]);
  });
  it("caps at 100 terms (Apple's contextual strings limit)", () => {
    const text = Array.from({ length: 150 }, (_, i) => `term${i}`).join("\n");
    expect(parseGlossary(text)).toHaveLength(100);
  });
  it("loads by project and returns nothing for an unknown or missing project", () => {
    writeFileSync(join(dir, "p.txt"), "A\nB\n");
    expect(loadGlossary(dir, "p")).toEqual(["A", "B"]);
    expect(loadGlossary(dir, "nope")).toEqual([]);
    expect(loadGlossary(dir, undefined)).toEqual([]);
    expect(loadGlossary(dir, "../p")).toEqual([]);
  });
  it("ships the Market Day names", () => {
    const g = loadGlossary(repoGlossary, "market-day");
    for (const n of ["Reedmen", "Meg Berry", "Juggling Woman", "Gardener"]) expect(g).toContain(n);
  });
});

import { correctText, correctWords } from "../../src/providers/stt-glossary.js";

describe("glossary correction", () => {
  const terms = ["Reedmen", "Juggling Woman", "flour barrow", "Meg Berry", "Gardener"];
  const w = (s: string) => s.split(" ").map((x, i) => ({ w: x, t0: i * 100, t1: i * 100 + 90 }));

  it("fixes near misses of multi-word terms and keeps the span", () => {
    const out = correctWords(w("give the jugling woman a long dress"), terms);
    expect(out.map((x) => x.w)).toEqual(["give", "the", "Juggling", "Woman", "a", "long", "dress"]);
    expect(out[2]).toEqual({ w: "Juggling", t0: 200, t1: 290 });
    expect(out[3]).toEqual({ w: "Woman", t0: 300, t1: 390 });
    expect(correctWords(w("a flour barow on the path"), terms).map((x) => x.w).slice(1, 3)).toEqual(["flour", "barrow"]);
  });

  it("joins a split single-word name", () => {
    const out = correctWords(w("make the reed men taller"), terms);
    expect(out.map((x) => x.w)).toEqual(["make", "the", "Reedmen", "taller"]);
    expect(out[2]).toEqual({ w: "Reedmen", t0: 200, t1: 390 });
  });

  it("keeps punctuation on the last word", () => {
    expect(correctWords(w("the jugling woman."), terms).map((x) => x.w)).toEqual(["the", "Juggling", "Woman."]);
  });

  it("leaves ordinary words alone", () => {
    for (const s of ["the gardeners should be further away", "garden that line", "make the reed longer", "we are juggling for a woman", "meg is here"])
      expect(correctWords(w(s), terms).map((x) => x.w).join(" ")).toBe(s);
  });

  it("corrects plain text the same way", () => {
    expect(correctText("give the jugling woman a dress", terms)).toBe("give the Juggling Woman a dress");
    expect(correctText("", terms)).toBe("");
  });
});
