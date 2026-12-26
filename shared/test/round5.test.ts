// Round 5: sliders, placed pictures, ink layers, pages. Kotlin's Round5ReducerTest has the same cases.
import { describe, expect, it } from "vitest";
import { applyServerMessage, pageContent } from "../src/reduce.js";
import { aiPageKey, layerForPick, newestLayer, oldLayerIds, opTargets, pageHasContent, pageLayers, shownImages, shownInk, strokesForAi } from "../src/layers.js";
import { newSessionState, type PlacedImage, type ServerMessage, type SessionState, type Steer, type Stroke } from "../src/protocol.js";
import { parseClientMessage } from "../src/validate.js";

const P = "pg_1";
const op = (s: SessionState, o: object): SessionState => applyServerMessage(s, { v: 1, type: "op", op: { v: 1, ...o }, rev: s.rev + 1, by: "c" } as ServerMessage);
const stroke = (id: string, t: number, pageId = P): Stroke => ({ id, pageId, tool: "pen", color: "#000000", width: 2, points: [{ x: 1, y: 1, p: 0.5, t }] });
const image = (id: string, z = 1): PlacedImage => ({ id, pageId: P, image: `refs/${id}.png`, x: 1, y: 2, w: 3, h: 4, rot: 0, z, t: 1 });
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);
const fresh = () => newSessionState("ses", "T", { id: P, aspect: 1 });
const pick = (s: SessionState, optionId: string, t: number) => op(s, { type: "option.pick", optionId, pageId: P, layer: layerForPick(s, P, `rd_${optionId}`, t) });

/** a (t 10) is in the picture of the round at 20; b (t 25) was drawn after that round; c (t 40) after the pick */
function picked(): SessionState {
  let s = op(op(fresh(), { type: "stroke.add", stroke: stroke("a", 10) }), { type: "stroke.add", stroke: stroke("b", 25) });
  s = pick(s, "o1", 20);
  return op(s, { type: "stroke.add", stroke: stroke("c", 40) });
}

describe("ink layers", () => {
  it("a page has one layer before any pick, and everything is for the AI", () => {
    const s = op(fresh(), { type: "stroke.add", stroke: stroke("a", 10) });
    expect(pageLayers(s, P)).toEqual([{ id: "ly_1_1", pageId: P, n: 1, t0: 0 }]);
    expect(ids(strokesForAi(s, P))).toEqual(["a"]);
  });
  it("a pick closes the layer; ink the picture does not hold moves into the new one", () => {
    const s = picked();
    expect(pageLayers(s, P).map((l) => [l.id, l.t0, l.t1, l.roundId])).toEqual([["ly_1_1", 0, 20, undefined], ["ly_1_2", 20, undefined, "rd_o1"]]);
    expect(ids(shownInk(s, P).old)).toEqual(["a"]);
    expect(ids(strokesForAi(s, P))).toEqual(["b", "c"]);
    expect(s.pages[0]!.underlay?.opacity).toBe(1);
  });
  it("the server's layer lands on a line the client already has", () => {
    let s = picked();
    s = op(s, { type: "stroke.add", stroke: { ...stroke("c", 40), layerId: "ly_1_2" } });
    expect(s.strokes.filter((x) => x.id === "c")).toHaveLength(1);
    expect(s.strokes.find((x) => x.id === "c")!.layerId).toBe("ly_1_2");
  });
  it("nothing is old once the pick is cleared or the picture is switched off", () => {
    const off = op(picked(), { type: "layer.show", pageId: P, ids: ["picture"], on: false });
    expect(off.pages[0]!.underlay?.hidden).toBe(true);
    expect([...oldLayerIds(off, P)]).toEqual([]);
    expect(ids(strokesForAi(off, P))).toEqual(["a", "b", "c"]);
    const none = op(picked(), { type: "option.pick", optionId: null, pageId: P });
    expect(ids(strokesForAi(none, P))).toEqual(["a", "b", "c"]);
  });
  it("layer.show hides old ink without changing what the AI gets; hiding new ink does", () => {
    const s = picked();
    const key = aiPageKey(s, P);
    const a = op(s, { type: "layer.show", pageId: P, ids: ["ly_1_1"], on: false });
    expect(shownInk(a, P).old).toEqual([]);
    expect(aiPageKey(a, P)).toBe(key);
    const back = op(a, { type: "layer.show", pageId: P, ids: ["ly_1_1"], on: true });
    expect(pageLayers(back, P)[0]).not.toHaveProperty("hidden");
    const b = op(back, { type: "layer.show", pageId: P, ids: ["ly_1_2"], on: false });
    expect(aiPageKey(b, P)).not.toBe(key);
    expect(strokesForAi(b, P)).toEqual([]);
  });
  it("layer.merge makes old ink new; layer.restore takes it back", () => {
    const s = picked();
    const layer = pageLayers(s, P)[0]!;
    const m = op(s, { type: "layer.merge", pageId: P, id: "ly_1_1" });
    expect(ids(strokesForAi(m, P))).toEqual(["a", "b", "c"]);
    expect(pageLayers(m, P)).toHaveLength(1);
    expect(layerForPick(m, P, "r", 50).n).toBe(3);
    const r = op(m, { type: "layer.restore", layer, ids: ["a"] });
    expect(ids(shownInk(r, P).old)).toEqual(["a"]);
    expect(ids(pageLayers(r, P))).toEqual(["ly_1_1", "ly_1_2"]);
  });
  it("layer.delete takes an old layer and its ink; the newest stays, empty", () => {
    const d = op(picked(), { type: "layer.delete", pageId: P, id: "ly_1_1" });
    expect(ids(d.strokes)).toEqual(["b", "c"]);
    expect(ids(pageLayers(d, P))).toEqual(["ly_1_2"]);
    const e = op(d, { type: "layer.delete", pageId: P, id: "ly_1_2" });
    expect(e.strokes).toEqual([]);
    expect(newestLayer(e, P).id).toBe("ly_1_2");
  });
  it("picking the same option again opens no layer (the op carries none)", () => {
    const s = op(picked(), { type: "option.pick", optionId: "o1", opacity: 0.4, pageId: P });
    expect(pageLayers(s, P)).toHaveLength(2);
    expect(s.pages[0]!.underlay).toMatchObject({ optionId: "o1", opacity: 0.4 });
  });
});

