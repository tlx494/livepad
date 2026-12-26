// Round 5: ink layers, placed pictures, sliders and pages on the server: ops, undo, restarts, old logs.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pageLayers, shownInk, strokesForAi } from "../../../shared/src/layers.js";
import type { ClientMessage, PlacedImage, Round, ServerMessage, Steer } from "../../../shared/src/protocol.js";
import { applyServerMessage } from "../../../shared/src/reduce.js";
import type { Session } from "../../src/session/session.js";
import { SessionStore } from "../../src/session/store.js";
import { line } from "../helpers.js";
import { tempDir } from "../tmp.js";

function setup() {
  const store = new SessionStore(tempDir("lp-r5-"));
  const s = store.create({ title: "Test" });
  const p = s.state.pages[0]!.id;
  mkdirSync(join(s.dir, "refs"), { recursive: true });
  writeFileSync(join(s.dir, "refs", "im_a.png"), "x");
  const out: ServerMessage[] = [];
  const changes: object[] = [];
  const steered: string[] = [];
  // a second client that only hears the broadcasts: it must always end up with the server's state
  let mirror = structuredClone(s.state);
  s.on("broadcast", (m: ServerMessage) => {
    out.push(m);
    mirror = applyServerMessage(mirror, structuredClone(m));
  });
  s.on("change", (c: object) => changes.push(c));
  s.on("steer", (op: ClientMessage) => steered.push(op.type));
  const send = (m: object) => {
    s.handle({ v: 1, ...m } as ClientMessage, "c1");
    expect(mirror.pages).toEqual(s.state.pages);
    expect(mirror.strokes).toEqual(s.state.strokes);
    expect(mirror.layers).toEqual(s.state.layers);
    expect(mirror.images).toEqual(s.state.images);
    expect(mirror.steers).toEqual(s.state.steers);
  };
  const ink = (id: string, t: number, pageId = p) => send({ type: "stroke.add", stroke: line(0, 0, 50, 50, t - 5, t, { id, pageId }) });
  const addRound = (id: string, t: number, pageId = p) => {
    const r: Round = { id, pageId, mode: "live", t, options: [{ id: `o_${id}`, roundId: id, slot: 0, status: "ready", image: `gens/${id}/o.png`, source: "gen" }] };
    s.record({ v: 1, type: "round.started", round: r });
  };
  const again = () => new SessionStore(store.dataDir).get(s.id)!;
  return { store, s, p, out, changes, steered, send, ink, addRound, again };
}
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);
const ai = (s: Session, p: string) => ids(strokesForAi(s.state, p));
const image = (p: string, id = "im_1"): PlacedImage => ({ id, pageId: p, image: "refs/im_a.png", x: 500, y: 500, w: 100, h: 100, rot: 0, z: 1, t: 1 });

/** a is in the picture of round r1 (t 100); b was drawn after that round began; c after the pick */
function picked() {
  const t = setup();
  t.ink("a", 50);
  t.addRound("r1", 100);
  t.ink("b", 150);
  t.send({ type: "option.pick", optionId: "o_r1" });
  t.ink("c", 200);
  return t;
}

