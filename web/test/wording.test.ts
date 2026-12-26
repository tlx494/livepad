import { describe, expect, it } from "vitest";
import { strings } from "../src/strings.js";
import { fs } from "../src/strings.features.js";
import { overlayStrings } from "../src/strings.overlay.js";
import { about, agent, keyInfo, ks } from "../src/strings.keys.js";

// Round 4: no string in the browser names an AI
// provider, its models or its products. The word is "AI" or "AI analysis" (docs/voice.md).
export const PROVIDER = /claude|anthropic|haiku|openai|chatgpt|gemini/i;

/** Every text in a table, with functions called on sample values. */
function all(v: unknown, args: unknown[] = [2, 3]): string[] {
  if (typeof v === "string") return [v];
  if (typeof v === "function") return [String((v as (...a: unknown[]) => string)(...args))];
  if (v && typeof v === "object") return Object.values(v).flatMap((x) => all(x, args));
  return [];
}

// Round 8: the Keys screen has to name the three companies whose keys it asks for, so its table is the one
// exception to the rule above. Files on the computer are named nowhere: the app keeps the keys, in its own folder.
describe("no text names a file on the computer", () => {
  for (const [name, table] of Object.entries({ strings, features: fs, overlay: overlayStrings, keys: ks, keyInfo, about, agent }))
    it(name, () => expect(all(table, name === "keys" ? ["runpod"] : undefined).filter((t) => /\.config|\.env\b|~\//.test(t))).toEqual([]));
});

describe("provider-neutral wording", () => {
  for (const [name, table] of Object.entries({ strings, features: fs, overlay: overlayStrings })) {
    it(`${name} names no AI provider`, () => {
      const texts = all(table);
      expect(texts.length).toBeGreaterThan(10);
      expect(texts.filter((t) => PROVIDER.test(t))).toEqual([]);
    });
  }
});
