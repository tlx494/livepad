// Transcript edits: align the old word list with the new text so unchanged
// words keep their times, replaced words take the span they replaced (split
// evenly) and inserted words get zero length at the boundary.
import type { Word } from "../../../shared/src/protocol.js";

const key = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

type Step = { op: "match" | "sub" | "del" | "ins"; i?: number; j?: number };

function editScript(a: string[], b: string[]): Step[] {
  const n = a.length;
  const m = b.length;
  const d: number[][] = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: m + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const same = a[i - 1] === b[j - 1];
      d[i]![j] = Math.min(d[i - 1]![j - 1]! + (same ? 0 : 1), d[i - 1]![j]! + 1, d[i]![j - 1]! + 1);
    }
  }
  const steps: Step[] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && d[i]![j] === d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)) {
      steps.push({ op: a[i - 1] === b[j - 1] ? "match" : "sub", i: i - 1, j: j - 1 });
      i--;
      j--;
    } else if (i > 0 && d[i]![j] === d[i - 1]![j]! + 1) {
      steps.push({ op: "del", i: i - 1 });
      i--;
    } else {
      steps.push({ op: "ins", j: j - 1 });
      j--;
    }
  }
  return steps.reverse();
}

/** New word list for `text`, timed from `old`. `fallbackT` stamps words when there is no old timing. */
export function alignEdit(old: Word[], text: string, fallbackT = 0): Word[] {
  const tokens = text.split(/\s+/).filter(Boolean);
  const steps = editScript(old.map((w) => key(w.w)), tokens.map(key));
  const out: Word[] = [];
  // Walk runs between matches: a run of old words [i0, i1) is replaced by new words [j0, j1).
  let k = 0;
  let lastEnd = old[0]?.t0 ?? fallbackT;
  while (k < steps.length) {
    const st = steps[k]!;
    if (st.op === "match") {
      out.push({ ...old[st.i!]!, w: tokens[st.j!]! });
      lastEnd = old[st.i!]!.t1;
      k++;
      continue;
    }
    const oldIdx: number[] = [];
    const newIdx: number[] = [];
    while (k < steps.length && steps[k]!.op !== "match") {
      const s = steps[k]!;
      if (s.i !== undefined) oldIdx.push(s.i);
      if (s.j !== undefined) newIdx.push(s.j);
      k++;
    }
    if (newIdx.length === 0) {
      lastEnd = old[oldIdx[oldIdx.length - 1]!]!.t1;
      continue;
    }
    if (oldIdx.length === 0) {
      for (const j of newIdx) out.push({ w: tokens[j]!, t0: lastEnd, t1: lastEnd });
      continue;
    }
    const t0 = old[oldIdx[0]!]!.t0;
    const t1 = old[oldIdx[oldIdx.length - 1]!]!.t1;
    newIdx.forEach((j, n) => {
      out.push({
        w: tokens[j]!,
        t0: Math.round(t0 + ((t1 - t0) * n) / newIdx.length),
        t1: Math.round(t0 + ((t1 - t0) * (n + 1)) / newIdx.length),
      });
    });
    lastEnd = t1;
  }
  return out;
}
