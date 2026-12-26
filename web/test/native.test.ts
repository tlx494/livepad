import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { palettes } from "../src/theme.js";
import { aud, contrast, duration, secondsLeft, spendFraction, spendTone, timecode, warmFraction } from "../src/ui/kit.js";

// Round 2 N, acceptance 5: contrast of the Native tokens in both themes (docs/design-native.md).
describe("theme contrast", () => {
  it("knows black on white", () => {
    expect(contrast("#000000", "#ffffff")).toBeGreaterThan(20.9);
  });
  for (const [name, p] of Object.entries(palettes)) {
    it(`${name}: text, dim text, accent and tally meet their minimums`, () => {
      for (const s of [p.surface, p.surface2]) {
        expect(contrast(p.text, s)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(p.textDim, s)).toBeGreaterThanOrEqual(3);
        expect(contrast(p.warn, s)).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(p.accent, p.surface)).toBeGreaterThanOrEqual(3); // the strip
      expect(contrast(p.tally, p.surface)).toBeGreaterThanOrEqual(3);
      expect(contrast(p.accent, p.surface2)).toBeGreaterThanOrEqual(3); // the pill
      expect(contrast(p.ok, p.surface)).toBeGreaterThanOrEqual(3);
      expect(p.tally).not.toBe(p.accent);
    });
  }
});

describe("readout figures", () => {
  it("formats timecode, durations and money", () => {
    expect(timecode(47_900)).toBe("0:47");
    expect(timecode(65_000)).toBe("1:05");
    expect(timecode(-5)).toBe("0:00");
    expect(duration(32)).toBe("32 s");
    expect(duration(65)).toBe("1:05");
    expect(aud(0.4)).toBe("A$0.40");
  });
  it("counts the warm-up down", () => {
    expect(secondsLeft(32_000, 0)).toBe(32);
    expect(secondsLeft(32_000, 1_500)).toBe(31);
    expect(secondsLeft(32_000, 40_000)).toBe(0);
    expect(secondsLeft(undefined, 0)).toBeUndefined();
    expect(warmFraction(40_000, 10_000)).toBeCloseTo(0.75);
    expect(warmFraction(undefined, 0)).toBe(0);
  });
  it("turns spend to warn at 80 % and when paused", () => {
    expect(spendFraction(1.5, 3)).toBe(0.5);
    expect(spendFraction(1, 0)).toBe(1);
    expect(spendTone(1, 3, false)).toBe("normal");
    expect(spendTone(2.4, 3, false)).toBe("high");
    expect(spendTone(0.1, 3, true)).toBe("paused");
  });
});

// Round 2 N, acceptance 6: no English in UI code; every word comes from strings.ts or strings.features.ts.
// A literal is flagged when it reads as words: a capitalised word, or two words with a space. CSS, selectors,
// event names and paths pass. A line that truly needs one ends with `// lp-literal-ok: <why>`.
const literal = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;
const wordy = /^[A-Z][a-z]{2,}\b|[A-Za-z]{2,} [A-Za-z]{2,}/;
// key and header names, and class lists (lowercase tokens, at most two, or any token with a hyphen)
const KEYS = new Set(["Enter", "Escape", "Tab", "Backspace", "Delete", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Files", "Bearer", "Shift", "Meta", "Control"]);
const notWords = (s: string) => {
  const t = s.trim();
  if (/[:;{}()=<>#.[\]/]/.test(t) || KEYS.has(t.split(" ")[0]!)) return true;
  const tokens = t.split(/\s+/);
  return tokens.every((w) => /^[a-z0-9-]+$/.test(w)) && (tokens.length <= 2 || tokens.some((w) => w.includes("-")));
};

export function literalFindings(files: { path: string; text: string }[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    f.text.split("\n").forEach((raw, i) => {
      const line = raw.trim();
      if (line.startsWith("//") || line.startsWith("*") || line.startsWith("/*") || line.startsWith("import ") || line.includes("lp-literal-ok")) return;
      const code = line.replace(/\s\/\/ .*$/, "");
      for (const m of code.matchAll(literal)) {
        const s = (m[1] ?? m[2] ?? m[3] ?? "").replace(/\$\{[^}]*\}/g, " ");
        if (wordy.test(s) && !notWords(s)) out.push(`${f.path}:${i + 1}: ${s}`);
      }
    });
  }
  return out;
}

describe("UI literals", () => {
  it("catches words and passes symbols", () => {
    const found = literalFindings([{ path: "a.ts", text: 'el("b", {}, "Send to Claude");\nel("b", {}, "+");\nconst c = "lp-chip lp-accent";\nq("[data-tool=pen]");\nx.textContent = `Option ${n}`;\n// el("Commented out")' }]);
    expect(found).toHaveLength(2);
  });
  it("finds none in web/src/ui", () => {
    const dir = join(__dirname, "../src/ui");
    const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "icons.ts").map((f) => ({ path: `src/ui/${f}`, text: readFileSync(join(dir, f), "utf8") }));
    expect(literalFindings(files)).toEqual([]);
  });
});
