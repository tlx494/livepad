import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HIGHLIGHTER_ALPHA } from "../src/look.js";

// One ink look for every renderer: the web canvas, server frames and snapshots, and Android
// (which reads the same fixture in its unit tests).
describe("ink look", () => {
  it("the highlighter opacity is the one in fixtures/look-ink.json", () => {
    const look = JSON.parse(readFileSync(join(import.meta.dirname, "..", "fixtures", "look-ink.json"), "utf8")) as { highlighterAlpha: number };
    expect(HIGHLIGHTER_ALPHA).toBe(look.highlighterAlpha);
  });
});