describe("placed pictures", () => {
  it("add once, change, order, hide, remove", () => {
    let s = op(op(fresh(), { type: "image.add", image: image("im_2", 2) }), { type: "image.add", image: image("im_1", 1) });
    s = op(s, { type: "image.add", image: image("im_1", 9) });
    expect(ids(shownImages(s, P))).toEqual(["im_1", "im_2"]);
    s = op(s, { type: "image.update", id: "im_1", x: 50, z: 5 });
    expect(shownImages(s, P).map((i) => [i.id, i.x, i.y])).toEqual([["im_2", 1, 2], ["im_1", 50, 2]]);
    s = op(s, { type: "layer.show", pageId: P, ids: ["im_2"], on: false });
    expect(ids(shownImages(s, P))).toEqual(["im_1"]);
    s = op(s, { type: "image.remove", id: "im_1" });
    expect(ids(s.images!)).toEqual(["im_2"]);
    expect(pageHasContent(s, P)).toBe(true);
    expect(pageHasContent(fresh(), P)).toBe(false);
  });
  it("not onto a page that is not there", () => {
    expect(op(fresh(), { type: "image.add", image: { ...image("im_1"), pageId: "pg_x" } }).images).toBeUndefined();
  });
  it.each(["/etc/passwd", "../x.png", "refs/../../x", ""])("a path outside the session is refused: %s", (path) => {
    expect(parseClientMessage({ v: 1, type: "image.add", image: { ...image("im_1"), image: path } }).ok).toBe(false);
  });
});

