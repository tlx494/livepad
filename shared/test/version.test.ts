import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { VERSION } from "../src/version.js";

describe("the version", () => {
  it("is three numbers, from the one file", () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(JSON.parse(readFileSync(join(import.meta.dirname, "../version.json"), "utf8"))).toEqual({ version: VERSION });
  });
});