describe("ink layers", () => {
  it("a pick opens a layer and says so; a new strength, the same option and clearing open none", () => {
    const t = picked();
    const op = t.out.find((m) => m.type === "op" && m.op.type === "option.pick");
    expect(op).toMatchObject({ op: { opacity: 1, pageId: t.p, layer: { n: 2, t0: 100, roundId: "r1" } } });
    expect(ids(shownInk(t.s.state, t.p).old)).toEqual(["a"]);
    expect(ai(t.s, t.p)).toEqual(["b", "c"]);
    t.send({ type: "option.pick", optionId: "o_r1", opacity: 0.5 });
    t.send({ type: "option.pick", optionId: "o_r1" });
    t.send({ type: "option.pick", optionId: null });
    expect(pageLayers(t.s.state, t.p)).toHaveLength(2);
    expect(ai(t.s, t.p)).toEqual(["a", "b", "c"]);
  });

  it("a line that arrives late goes into the newest layer, whatever it says: the picture does not have it", () => {
    const t = picked();
    t.send({ type: "stroke.add", stroke: { ...line(0, 0, 5, 5, 10, 20, { id: "late", pageId: t.p }), layerId: pageLayers(t.s.state, t.p)[0]!.id } });
    expect(ai(t.s, t.p)).toContain("late");
  });

  it("hiding old ink starts nothing; hiding new ink or the picture does; undo brings it back", () => {
    const t = picked();
    const [old, top] = ids(pageLayers(t.s.state, t.p));
    t.changes.length = 0;
    t.send({ type: "layer.show", pageId: t.p, ids: [old], on: false });
    expect(t.changes).toEqual([]);
    expect(shownInk(t.s.state, t.p).old).toEqual([]);
    t.send({ type: "undo", clientId: "c1" });
    expect(ids(shownInk(t.s.state, t.p).old)).toEqual(["a"]);
    expect(t.changes).toEqual([]);
    t.send({ type: "layer.show", pageId: t.p, ids: [top], on: false });
    expect(t.changes).toHaveLength(1);
    t.send({ type: "layer.show", pageId: t.p, ids: ["picture"], on: false });
    expect(t.changes).toHaveLength(2);
    expect(t.s.state.pages[0]!.underlay!.hidden).toBe(true);
  });

  it("drawing into hidden new ink shows it; picking the hidden picture again shows that", () => {
    const t = picked();
    const top = pageLayers(t.s.state, t.p).at(-1)!.id;
    t.send({ type: "layer.show", pageId: t.p, ids: [top, "picture"], on: false });
    t.ink("d", 300);
    expect(pageLayers(t.s.state, t.p).at(-1)!.hidden).toBeUndefined();
    t.send({ type: "option.pick", optionId: "o_r1" });
    expect(t.s.state.pages[0]!.underlay!.hidden).toBeUndefined();
    expect(ai(t.s, t.p)).toEqual(["b", "c", "d"]);
  });

  it("merge and delete, undone and redone, also across a restart", () => {
    const t = picked();
    const before = structuredClone({ strokes: t.s.state.strokes, layers: t.s.state.layers });
    const now = (s: Session) => ({ strokes: [...s.state.strokes].sort((a, b) => a.id.localeCompare(b.id)), layers: pageLayers(s.state, t.p) });
    const old = pageLayers(t.s.state, t.p)[0]!.id;
    t.send({ type: "layer.merge", pageId: t.p, id: old });
    expect(ai(t.s, t.p)).toEqual(["a", "b", "c"]);
    t.send({ type: "undo", clientId: "c1" });
    expect(now(t.s)).toEqual(before);
    t.send({ type: "layer.delete", pageId: t.p, id: old });
    expect(ids(t.s.state.strokes)).toEqual(["b", "c"]);
    const s2 = t.again();
    s2.handle({ v: 1, type: "undo", clientId: "c1" }, "c1");
    expect(now(s2)).toEqual(before);
    s2.handle({ v: 1, type: "redo", clientId: "c1" }, "c1");
    expect(ids(s2.state.strokes)).toEqual(["b", "c"]);
  });

  it("a line undone and redone across a pick keeps the layer the pick moved it to", () => {
    const t = setup();
    t.ink("a", 50);
    t.addRound("r1", 100);
    t.ink("b", 150);
    t.send({ type: "option.pick", optionId: "o_r1" });
    t.send({ type: "undo", clientId: "c1" });
    t.send({ type: "redo", clientId: "c1" });
    expect(ai(t.s, t.p)).toEqual(["b"]);
  });

  it("a log from before layers gets them from its picks, the same after every restart", () => {
    const t = setup();
    const L = (o: object) => appendFileSync(t.s.logPath, `${JSON.stringify(o)}\n`);
    const op = (o: object) => L({ v: 1, type: "op", op: { v: 1, ...o }, rev: 1, by: "c1" });
    const r = (id: string, at: number) => L({ v: 1, type: "round.started", round: { id, pageId: t.p, mode: "live", t: at, options: [{ id: `o_${id}`, roundId: id, slot: 0, status: "ready", source: "gen" }] } });
    const st = (id: string, at: number) => op({ type: "stroke.add", stroke: line(0, 0, 9, 9, at - 5, at, { id, pageId: t.p }) });
    st("a", 50);
    r("r1", 100);
    op({ type: "option.pick", optionId: "o_r1", opacity: 0.5 });
    op({ type: "option.pick", optionId: "o_r1", opacity: 0.7 });
    st("b", 200);
    r("r2", 300);
    op({ type: "option.pick", optionId: "o_r2", opacity: 0.5 });
    st("c", 400);
    op({ type: "stroke.erase", ids: ["a"] });
    st("a", 50); // an undo brought it back
    const s1 = t.again();
    expect(pageLayers(s1.state, t.p).map((l) => [l.n, l.t0, l.t1, l.roundId])).toEqual([[1, 0, 100, undefined], [2, 100, 300, "r1"], [3, 300, undefined, "r2"]]);
    expect(ai(s1, t.p)).toEqual(["c"]);
    expect(ids(shownInk(s1.state, t.p).old)).toEqual(["b", "a"]);
    expect(t.again().state).toEqual(s1.state);
  });
});

