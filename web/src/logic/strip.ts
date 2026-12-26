import type { Option, Round } from "../../../shared/src/protocol.js";

export type StripSide = "bottom" | "right";

/**
 * Options strip: below the canvas when the stage is taller than wide, else to the right. A landscape
 * window under 792 px drops the side panel instead (styles.css), so the page keeps the room.
 */
export function stripSide(width: number, height: number): StripSide {
  return height > width ? "bottom" : "right";
}

export interface SlotView {
  slot: number;
  /** option the picture belongs to (tapping picks this one) */
  optionId?: string;
  image?: string;
  /** a newer option for this slot is on its way */
  pending: boolean;
  /** which one that is */
  pendingId?: string;
  failed: boolean;
  source?: "gen" | "claude";
  prompt?: string;
}

interface Shown {
  optionId: string;
  image: string;
  source: "gen" | "claude";
  prompt?: string;
}

/**
 * The strip of a page from its rounds, oldest first. A pending option never blanks a slot that already shows
 * something, and a refine (a round of one) changes the slot of the option it came from and leaves the rest.
 */
export class SlotMemory {
  private last = new Map<string, Map<number, Shown>>();
  /** what each page's strip holds now */
  private now = new Map<string, SlotView[]>();
  /** the slot a refine was asked for here, until its round starts; then by round */
  private asked: number | null = null;
  private refineSlot = new Map<string, number>();

  /** This client asked for a refine of an option on the strip. */
  refining(optionId: string): void {
    for (const views of this.now.values()) for (const v of views) if (v.optionId === optionId) this.asked = v.slot;
  }

  view(pageId: string, rounds: Round[]): SlotView[] {
    let mem = this.last.get(pageId);
    if (!mem) this.last.set(pageId, (mem = new Map()));
    let out = this.now.get(pageId) ?? [];
    for (const round of rounds) {
      if (round.pageId !== pageId) continue;
      if (round.mode === "refine") {
        const o = round.options[0];
        if (!o) continue;
        const slot = this.slotOfRefine(round.id, o.prompt, mem);
        out = [...out.filter((v) => v.slot !== slot), slotView(slot, o, mem)].sort((a, b) => a.slot - b.slot);
      } else out = [...round.options].sort((a, b) => a.slot - b.slot).map((o) => slotView(o.slot, o, mem));
    }
    this.now.set(pageId, out);
    return out;
  }

  private slotOfRefine(roundId: string, prompt: string | undefined, mem: Map<number, Shown>): number {
    const known = this.refineSlot.get(roundId);
    if (known !== undefined) return known;
    const same = prompt ? [...mem].find(([, m]) => m.prompt === prompt)?.[0] : undefined;
    const slot = this.asked ?? same;
    this.asked = null;
    if (slot === undefined) return 0; // another device asked, and the picture that says which is not here yet
    this.refineSlot.set(roundId, slot);
    return slot;
  }
}

function slotView(slot: number, o: Option, mem: Map<number, Shown>): SlotView {
  if (o.status === "ready" && o.image) mem.set(slot, { optionId: o.id, image: o.image, source: o.source, ...(o.prompt ? { prompt: o.prompt } : {}) });
  const shown = mem.get(slot);
  return { slot, pending: o.status === "pending", ...(o.status === "pending" ? { pendingId: o.id } : {}), failed: o.status === "failed" && !shown, ...shown };
}
