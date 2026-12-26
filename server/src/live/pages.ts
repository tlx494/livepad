// What the live loop remembers per page between rounds: the director's page
// brief, the latest prompt per slot (each slot keeps its line), which
// transcript words the director has already seen, and when the page became
// current. Kept in memory and mirrored to <session>/live-pages.json so a
// server restart does not lose the brief.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Segment } from "../../../shared/src/protocol.js";

export interface PageMemory {
  brief?: string;
  /** latest director prompt per slot (index = slot) */
  slotPrompts: string[];
  /** segment id -> text the director last saw for it */
  seen: Record<string, string>;
  /** when this page became the current page (session ms); speech before it belongs to another page */
  since?: number;
  /** round 5 G: the amount of the last round (how much to change), and what the sliders asked then */
  amount?: number;
  asksKey?: string;
  /** he set the amount himself: the next round that gets to its end uses it, then it adjusts itself again */
  holdChange?: boolean;
  /** the option last picked on this page, and whether the mood has been read since */
  pickedId?: string | null;
  freshPick?: boolean;
  /** the pick (or none) the last round ran on */
  roundPick?: string | null;
  /** sliders he took out of the row */
  removed?: { low: string; high: string }[];
  /** what the page was when the mood was last read */
  readKey?: string;
}

/** Stable seed for a slot on a page: same page + slot = same seed, so the strip updates in place. */
export function slotSeed(pageId: string, slot: number): number {
  let h = 0x811c9dc5;
  for (const ch of `${pageId}:${slot}`) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % 2_147_483_647;
}

/** Final segments the director has not seen yet, or whose text changed since (edits, corrections). */
export function unseenSegments(segments: Segment[], mem: PageMemory, after = -Infinity): Segment[] {
  // a segment he emptied with an edit (edited, text "") is gone, not new words
  return segments.filter((s) => s.final && !(s.edited && s.text.trim() === "") && s.t1 >= after && mem.seen[s.id] !== s.text);
}

export class PageMemories {
  private bySession = new Map<string, Record<string, PageMemory>>();

  private file(dir: string): string {
    return join(dir, "live-pages.json");
  }

  private all(sessionId: string, dir: string): Record<string, PageMemory> {
    let m = this.bySession.get(sessionId);
    if (!m) {
      const f = this.file(dir);
      m = existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as Record<string, PageMemory>) : {};
      this.bySession.set(sessionId, m);
    }
    return m;
  }

  get(sessionId: string, dir: string, pageId: string): PageMemory {
    const all = this.all(sessionId, dir);
    return (all[pageId] ??= { slotPrompts: [], seen: {} });
  }

  save(sessionId: string, dir: string): void {
    const all = this.bySession.get(sessionId);
    if (all) writeFileSync(this.file(dir), JSON.stringify(all));
  }
}
