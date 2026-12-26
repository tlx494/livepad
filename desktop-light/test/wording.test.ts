import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { strings } from "../strings.js";

// Round 4: no word the desktop app shows names an AI provider (docs/voice.md).
const all = (v: unknown): string[] =>
  typeof v === "string" ? [v] : typeof v === "function" ? [String((v as (...a: unknown[]) => string)(2, 3))] : v && typeof v === "object" ? Object.values(v).flatMap(all) : [];

describe("provider-neutral wording", () => {
  it("names no AI provider", () => {
    const texts = all(strings);
    expect(texts.length).toBeGreaterThan(10);
    expect(texts.filter((t) => /claude|anthropic|haiku|openai|chatgpt|gemini/i.test(t))).toEqual([]);
  });
  it("keeps the Electron app's words and adds this shell's", () => {
    expect(strings.popOut).toBe("Pop out");
    expect(strings.noServer(7777)).toContain("not running");
    expect(strings.portsTaken(7777, 7787)).toContain("from 7777 to 7787");
  });
});

describe("the version", () => {
  it("comes from the one file the server and the web client read too", () => {
    const conf = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8")) as { version: string };
    expect(conf.version).toBe("../../shared/version.json");
  });
});