describe("placed pictures", () => {
  it("add, change and remove are undo steps, and survive a restart", () => {
    const t = setup();
    t.send({ type: "image.add", image: image(t.p) });
    t.send({ type: "image.update", id: "im_1", x: 700, rot: 45 });
    t.send({ type: "image.update", id: "im_1", x: 700 }); // no change: no step
    t.send({ type: "image.remove", id: "im_1" });
    expect(t.changes).toHaveLength(3);
    const undo = () => t.send({ type: "undo", clientId: "c1" });
    const at = () => t.s.state.images!.map((i) => [i.x, i.rot]);
    undo();
    expect(at()).toEqual([[700, 45]]);
    undo();
    expect(at()).toEqual([[500, 0]]);
    undo();
    expect(at()).toEqual([]);
    for (let i = 0; i < 2; i++) t.send({ type: "redo", clientId: "c1" });
    expect(at()).toEqual([[700, 45]]);
    expect(t.again().state.images).toEqual(t.s.state.images);
  });
  it("clearing a page takes its ink and its pictures in one undo step, also across a restart", () => {
    const t = setup();
    t.ink("a", 50);
    t.send({ type: "image.add", image: image(t.p) });
    t.send({ type: "stroke.erase", ids: ["a"], images: ["im_1", "im_none"] });
    expect([t.s.state.strokes, t.s.state.images]).toEqual([[], []]);
    const s2 = t.again();
    s2.handle({ v: 1, type: "undo", clientId: "c1" }, "c1");
    expect([ids(s2.state.strokes), ids(s2.state.images!)]).toEqual([["a"], ["im_1"]]);
    s2.handle({ v: 1, type: "redo", clientId: "c1" }, "c1");
    expect([s2.state.strokes, s2.state.images]).toEqual([[], []]);
    t.send({ type: "undo", clientId: "c1" });
    t.send({ type: "stroke.erase", ids: [], images: ["im_1"] }); // a page with only a picture
    expect(t.s.state.images).toEqual([]);
  });
  it("needs the file and the page", () => {
    const t = setup();
    t.send({ type: "image.add", image: { ...image(t.p), image: "refs/none.png" } });
    t.send({ type: "image.add", image: { ...image(t.p), image: "events.jsonl" } });
    t.send({ type: "image.add", image: image("pg_none") });
    expect(t.s.state.images ?? []).toEqual([]);
  });
});

