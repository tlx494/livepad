// History of a page's options: rounds newest first, only ready options, with
// the option under the drawing marked.
import type { Round } from "../../../shared/src/protocol.js";

export interface HistoryRound {
  id: string;
  mode: Round["mode"];
  t: number;
  options: { id: string; slot: number; image: string; source: "gen" | "claude"; picked: boolean }[];
}

export function historyRounds(rounds: Round[], pickedOptionId: string | undefined): HistoryRound[] {
  const seen = new Set<string>();
  const out: HistoryRound[] = [];
  for (const r of [...rounds].sort((a, b) => b.t - a.t)) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    const options = r.options
      .filter((o) => o.status === "ready" && o.image)
      .sort((a, b) => a.slot - b.slot)
      .map((o) => ({ id: o.id, slot: o.slot, image: o.image!, source: o.source, picked: o.id === pickedOptionId }));
    if (options.length) out.push({ id: r.id, mode: r.mode, t: r.t, options });
  }
  return out;
}

/** Merge a fetched page of history with rounds already held (state), newest first, no duplicates. */
export function mergeRounds(a: Round[], b: Round[]): Round[] {
  const by = new Map<string, Round>();
  for (const r of [...a, ...b]) {
    const cur = by.get(r.id);
    // keep the copy with more ready options
    if (!cur || r.options.filter((o) => o.status === "ready").length > cur.options.filter((o) => o.status === "ready").length) by.set(r.id, r);
  }
  return [...by.values()].sort((x, y) => y.t - x.t);
}
