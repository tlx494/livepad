import { describe, expect, it } from "vitest";
import type { Segment } from "../../../shared/src/protocol.js";
import { unseenSegments } from "../../src/live/pages.js";

const seg = (id: string, text: string, extra: Partial<Segment> = {}): Segment => ({ id, text, words: [], final: true, t0: 0, t1: 10, ...extra });

describe("unseenSegments", () => {
  it("returns final segments not yet seen with this text, and skips one he emptied with an edit", () => {
    const mem = { seen: { a: "old", b: "same" } } as unknown as Parameters<typeof unseenSegments>[1];
    const out = unseenSegments([seg("a", "new"), seg("b", "same"), seg("c", "", { edited: true }), seg("d", "partial", { final: false })], mem);
    expect(out.map((x) => x.id)).toEqual(["a"]);
  });
});
