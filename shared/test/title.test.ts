import { describe, expect, it } from "vitest";
import { titleFollows } from "../src/title.js";

describe("titleFollows (round 6)", () => {
  it("a title nobody typed follows the design; a typed one stays", () => {
    for (const title of ["", "Untitled", "16 Dec, 1:02 am", "16. Dez., 13:02"]) expect(titleFollows({ title }), title).toBe(true);
    for (const title of ["Wolf", "Kitchen 2"]) expect(titleFollows({ title }), title).toBe(false);
  });
  it("his choice wins over how the title looks", () => {
    expect(titleFollows({ title: "Wolf", autoTitle: true })).toBe(true);
    expect(titleFollows({ title: "Meet at 1:02", autoTitle: false })).toBe(false);
  });
});
