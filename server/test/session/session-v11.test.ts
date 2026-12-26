// Protocol v1.1 server behaviour of a Session: page rename/delete, session update,
// selection remove, empty transcript edits, picks from history, opacity-only picks.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ClientMessage, OpMessage, Round, ServerMessage } from "../../../shared/src/protocol.js";
import { trimRounds } from "../../../shared/src/protocol.js";
import { defaultConfig } from "../../src/config.js";
import { fuse } from "../../src/fusion/fusion.js";
import type { Session } from "../../src/session/session.js";
import { SessionStore } from "../../src/session/store.js";
import { line, said } from "../helpers.js";
import { tempDir } from "../tmp.js";

function setup() {
  const store = new SessionStore(tempDir("lp-sess-"));
  const s = store.create({ title: "Test" });
  const out: ServerMessage[] = [];
  const direct: [string, ServerMessage][] = [];
  const changes: object[] = [];
  s.on("broadcast", (m: ServerMessage) => out.push(m));
  s.on("direct", (c: string, m: ServerMessage) => direct.push([c, m]));
  s.on("change", (c: object) => changes.push(c));
  const send = (m: object) => s.handle({ v: 1, ...m } as ClientMessage, "c1");
  const ops = () => out.filter((m): m is Extract<ServerMessage, { type: "op" }> => m.type === "op").map((m) => m.op as OpMessage);
  return { store, s, out, direct, changes, send, ops };
}

function addPages(t: ReturnType<typeof setup>, n: number) {
  const ids = [t.s.state.pages[0]!.id];
  for (let i = 2; i <= n; i++) {
    t.send({ type: "page.add", page: { id: `pg_${i}`, aspect: 1 } });
    ids.push(`pg_${i}`);
  }
  return ids;
}

const round = (id: string, pageId: string, t: number, optIds: string[]): Round => ({
  id,
  pageId,
  mode: "live",
  t,
  options: optIds.map((o, slot) => ({ id: o, roundId: id, slot, status: "ready", image: `gens/${id}/${o}.png`, source: "gen" })),
});

