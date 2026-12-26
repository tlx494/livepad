// Per-project glossary (server/glossary/<project>.txt): names and terms the
// recogniser should prefer, e.g. Reedmen, Meg Berry. Passed as STT hints.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Apple's contextual strings guidance: no more than 100 phrases in total. */
export const MAX_TERMS = 100;

/** Terms only: a line may read "Name: what it looks like" (names/store.ts); the recogniser gets the name. */
export function parseGlossary(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const c = line.indexOf(":");
    const t = (c > 0 ? line.slice(0, c) : line).trim();
    if (!t) continue;
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= MAX_TERMS) break;
  }
  return out;
}

export function loadGlossary(dir: string, project: string | undefined): string[] {
  if (!project || !/^[a-z0-9][a-z0-9-]*$/i.test(project)) return [];
  const p = join(dir, `${project}.txt`);
  return existsSync(p) ? parseGlossary(readFileSync(p, "utf8")) : [];
}

// ---- Correction of near misses in recognised text ----
// The recogniser's hints help but do not always win ("jugling woman", "pump
// trolly", "reed men"). Final words are checked against the glossary:
// - a multi-word term replaces the same number of words when at least one
//   word is exact and the rest is within 20 % edit distance;
// - a one-word term replaces two adjacent words that join into it (within one
//   edit), e.g. "reed men" -> "Reedmen".
// A single recognised word only gets the term's spelling and case when it is
// the same word ("reedmen" -> "Reedmen"); ordinary English stays as said.

interface TimedWord {
  w: string;
  t0: number;
  t1: number;
}

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length]!;
}

function trailingPunct(w: string): string {
  return /[^A-Za-z0-9]*$/.exec(w)?.[0] ?? "";
}

export function correctWords<W extends TimedWord>(words: W[], terms: string[]): W[] {
  if (!terms.length) return words;
  const sorted = [...terms].sort((a, b) => b.split(" ").length - a.split(" ").length || b.length - a.length);
  const out: W[] = [];
  let i = 0;
  outer: while (i < words.length) {
    for (const term of sorted) {
      const tw = term.split(/\s+/);
      const tk = key(term);
      if (tw.length >= 2) {
        const win = words.slice(i, i + tw.length);
        if (win.length < tw.length) continue;
        const hk = win.map((x) => key(x.w)).join("");
        if (hk === tk && win.every((x, k) => x.w.replace(/[^A-Za-z0-9]+$/, "") === tw[k])) continue;
        const oneExact = win.some((x, k) => key(x.w) === key(tw[k]!));
        if (!oneExact || editDistance(hk, tk) > Math.floor(tk.length * 0.2)) continue;
        const p = trailingPunct(win[win.length - 1]!.w);
        win.forEach((x, k) => out.push({ ...x, w: tw[k]! + (k === win.length - 1 ? p : "") }));
        i += tw.length;
        continue outer;
      } else {
        const one = words[i]!;
        if (key(one.w) === tk && one.w.replace(/[^A-Za-z0-9]+$/, "") !== term) {
          out.push({ ...one, w: term + trailingPunct(one.w) });
          i += 1;
          continue outer;
        }
        const win = words.slice(i, i + 2);
        if (win.length < 2 || tk.length < 6) continue;
        const hk = win.map((x) => key(x.w)).join("");
        if (editDistance(hk, tk) > 1) continue;
        out.push({ ...win[0]!, w: term + trailingPunct(win[1]!.w), t0: win[0]!.t0, t1: win[1]!.t1 });
        i += 2;
        continue outer;
      }
    }
    out.push(words[i]!);
    i++;
  }
  return out;
}

export function correctText(text: string, terms: string[]): string {
  if (!text) return text;
  const ws = text.split(/\s+/).filter(Boolean).map((w) => ({ w, t0: 0, t1: 0 }));
  return correctWords(ws, terms)
    .map((x) => x.w)
    .join(" ");
}
