import { describe, expect, it } from "vitest";
import { HIGHLIGHTER_ALPHA } from "../../../shared/src/look.js";
import { theme } from "../../src/render/theme.js";

describe("server ink look", () => {
  it("frames and snapshots draw the highlighter at the shared opacity", () => {
    expect(theme.highlighterAlpha).toBe(HIGHLIGHTER_ALPHA);
  });
});
