import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { overlayStrings } from "../src/strings.overlay.js";

function all(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (typeof v === "function") return [String((v as (...a: unknown[]) => string)(2, 3))];
  if (v && typeof v === "object") return Object.values(v).flatMap(all);
  return [];
}

describe("overlay strings (docs/voice.md)", () => {
  const texts = all(overlayStrings);
  it("no ellipsis, exclamation, please, em or en dash, or 'the Mac'", () => {
    const bad = texts.filter((t) => /…|\.\.\.|!|please|—|–|\bthe Mac\b|\bAI\b/i.test(t));
    expect(bad).toEqual([]);
  });
  it("labels are short and in sentence case", () => {
    for (const t of texts) {
      expect(t.split(/\s+/).length).toBeLessThanOrEqual(14);
      expect(t[0]).toBe(t[0]!.toUpperCase());
    }
  });
  it("host code has no English literals (words live in strings.overlay.ts)", () => {
    const dir = join(__dirname, "..", "src", "host");
    const found: string[] = [];
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
      readFileSync(join(dir, f), "utf8")
        .split("\n")
        .forEach((line, i) => {
          const code = line.trim();
          if (code.startsWith("//") || code.startsWith("*") || code.startsWith("import ") || code.includes("console.")) return;
          for (const m of code.matchAll(/"([^"]*)"/g)) if (/[A-Z][a-z]+ [a-z]/.test(m[1]!)) found.push(`${f}:${i + 1} ${m[1]}`);
        });
    }
    expect(found).toEqual([]);
  });
});
