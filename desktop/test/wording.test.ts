import { describe, expect, it } from "vitest";
import { strings } from "../src/main/strings.js";

// Round 4: no word the desktop app shows names an AI provider (docs/voice.md).
const all = (v: unknown): string[] =>
  typeof v === "string" ? [v] : typeof v === "function" ? [String((v as (...a: unknown[]) => string)(2, 3))] : v && typeof v === "object" ? Object.values(v).flatMap(all) : [];

describe("provider-neutral wording", () => {
  it("names no AI provider", () => {
    const texts = all(strings);
    expect(texts.length).toBeGreaterThan(10);
    expect(texts.filter((t) => /claude|anthropic|haiku|openai|chatgpt|gemini/i.test(t))).toEqual([]);
  });
});
