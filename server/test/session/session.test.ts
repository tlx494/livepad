import { readFileSync, appendFileSync } from "node:fs";
import { tempDir } from "../tmp.js";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ClientMessage, ServerMessage } from "../../../shared/src/protocol.js";
import { SessionStore } from "../../src/session/store.js";
import { line } from "../helpers.js";

const tmp = () => tempDir("livepad-");
const m = (o: object) => ({ v: 1, ...o }) as ClientMessage;

function open() {
  const dir = tmp();
  const store = new SessionStore(dir);
  const s = store.create({ title: "Test", project: "market-day" });
  const out: ServerMessage[] = [];
  s.on("broadcast", (msg: ServerMessage) => out.push(msg));
  return { dir, store, s, out };
}

describe("Session", () => {
  it("applies and broadcasts ops with rising revs and the sender id", () => {
    const { s, out } = open();
    s.handle(m({ type: "stroke.add", stroke: line(0, 0, 10, 10, 0, 100, { id: "a" }) }), "c1");
    s.handle(m({ type: "stroke.add", stroke: line(0, 0, 10, 10, 0, 100, { id: "b" }) }), "c2");
    expect(out.map((x) => x.type)).toEqual(["op", "op"]);
    expect(out.map((x) => (x as { rev: number }).rev)).toEqual([1, 2]);
    expect(out.map((x) => (x as { by: string }).by)).toEqual(["c1", "c2"]);
    expect(s.state.strokes.map((x) => x.id)).toEqual(["a", "b"]);
    expect(s.state.rev).toBe(2);
  });

  it("drops duplicate adds by id (client resend after reconnect)", () => {
    const { s, out } = open();
    const st = line(0, 0, 10, 10, 0, 100, { id: "a" });
    s.handle(m({ type: "stroke.add", stroke: st }), "c1");
    s.handle(m({ type: "stroke.erase", ids: ["a"] }), "c1");
    s.handle(m({ type: "stroke.add", stroke: st }), "c1");
    s.handle(m({ type: "page.add", page: { id: "pg_x", aspect: 1 } }), "c1");
    s.handle(m({ type: "page.add", page: { id: "pg_x", aspect: 1 } }), "c1");
    expect(out).toHaveLength(3);
    expect(s.state.strokes).toEqual([]);
  });

  it("keeps a separate undo/redo stack per client", () => {
    const { s } = open();
    s.handle(m({ type: "stroke.add", stroke: line(0, 0, 10, 10, 0, 100, { id: "a" }) }), "phone");
    s.handle(m({ type: "stroke.add", stroke: line(0, 0, 10, 10, 0, 100, { id: "b" }) }), "web");
    s.handle(m({ type: "stroke.add", stroke: line(0, 0, 10, 10, 0, 100, { id: "c" }) }), "phone");
    s.handle(m({ type: "undo", clientId: "phone" }), "phone");
    expect(s.state.strokes.map((x) => x.id)).toEqual(["a", "b"]);
    s.handle(m({ type: "undo", clientId: "phone" }), "phone");
    expect(s.state.strokes.map((x) => x.id)).toEqual(["b"]);
    s.handle(m({ type: "redo", clientId: "phone" }), "phone");
    expect(s.state.strokes.map((x) => x.id).sort()).toEqual(["a", "b"]);
    s.handle(m({ type: "undo", clientId: "web" }), "web");
    expect(s.state.strokes.map((x) => x.id)).toEqual(["a"]);
  });

  it("undo of an erase restores the strokes, broadcast as stroke.add", () => {
    const { s, out } = open();
    s.handle(m({ type: "stroke.add", stroke: line(0, 0, 10, 10, 0, 100, { id: "a" }) }), "c");
    s.handle(m({ type: "stroke.add", stroke: line(0, 0, 10, 10, 0, 100, { id: "b" }) }), "c");
    s.handle(m({ type: "stroke.erase", ids: ["a", "b"] }), "c");
    out.length = 0;
    s.handle(m({ type: "undo", clientId: "c" }), "c");
    expect(out.map((x) => x.type === "op" && x.op.type)).toEqual(["stroke.add", "stroke.add"]);
    expect(s.state.strokes.map((x) => x.id).sort()).toEqual(["a", "b"]);
  });

  it("a new op clears that client's redo stack", () => {
    const { s } = open();
    s.handle(m({ type: "stroke.add", stroke: line(0, 0, 10, 10, 0, 100, { id: "a" }) }), "c");
    s.handle(m({ type: "undo", clientId: "c" }), "c");
    s.handle(m({ type: "stroke.add", stroke: line(0, 0, 10, 10, 0, 100, { id: "b" }) }), "c");
    s.handle(m({ type: "redo", clientId: "c" }), "c");
    expect(s.state.strokes.map((x) => x.id)).toEqual(["b"]);
  });

  it("writes an append-only log; reopening replays to the same state", () => {
    const { dir, s, store } = open();
    s.handle(m({ type: "stroke.add", stroke: line(0, 0, 10, 10, 0, 100, { id: "a" }) }), "c");
    s.handle(m({ type: "page.add", page: { id: "pg_2", aspect: 1.5 } }), "c");
    s.handle(m({ type: "page.select", pageId: "pg_2" }), "c");
    s.record({ v: 1, type: "transcript.final", segment: { id: "seg", text: "hi", words: [], final: true, t0: 1, t1: 2 } });
    s.handle(m({ type: "transcript.edit", segmentId: "seg", text: "hello" }), "c");
    s.handle(m({ type: "mic.state", on: true }), "c"); // transient: not logged
    const log = readFileSync(join(dir, s.id, "events.jsonl"), "utf8").trim().split("\n");
    expect(log).toHaveLength(6); // the edit logs its op and the realigned segment
    const again = new SessionStore(dir).get(s.id)!;
    expect(again.state).toEqual(s.state);
    expect(store.list()[0]!.id).toBe(s.id);
  });

  it("replay skips a torn last line", () => {
    const { dir, s } = open();
    s.handle(m({ type: "stroke.add", stroke: line(0, 0, 10, 10, 0, 100, { id: "a" }) }), "c");
    appendFileSync(join(dir, s.id, "events.jsonl"), '{"v":1,"type":"op","op":{"v":1');
    const again = new SessionStore(dir).get(s.id)!;
    expect(again.state.strokes).toHaveLength(1);
  });

  it("round 6: an undo or another picture ends the examined area", () => {
    const { s } = open();
    const pageId = s.state.currentPageId;
    const examine = (id: string) => s.handle(m({ type: "selection.add", selection: { id, pageId, polygon: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }], t0: 1, t1: 2 } }), "c");
    s.record({ v: 1, type: "round.started", round: { id: "r", pageId, mode: "live", t: 1, options: [{ id: "o", roundId: "r", slot: 0, status: "ready", source: "gen" }] } });
    examine("s1");
    expect(s.state.selections).toHaveLength(1);
    s.handle(m({ type: "option.pick", optionId: "o" }), "c");
    expect(s.state.selections).toHaveLength(0);
    s.handle(m({ type: "stroke.add", stroke: line(0, 0, 10, 10, 0, 100, { id: "a" }) }), "c");
    examine("s2");
    s.handle(m({ type: "undo", clientId: "c" }), "c");
    expect(s.state.selections).toHaveLength(0);
  });

  it("emits scheduler changes: points for strokes, significant for erase/lasso/edit, picked for a pick", () => {
    const { s } = open();
    const ch: object[] = [];
    s.on("change", (c: object) => ch.push(c));
    s.handle(m({ type: "stroke.add", stroke: line(0, 0, 10, 10, 0, 100, { id: "a" }) }), "c");
    s.handle(m({ type: "stroke.erase", ids: ["a"] }), "c");
    s.handle(m({ type: "option.pick", optionId: null }), "c"); // nothing under the page: no-op (v1.1)
    s.record({ v: 1, type: "round.started", round: { id: "r", pageId: s.state.currentPageId, mode: "live", t: 1, options: [{ id: "o", roundId: "r", slot: 0, status: "ready", source: "gen" }] } });
    s.handle(m({ type: "option.pick", optionId: "o" }), "c");
    expect(ch).toEqual([{ points: 11 }, { significant: true }, { picked: true }]);
  });

  it("send emits a send event", () => {
    const { s } = open();
    const sends: unknown[] = [];
    s.on("send", (n: unknown) => sends.push(n));
    s.handle(m({ type: "send", note: "look" }), "c");
    expect(sends).toEqual(["look"]);
  });
});

