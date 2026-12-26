import { describe, expect, it } from "vitest";
import { newSessionState, type OpMessage, type SessionState, type Stroke } from "../src/protocol.js";
import { applyOp, applyServerMessage } from "../src/reduce.js";
import { pageWords, setPages, verdictOf } from "../src/review.js";

const stroke = (id: string, pageId: string, t: number): Stroke => ({ id, pageId, tool: "pen", color: "#111111", width: 3, points: [{ x: 0, y: 0, p: 0.5, t: t - 10 }, { x: 9, y: 9, p: 0.5, t }] });
const verdict = (v: "good" | "change" | null, t: number): OpMessage => ({ v: 1, type: "review.verdict", pageId: "pg_b", verdict: v, t });

function set(): SessionState {
  const s = newSessionState("ses_1", "Kitchen", { id: "pg_a", aspect: 1, review: { setId: "set_1", n: 1 } });
  applyServerMessage(s, { v: 1, type: "ref.pushed", page: { id: "pg_c", aspect: 1, review: { setId: "set_1", n: 3 } } });
  applyServerMessage(s, { v: 1, type: "ref.pushed", page: { id: "pg_b", aspect: 1, review: { setId: "set_1", n: 2 } } });
  applyServerMessage(s, { v: 1, type: "ref.pushed", page: { id: "pg_x", aspect: 1 } });
  return s;
}
const at = (s: SessionState, id = "pg_b") => s.pages.find((p) => p.id === id)!;

describe("a set of pictures to review", () => {
  it("lists its pages by place, whatever order the pages are in", () => {
    expect(setPages(set(), "set_1").map((p) => p.id)).toEqual(["pg_a", "pg_b", "pg_c"]);
  });

  it("has no answer until he taps or draws", () => {
    const s = set();
    expect(verdictOf(s, at(s))).toBeUndefined();
    applyOp(s, verdict("good", 100));
    expect(verdictOf(s, at(s))).toBe("good");
    applyOp(s, verdict(null, 110));
    expect(verdictOf(s, at(s))).toBeUndefined();
    expect(at(s).review).toEqual({ setId: "set_1", n: 2 });
  });

  it("takes marks without a tap as change, and marks after a good as change", () => {
    const s = set();
    applyOp(s, { v: 1, type: "stroke.add", stroke: stroke("st_1", "pg_b", 200) });
    expect(verdictOf(s, at(s))).toBe("change");
    applyOp(s, verdict("good", 300)); // looked again with the marks on it: fine
    expect(verdictOf(s, at(s))).toBe("good");
    applyOp(s, { v: 1, type: "stroke.add", stroke: stroke("st_2", "pg_b", 400) });
    expect(verdictOf(s, at(s))).toBe("change");
    applyOp(s, { v: 1, type: "stroke.erase", ids: ["st_2"] });
    expect(verdictOf(s, at(s))).toBe("good");
  });

  it("gives an ordinary page no answer, and ignores a verdict on one", () => {
    const s = set();
    applyOp(s, { ...verdict("good", 1), pageId: "pg_x" } as OpMessage);
    expect(at(s, "pg_x").review).toBeUndefined();
    expect(verdictOf(s, at(s, "pg_x"))).toBeUndefined();
  });

  it("takes in a page he added, once", () => {
    const s = set();
    applyServerMessage(s, { v: 1, type: "review", pageId: "pg_x", setId: "set_1", n: 4 });
    applyServerMessage(s, { v: 1, type: "review", pageId: "pg_x", setId: "set_2", n: 9 });
    expect(at(s, "pg_x").review).toEqual({ setId: "set_1", n: 4 });
    expect(setPages(s, "set_1").at(-1)!.id).toBe("pg_x");
  });

  it("merges news from the server and keeps his answer", () => {
    const s = set();
    applyOp(s, verdict("change", 5));
    applyServerMessage(s, { v: 1, type: "review", pageId: "pg_b", pending: true });
    applyServerMessage(s, { v: 1, type: "review", pageId: "pg_b", saved: { version: 1, t: 9 }, pending: false });
    applyServerMessage(s, { v: 1, type: "review", pageId: "pg_b", ai: { text: "On it", state: "working", t: 12 } });
    expect(at(s).review).toEqual({ setId: "set_1", n: 2, verdict: "change", verdictT: 5, saved: { version: 1, t: 9 }, ai: { text: "On it", state: "working", t: 12 } });
  });

  it("keeps each picture's words apart and leaves emptied lines out", () => {
    const s = set();
    const seg = (id: string, pageId: string, text: string, t0: number) => ({ v: 1 as const, type: "transcript.final" as const, segment: { id, pageId, text, words: [], final: true, t0, t1: t0 + 1 } });
    for (const m of [seg("b2", "pg_b", "and wider", 20), seg("b1", "pg_b", "lower", 10), seg("a1", "pg_a", "fine", 5), seg("b3", "pg_b", " ", 30)]) applyServerMessage(s, m);
    expect(pageWords(s, "pg_b").map((x) => x.text)).toEqual(["lower", "and wider"]);
  });
});
