import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyServerMessage, currentOptions } from "../src/reduce.js";
import type { ServerMessage, SessionState, Stroke } from "../src/protocol.js";
import { newSessionState, trimRounds } from "../src/protocol.js";

const fixture = (f: string) => JSON.parse(readFileSync(join(import.meta.dirname, "..", "fixtures", f), "utf8"));

const s0 = (): SessionState => newSessionState("ses", "Test", { id: "pg_1", aspect: 0.75 });
const stroke = (id: string): Stroke => ({ id, pageId: "pg_1", tool: "pen", color: "#000000", width: 2, points: [{ x: 1, y: 1, p: 0.5, t: 1 }] });
const op = (o: object, rev = 1): ServerMessage => ({ v: 1, type: "op", op: { v: 1, ...o } as never, rev, by: "c" });

describe("applyServerMessage", () => {
  it("state replaces with a copy", () => {
    const st = fixture("state-full.json");
    const out = applyServerMessage(s0(), { v: 1, type: "state", state: st });
    expect(out).toEqual(st);
    expect(out).not.toBe(st);
  });

  it("stroke.add is idempotent by id and erase removes", () => {
    let s = s0();
    s = applyServerMessage(s, op({ type: "stroke.add", stroke: stroke("a") }, 1));
    s = applyServerMessage(s, op({ type: "stroke.add", stroke: stroke("a") }, 2));
    expect(s.strokes.map((x) => x.id)).toEqual(["a"]);
    expect(s.rev).toBe(2);
    s = applyServerMessage(s, op({ type: "stroke.erase", ids: ["a", "missing"] }, 3));
    expect(s.strokes).toEqual([]);
  });

  it("pages, selection, live and pick", () => {
    let s = s0();
    s = applyServerMessage(s, op({ type: "page.add", page: { id: "pg_2", aspect: 1 } }));
    s = applyServerMessage(s, op({ type: "page.add", page: { id: "pg_2", aspect: 1 } }));
    expect(s.pages).toHaveLength(2);
    s = applyServerMessage(s, op({ type: "page.select", pageId: "pg_2" }));
    expect(s.currentPageId).toBe("pg_2");
    s = applyServerMessage(s, op({ type: "page.select", pageId: "nope" }));
    expect(s.currentPageId).toBe("pg_2");
    s = applyServerMessage(s, op({ type: "option.pick", optionId: "o1" }));
    expect(s.pages[1]!.underlay).toEqual({ optionId: "o1", opacity: 1 });
    s = applyServerMessage(s, op({ type: "option.pick", optionId: null }));
    expect(s.pages[1]!.underlay).toBeUndefined();
    s = applyServerMessage(s, op({ type: "live.set", on: false }));
    expect(s.live).toBe(false);
  });

  it("transcript final upserts, edit marks edited", () => {
    let s = s0();
    const seg = fixture("s2c-transcript.final.json").segment;
    s = applyServerMessage(s, { v: 1, type: "transcript.final", segment: seg });
    s = applyServerMessage(s, { v: 1, type: "transcript.final", segment: seg });
    expect(s.segments).toHaveLength(1);
    s = applyServerMessage(s, op({ type: "transcript.edit", segmentId: seg.id, text: "this should be way longer" }));
    expect(s.segments[0]!.text).toBe("this should be way longer");
    expect(s.segments[0]!.edited).toBe(true);
  });

  it("round lifecycle", () => {
    let s = s0();
    s = applyServerMessage(s, fixture("s2c-round.started.json"));
    expect(currentOptions(s).map((o) => o.status)).toEqual(["pending", "pending"]);
    s = applyServerMessage(s, fixture("s2c-option.ready.json"));
    s = applyServerMessage(s, fixture("s2c-option.failed.json"));
    expect(currentOptions(s).map((o) => o.status)).toEqual(["ready", "failed"]);
  });

  it("ref.pushed adds a page but leaves the switch to the client", () => {
    let s = s0();
    s = applyServerMessage(s, fixture("s2c-ref.pushed.json"));
    expect(s.currentPageId).toBe("pg_1");
    expect(s.pages[1]!.title).toBe("Homepage, current");
  });

  it("gpu and claude status", () => {
    let s = s0();
    expect(s.gpu).toBe("cold");
    s = applyServerMessage(s, fixture("s2c-gpu.json"));
    expect(s.gpu).toBe("warming");
    s = applyServerMessage(s, fixture("s2c-claude-done.json"));
    expect(s.claude).toEqual({ state: "done", text: "Changing the arm now", t: 1796883045000 });
  });

  it("trimRounds keeps the last 3 per page plus a round holding the picked option", () => {
    const s = s0();
    const mk = (id: string, pageId: string) => ({ id, pageId, mode: "live" as const, t: 0, options: [{ id: `o_${id}`, roundId: id, slot: 0, status: "ready" as const, source: "gen" as const }] });
    s.pages.push({ id: "pg_2", aspect: 1 });
    s.rounds = [mk("a", "pg_1"), mk("b", "pg_1"), mk("x", "pg_2"), mk("c", "pg_1"), mk("d", "pg_1"), mk("e", "pg_1")];
    expect(trimRounds(s).map((r) => r.id)).toEqual(["x", "c", "d", "e"]);
    s.pages[0]!.underlay = { optionId: "o_a", opacity: 0.5 };
    expect(trimRounds(s).map((r) => r.id)).toEqual(["a", "x", "c", "d", "e"]);
  });

  it("budget and intents replace", () => {
    let s = s0();
    s = applyServerMessage(s, fixture("s2c-budget.json"));
    expect(s.budget.paused).toBe(true);
    s = applyServerMessage(s, fixture("s2c-intents.json"));
    expect(s.intents).toHaveLength(4);
  });
});