describe("sliders", () => {
  const steer: Steer = {
    pageId: P,
    change: { value: 80, locked: false, auto: 90 },
    sliders: [
      { id: "sl_1", low: "a", high: "b", value: 40, read: 40, touched: false, locked: false },
      { id: "sl_2", low: "c", high: "d", value: 60, read: 50, touched: true, locked: true },
    ],
    menu: [{ id: "sl_3", low: "e", high: "f" }],
  };
  const base = () => applyServerMessage(fresh(), { v: 1, type: "steer", steer: structuredClone(steer) });
  const of = (s: SessionState) => s.steers![0]!;
  it("set, reset and lock", () => {
    let s = op(base(), { type: "steer.set", pageId: P, slider: { id: "sl_1", value: 90 } });
    expect(of(s).sliders[0]).toMatchObject({ value: 90, touched: true });
    s = op(s, { type: "steer.reset", pageId: P, id: "sl_1" });
    expect(of(s).sliders[0]).toMatchObject({ value: 40, touched: false });
    s = op(op(s, { type: "steer.set", pageId: P, change: 10 }), { type: "steer.lock", pageId: P, id: "change", locked: true });
    expect(of(s).change).toEqual({ value: 10, locked: true, auto: 90 });
    s = op(s, { type: "steer.reset", pageId: P, id: "change" });
    expect(of(s).change.value).toBe(90);
  });
  it("use and remove swap with the menu; a locked slider stays", () => {
    let s = op(base(), { type: "steer.use", pageId: P, menuId: "sl_3", replace: "sl_2" });
    expect(ids(of(s).sliders)).toEqual(["sl_1", "sl_2"]);
    s = op(s, { type: "steer.use", pageId: P, menuId: "sl_3", replace: "sl_1" });
    expect([ids(of(s).sliders), ids(of(s).menu)]).toEqual([["sl_3", "sl_2"], ["sl_1"]]);
    s = op(s, { type: "steer.use", pageId: P, menuId: "sl_1" });
    expect(ids(of(s).sliders)).toEqual(["sl_3", "sl_2", "sl_1"]);
    s = op(op(s, { type: "steer.remove", pageId: P, id: "sl_3" }), { type: "steer.remove", pageId: P, id: "sl_2" });
    expect([ids(of(s).sliders), ids(of(s).menu)]).toEqual([["sl_2", "sl_1"], ["sl_3"]]);
  });
  it("how much to change can be set before the AI has looked", () => {
    expect(of(op(fresh(), { type: "steer.set", pageId: P, change: 20 })).change).toEqual({ value: 20, locked: false, auto: 50 });
  });
  it("needs exactly one of change and slider, and whole numbers 0 to 100", () => {
    const m = { v: 1, type: "steer.set", pageId: P };
    for (const bad of [{}, { change: 1, slider: { id: "a", value: 1 } }, { change: 101 }, { change: 1.5 }]) expect(parseClientMessage({ ...m, ...bad }).ok).toBe(false);
  });
});

describe("pages", () => {
  const two = () => {
    let s = op(picked(), { type: "image.add", image: image("im_1") });
    s = op(s, { type: "steer.set", pageId: P, change: 20 });
    return op(s, { type: "page.add", page: { id: "pg_2", aspect: 1 } });
  };
  it("delete takes what is on the page, restore brings it back in its place", () => {
    const s = two();
    const before = structuredClone(s);
    const content = structuredClone(pageContent(s, P)!);
    const d = op(s, { type: "page.delete", pageId: P });
    expect([d.strokes, d.images, d.layers, d.steers]).toEqual([[], [], [], []]);
    expect(op(structuredClone(d), { type: "page.restore", pageId: P }).pages).toHaveLength(1);
    const r = op(d, { type: "page.restore", pageId: P, content });
    expect([r.pages, r.strokes, r.images, r.layers, r.steers]).toEqual([before.pages, before.strokes, before.images, before.layers, before.steers]);
  });
  it("move", () => {
    const s = op(two(), { type: "page.add", page: { id: "pg_3", aspect: 1 } });
    expect(ids(op(s, { type: "page.move", pageId: P, index: 1 }).pages)).toEqual(["pg_2", P, "pg_3"]);
    expect(ids(op(s, { type: "page.move", pageId: P, index: 99 }).pages)).toEqual(["pg_2", "pg_3", P]);
  });
});

it("opTargets: what the newest change wins on", () => {
  expect(opTargets({ v: 1, type: "session.update", title: "x", project: "" })).toEqual(["title", "project"]);
  expect(opTargets({ v: 1, type: "option.pick", optionId: null }, P)).toEqual([`pick:${P}`]);
  expect(opTargets({ v: 1, type: "stroke.erase", ids: ["a"] })).toEqual([]);
});