describe("sliders", () => {
  const steer = (pageId: string): Steer => ({ pageId, change: { value: 80, locked: false, auto: 80 }, sliders: [{ id: "sl_1", low: "calm", high: "tense", value: 30, read: 30, touched: false, locked: false }], menu: [], reading: true });
  it("ops are applied, logged, broadcast, then handed to the live engine; nothing changes = nothing sent", () => {
    const t = setup();
    t.s.record({ v: 1, type: "steer", steer: steer(t.p) });
    t.send({ type: "steer.set", pageId: t.p, slider: { id: "sl_1", value: 70 } });
    t.send({ type: "steer.set", pageId: t.p, slider: { id: "sl_1", value: 70 } });
    t.send({ type: "steer.set", pageId: t.p, slider: { id: "sl_none", value: 70 } });
    t.send({ type: "steer.lock", pageId: t.p, id: "sl_1", locked: true });
    t.send({ type: "steer.custom", pageId: t.p, id: "sl_9", text: "like a poster" });
    t.send({ type: "steer.custom", pageId: "pg_none", id: "sl_9", text: "x" });
    expect(t.steered).toEqual(["steer.set", "steer.lock", "steer.custom"]);
    expect(t.changes).toEqual([]);
    const back = t.again().state.steers![0]!;
    expect(back.sliders[0]).toMatchObject({ value: 70, touched: true, locked: true });
    expect(back.reading).toBeUndefined();
  });
});

describe("pages", () => {
  it("restore puts a page back in its place with everything on it, also after a restart", () => {
    const t = picked();
    t.send({ type: "image.add", image: image(t.p) });
    t.send({ type: "steer.set", pageId: t.p, change: 10 });
    t.send({ type: "page.add", page: { id: "pg_2", aspect: 1 } });
    const { pages, strokes, layers, images, steers } = structuredClone(t.s.state);
    t.send({ type: "page.delete", pageId: t.p });
    expect(t.s.state.strokes).toEqual([]);
    const s2 = t.again();
    s2.handle({ v: 1, type: "page.restore", pageId: t.p }, "c1");
    expect({ pages: s2.state.pages, strokes: s2.state.strokes, layers: s2.state.layers, images: s2.state.images, steers: s2.state.steers }).toEqual({ pages, strokes, layers, images, steers });
  });
  it("duplicate has its own ids and the same look; changing the copy leaves the first alone", () => {
    const t = picked();
    t.send({ type: "image.add", image: image(t.p) });
    t.send({ type: "page.add", page: { id: "pg_2", aspect: 1 } });
    t.send({ type: "page.duplicate", pageId: t.p, newId: "pg_copy" });
    t.send({ type: "page.duplicate", pageId: t.p, newId: "pg_copy" });
    expect(ids(t.s.state.pages)).toEqual([t.p, "pg_copy", "pg_2"]);
    const a = shownInk(t.s.state, t.p);
    const b = shownInk(t.s.state, "pg_copy");
    expect([b.old.length, b.fresh.length]).toEqual([a.old.length, a.fresh.length]);
    expect(new Set(ids(t.s.state.strokes)).size).toBe(6);
    t.send({ type: "layer.delete", pageId: "pg_copy", id: pageLayers(t.s.state, "pg_copy")[0]!.id });
    expect(ids(shownInk(t.s.state, t.p).old)).toEqual(["a"]);
    expect(t.again().state.pages).toEqual(t.s.state.pages);
  });
  it("move, once", () => {
    const t = setup();
    t.send({ type: "page.add", page: { id: "pg_2", aspect: 1 } });
    t.send({ type: "page.move", pageId: t.p, index: 5 });
    const n = t.out.length;
    t.send({ type: "page.move", pageId: t.p, index: 1 });
    expect([ids(t.s.state.pages), t.out.length]).toEqual([["pg_2", t.p], n]);
  });
});

it("the log holds one line per change and replays to the same state", () => {
  const t = picked();
  expect(readFileSync(t.s.logPath, "utf8").trim().split("\n")).toHaveLength(t.s.state.rev);
  const { state } = t.again();
  expect(state).toEqual(t.s.state);
});