describe("SessionStore", () => {
  it("lists newest first and creates with a first page", () => {
    const store = new SessionStore(tmp());
    const a = store.create({ title: "A" });
    const b = store.create({ title: "B", project: "website", aspect: 1.5 });
    b.handle(m({ type: "live.set", on: false }), "c");
    expect(store.list().map((x) => x.id)).toEqual([b.id, a.id]);
    expect(b.state.pages[0]!.aspect).toBe(1.5);
    expect(store.list()[0]!.project).toBe("website");
  });
});

describe("transcript edits, typed notes, send", () => {
  it("transcript.edit aligns words, keeps unchanged times and logs the new segment", () => {
    const { s, out, dir } = open();
    s.record({ v: 1, type: "transcript.final", segment: { id: "seg", text: "a big toothy grim", final: true, t0: 1000, t1: 2150, words: [
      { w: "a", t0: 1000, t1: 1250 }, { w: "big", t0: 1300, t1: 1550 }, { w: "toothy", t0: 1600, t1: 1850 }, { w: "grim", t0: 1900, t1: 2150 } ] } });
    s.handle(m({ type: "transcript.edit", segmentId: "seg", text: "a big toothy grin" }), "web");
    const seg = s.state.segments[0]!;
    expect(seg).toMatchObject({ text: "a big toothy grin", edited: true });
    expect(seg.words.map((w) => [w.w, w.t0])).toEqual([["a", 1000], ["big", 1300], ["toothy", 1600], ["grin", 1900]]);
    expect(out.map((x) => x.type)).toEqual(["transcript.final", "op", "transcript.final"]);
    expect(new SessionStore(dir).get(s.id)!.state.segments[0]).toEqual(seg);
  });

  it("note.add makes a typed final segment at the time typing started, once", () => {
    const { s } = open();
    const ch: object[] = [];
    s.on("change", (c: object) => ch.push(c));
    s.handle(m({ type: "note.add", id: "note_1", text: "three teeth only", t: 5000 }), "phone");
    s.handle(m({ type: "note.add", id: "note_1", text: "three teeth only", t: 5000 }), "phone");
    expect(s.state.segments).toEqual([
      { id: "note_1", pageId: s.state.currentPageId, text: "three teeth only", final: true, src: "typed", t0: 5000, t1: 5000, words: [
        { w: "three", t0: 5000, t1: 5000 }, { w: "teeth", t0: 5000, t1: 5000 }, { w: "only", t0: 5000, t1: 5000 } ] },
    ]);
    expect(ch).toEqual([{ words: 3, utteranceEnded: true }]);
  });

  it("transcript.add keeps a line the client made itself, once, also after an edit and a restart", () => {
    const { s, dir } = open();
    const ch: object[] = [];
    s.on("change", (c: object) => ch.push(c));
    const segment = { id: "segp_1", text: "a red door", final: true, src: "stt" as const, t0: 100, t1: 900, words: [
      { w: "a", t0: 100, t1: 200 }, { w: "red", t0: 250, t1: 500 }, { w: "door", t0: 550, t1: 900 } ] };
    const add = m({ type: "transcript.add", segment });
    s.handle(add, "phone");
    s.handle(add, "phone");
    expect(s.state.segments).toEqual([{ ...segment, pageId: s.state.currentPageId }]);
    expect(ch).toEqual([{ words: 3, utteranceEnded: true }]);
    s.handle(m({ type: "transcript.edit", segmentId: "segp_1", text: "a red floor" }), "web");
    s.handle(add, "phone");
    expect(s.state.segments.map((x) => x.text)).toEqual(["a red floor"]);
    const again = new SessionStore(dir).get(s.id)!;
    again.handle(add, "phone");
    expect(again.state.segments.map((x) => x.text)).toEqual(["a red floor"]);
  });

  it("transcript.add of a blank line adds nothing", () => {
    const { s } = open();
    s.handle(m({ type: "transcript.add", segment: { id: "segp_2", text: " ", final: true, t0: 1, t1: 1, words: [] } }), "phone");
    expect(s.state.segments).toEqual([]);
  });

  it("send sets claude.state = sent", () => {
    const { s } = open();
    s.handle(m({ type: "send" }), "phone");
    expect(s.state.claude?.state).toBe("sent");
  });
});