describe("v1.1 session ops", () => {
  it("page rename sets and clears the title, logged once", () => {
    const t = setup();
    const p = t.s.state.pages[0]!.id;
    t.send({ type: "page.rename", pageId: p, title: "Front" });
    t.send({ type: "page.rename", pageId: p, title: "Front" }); // no change, no op
    expect(t.s.state.pages[0]!.title).toBe("Front");
    t.send({ type: "page.rename", pageId: p, title: "" });
    expect(t.s.state.pages[0]!.title).toBeUndefined();
    expect(t.ops().filter((o) => o.type === "page.rename")).toHaveLength(2);
  });

  it("delete of a middle page: strokes leave state, current page unchanged, no page.select", () => {
    const t = setup();
    const [p1, p2, p3] = addPages(t, 3);
    t.send({ type: "stroke.add", stroke: line(0, 0, 10, 10, 1, 2, { id: "a", pageId: p1! }) });
    t.send({ type: "stroke.add", stroke: line(0, 0, 10, 10, 1, 2, { id: "b", pageId: p2! }) });
    t.send({ type: "page.delete", pageId: p2 });
    expect(t.s.state.pages.map((p) => p.id)).toEqual([p1, p3]);
    expect(t.s.state.strokes.map((x) => x.id)).toEqual(["a"]);
    expect(t.s.state.currentPageId).toBe(p1);
    expect(t.ops().some((o) => o.type === "page.select")).toBe(false);
    // the page's strokes stay in the log
    expect(readFileSync(join(t.s.dir, "events.jsonl"), "utf8")).toContain('"id":"b"');
  });

  it("delete of the current page follows with page.select for the nearest page", () => {
    const t = setup();
    const [, p2, p3] = addPages(t, 3);
    t.send({ type: "page.select", pageId: p2 });
    t.send({ type: "page.delete", pageId: p2 });
    const ops = t.ops();
    expect(ops[ops.length - 2]).toMatchObject({ type: "page.delete", pageId: p2 });
    expect(ops[ops.length - 1]).toEqual({ v: 1, type: "page.select", pageId: p3 });
    expect(t.s.state.currentPageId).toBe(p3);
  });

  it("deleting the only page leaves a blank one of the same shape; restoring it takes the blank away (round 5)", () => {
    const t = setup();
    const first = t.s.state.pages[0]!;
    t.send({ type: "stroke.add", stroke: line(0, 0, 9, 9, 1, 2, { id: "a", pageId: first.id }) });
    t.send({ type: "page.delete", pageId: first.id });
    expect(t.direct).toEqual([]);
    expect(t.s.state.pages).toHaveLength(1);
    const blank = t.s.state.pages[0]!;
    expect(blank.id).not.toBe(first.id);
    expect([blank.aspect, t.s.state.currentPageId, t.s.state.strokes]).toEqual([first.aspect, blank.id, []]);
    t.send({ type: "page.restore", pageId: first.id });
    expect(t.s.state.pages.map((p) => p.id)).toEqual([first.id]);
    expect(t.s.state.currentPageId).toBe(first.id);
    expect(t.s.state.strokes.map((x) => x.id)).toEqual(["a"]);
  });

  it("session update renames, moves to a project, clears it, and writes session.json", () => {
    const t = setup();
    t.send({ type: "session.update", title: "Arm study", project: "market-day" });
    expect([t.s.state.title, t.s.state.project, t.s.meta.title, t.s.meta.project]).toEqual(["Arm study", "market-day", "Arm study", "market-day"]);
    let disk = JSON.parse(readFileSync(join(t.s.dir, "session.json"), "utf8"));
    expect([disk.title, disk.project]).toEqual(["Arm study", "market-day"]);
    t.send({ type: "session.update", project: "" });
    disk = JSON.parse(readFileSync(join(t.s.dir, "session.json"), "utf8"));
    expect(disk.project).toBeUndefined();
    expect(t.s.state.project).toBeUndefined();
    t.send({ type: "session.update", title: "   " }); // ignored
    expect(t.s.state.title).toBe("Arm study");
    // replay from disk gives the same
    const again = new SessionStore(t.store.dataDir).get(t.s.id)!;
    expect([again.state.title, again.state.project, again.meta.title]).toEqual(["Arm study", undefined, "Arm study"]);
  });

  it("selection remove drops the lasso", () => {
    const t = setup();
    const p = t.s.state.pages[0]!.id;
    t.send({ type: "selection.add", selection: { id: "l1", pageId: p, polygon: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }], t0: 1, t1: 2 } });
    t.send({ type: "selection.remove", id: "l1" });
    t.send({ type: "selection.remove", id: "l1" });
    expect(t.s.state.selections).toEqual([]);
    expect(t.ops().filter((o) => o.type === "selection.remove")).toHaveLength(1);
  });

  it("after an empty transcript edit the segment is in no intent fusion produces", () => {
    const t = setup();
    const t0 = 1_000_000;
    const p = t.s.state.pages[0]!.id;
    t.send({ type: "stroke.add", stroke: line(100, 100, 200, 200, t0, t0 + 800, { id: "s1", pageId: p }) });
    t.s.record({ v: 1, type: "transcript.final", segment: said("g1", "make this bigger", t0 + 200) });
    t.s.record({ v: 1, type: "transcript.final", segment: said("g2", "and red", t0 + 9000) });
    const cfg = defaultConfig({}).fusion;
    const before = fuse({ strokes: t.s.state.strokes, selections: [], segments: t.s.state.segments, now: t0 + 20000 }, cfg);
    expect(before.intents.some((i) => i.segmentIds.includes("g1"))).toBe(true);
    t.send({ type: "transcript.edit", segmentId: "g1", text: "  " });
    const seg = t.s.state.segments.find((x) => x.id === "g1")!;
    expect(seg).toMatchObject({ text: "", words: [], edited: true });
    const after = fuse({ strokes: t.s.state.strokes, selections: [], segments: t.s.state.segments, now: t0 + 20000 }, cfg);
    expect(after.intents.some((i) => i.segmentIds.includes("g1"))).toBe(false);
    expect(after.intents.some((i) => i.segmentIds.includes("g2"))).toBe(true);
  });

  it("a pick from a round older than the trimmed list sets underlay.image", () => {
    const t = setup();
    const p = t.s.state.pages[0]!.id;
    for (let i = 1; i <= 5; i++) t.s.record({ v: 1, type: "round.started", round: round(`rd_${i}`, p, i * 1000, [`o${i}a`, `o${i}b`]) });
    expect(trimRounds(t.s.state).some((r) => r.id === "rd_1")).toBe(false);
    t.send({ type: "option.pick", optionId: "o1b" });
    expect(t.s.state.pages[0]!.underlay).toEqual({ optionId: "o1b", opacity: 1, image: "gens/rd_1/o1b.png" });
    const op = t.ops().find((o) => o.type === "option.pick");
    expect(op).toMatchObject({ optionId: "o1b", image: "gens/rd_1/o1b.png" });
    expect(t.changes).toContainEqual({ picked: true });
    // the picked round now rides along in state
    expect(trimRounds(t.s.state).some((r) => r.id === "rd_1")).toBe(true);
    // unknown options are ignored; a client-supplied image is overwritten
    t.send({ type: "option.pick", optionId: "nope" });
    t.send({ type: "option.pick", optionId: "o2a", image: "../../etc/passwd" });
    expect(t.s.state.pages[0]!.underlay?.image).toBe("gens/rd_2/o2a.png");
  });

  it("same option with a new opacity changes opacity only and emits no change", () => {
    const t = setup();
    const p = t.s.state.pages[0]!.id;
    t.s.record({ v: 1, type: "round.started", round: round("rd_1", p, 1000, ["o1"]) });
    t.send({ type: "option.pick", optionId: "o1" });
    const n = t.changes.length;
    t.send({ type: "option.pick", optionId: "o1", opacity: 0.8 });
    expect(t.s.state.pages[0]!.underlay).toEqual({ optionId: "o1", opacity: 0.8, image: "gens/rd_1/o1.png" });
    expect(t.changes.length).toBe(n);
    t.send({ type: "option.pick", optionId: "o1", opacity: 0.8 }); // nothing at all
    expect(t.ops().filter((o) => o.type === "option.pick")).toHaveLength(2);
    t.send({ type: "option.pick", optionId: null });
    expect(t.s.state.pages[0]!.underlay).toBeUndefined();
    expect(t.changes.length).toBe(n + 1);
  });

  it("pageRev moves when a page's ink changes and not for other pages", () => {
    const t = setup();
    const [p1, p2] = addPages(t, 2);
    const r1 = t.s.pageRev(p1!);
    t.send({ type: "stroke.add", stroke: line(0, 0, 10, 10, 1, 2, { id: "x", pageId: p2! }) });
    expect(t.s.pageRev(p1!)).toBe(r1);
    expect(t.s.pageRev(p2!)).toBe(t.s.state.rev);
    const again = new SessionStore(t.store.dataDir).get(t.s.id)! as Session;
    expect(again.pageRev(p2!)).toBe(t.s.pageRev(p2!));
  });

  it("undo survives a server restart (stacks reload from undo.json)", () => {
    const t = setup();
    const p = t.s.state.pages[0]!.id;
    t.send({ type: "stroke.add", stroke: line(0, 0, 10, 10, 1, 2, { id: "u1", pageId: p }) });
    t.send({ type: "stroke.add", stroke: line(0, 0, 20, 20, 1, 2, { id: "u2", pageId: p }) });
    t.send({ type: "stroke.erase", ids: ["u1"] });
    const again = new SessionStore(t.store.dataDir).get(t.s.id)!;
    expect(again.state.strokes.map((x) => x.id)).toEqual(["u2"]);
    again.handle({ v: 1, type: "undo", clientId: "c1" }, "c1"); // undo the erase: u1 back
    expect(again.state.strokes.map((x) => x.id).sort()).toEqual(["u1", "u2"]);
    again.handle({ v: 1, type: "undo", clientId: "c1" }, "c1"); // undo add u2
    expect(again.state.strokes.map((x) => x.id)).toEqual(["u1"]);
    const third = new SessionStore(t.store.dataDir).get(t.s.id)!;
    third.handle({ v: 1, type: "redo", clientId: "c1" }, "c1");
    expect(third.state.strokes.map((x) => x.id).sort()).toEqual(["u1", "u2"]);
  });

  it("undo of an erase on a deleted page does not bring the stroke back", () => {
    const t = setup();
    const [, p2] = addPages(t, 2);
    t.send({ type: "stroke.add", stroke: line(0, 0, 10, 10, 1, 2, { id: "d1", pageId: p2! }) });
    t.send({ type: "stroke.erase", ids: ["d1"] });
    t.send({ type: "page.delete", pageId: p2 });
    t.send({ type: "undo", clientId: "c1" });
    expect(t.s.state.strokes).toEqual([]);
  });
});
