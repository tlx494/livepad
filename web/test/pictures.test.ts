import { describe, expect, it } from "vitest";
import type { PlacedImage } from "../../shared/src/protocol.js";
import { changes, droppedUrl, firstPlace, firstSize, inPicture, move, pictureAt, resize, rotate, stepZ, topZ } from "../src/logic/pictures.js";

const im = (o: Partial<PlacedImage> = {}): PlacedImage => ({ id: "a", pageId: "pg_1", image: "refs/a.png", x: 500, y: 500, w: 200, h: 100, rot: 0, z: 0, t: 0, ...o });
const near = (a: number, b: number) => expect(a).toBeCloseTo(b, 0);

describe("a picture put on the page", () => {
  it("keeps its proportions and takes half the page, or most of it for a design made from it", () => {
    expect(firstSize({ width: 2000, height: 1000 }, 1000)).toEqual({ w: 500, h: 250 });
    expect(firstSize({ width: 100, height: 400 }, 1000)).toEqual({ w: 125, h: 500 });
    expect(firstSize({ width: 1000, height: 1000 }, 1000, true)).toEqual({ w: 920, h: 920 });
  });
  it("lands where it was let go, several in steps, never off the page", () => {
    expect(firstPlace({ x: 100, y: 200 }, 0, 1000)).toEqual({ x: 100, y: 200 });
    expect(firstPlace({ x: 100, y: 200 }, 2, 1000)).toEqual({ x: 172, y: 272 });
    expect(firstPlace({ x: -50, y: 4000 }, 0, 1000)).toEqual({ x: 0, y: 1000 });
    expect(firstPlace(undefined, 0, 1200)).toEqual({ x: 500, y: 600 });
  });
});

describe("a picture in hand", () => {
  it("is found under the pointer, the top one first, turned ones too", () => {
    expect(pictureAt([im(), im({ id: "b" })], { x: 590, y: 540 })?.id).toBe("b");
    expect(pictureAt([im()], { x: 590, y: 590 })).toBeUndefined();
    expect(pictureAt([im({ rot: 90 })], { x: 540, y: 590 })?.id).toBe("a");
  });
  it("resizes from a corner with the opposite corner fixed and the proportions kept", () => {
    const r = resize(im(), "se", { x: 800, y: 650 });
    expect([r.w, r.h]).toEqual([400, 200]);
    expect([r.x - r.w / 2, r.y - r.h / 2]).toEqual([400, 450]);
    const l = resize(im(), "nw", { x: 500, y: 500 });
    expect([l.w, l.h, l.x + l.w / 2, l.y + l.h / 2]).toEqual([100, 50, 600, 550]);
  });
  it("resizes a turned one with its far corner still", () => {
    const from = im({ rot: 30 });
    const r = resize(from, "se", { x: 900, y: 900 });
    const corner = (p: PlacedImage) => ({ x: p.x - (Math.cos(Math.PI / 6) * p.w) / 2 + (Math.sin(Math.PI / 6) * p.h) / 2, y: p.y - (Math.sin(Math.PI / 6) * p.w) / 2 - (Math.cos(Math.PI / 6) * p.h) / 2 });
    near(corner(r).x, corner(from).x);
    near(corner(r).y, corner(from).y);
    near(r.w / r.h, 2);
  });
  it("never gets smaller than can be held, or flips", () => {
    const r = resize(im(), "se", { x: 0, y: 0 });
    expect([r.w, r.h]).toEqual([48, 24]);
  });
  it("turns to the pointer, catches on quarter turns, and steps by 15 degrees", () => {
    expect(rotate(im(), { x: 500, y: 100 }).rot).toBe(0);
    expect(rotate(im(), { x: 900, y: 510 }).rot).toBe(90);
    near(rotate(im(), { x: 900, y: 100 }).rot, 45);
    expect(rotate(im(), { x: 880, y: 100 }, true).rot).toBe(45);
    near(rotate(im(), { x: 100, y: 100 }).rot, 315);
  });
  it("sees a page point in its own turned frame", () => {
    const p = inPicture(im({ rot: 90 }), { x: 500, y: 600 });
    near(p.x, 100);
    near(p.y, 0);
  });
  it("sends only what changed", () => {
    expect(changes(im(), move(im(), 10, 0))).toEqual({ x: 510 });
    expect(changes(im(), im())).toBeNull();
  });
});

describe("forward and back", () => {
  const list = [im({ id: "a", z: 0 }), im({ id: "b", z: 1 }), im({ id: "c", z: 2 })];
  const after = (l: PlacedImage[], c: { id: string; z: number }[]) => l.map((i) => ({ ...i, z: c.find((x) => x.id === i.id)?.z ?? i.z })).sort((x, y) => x.z - y.z).map((x) => x.id);
  it("moves one step past the neighbour, in whole numbers", () => {
    expect(after(list, stepZ(list, "a", 1))).toEqual(["b", "a", "c"]);
    expect(after(list, stepZ(list, "c", -1))).toEqual(["a", "c", "b"]);
    expect(after(list, stepZ(list, "b", 1))).toEqual(["a", "c", "b"]);
    for (const c of stepZ(list, "a", 1)) expect(Number.isInteger(c.z)).toBe(true);
  });
  it("does nothing at the end", () => {
    expect(stepZ(list, "c", 1)).toEqual([]);
    expect(stepZ(list, "a", -1)).toEqual([]);
  });
  it("is one change where there is room", () => {
    expect(stepZ(list, "b", 1)).toEqual([{ id: "b", z: 3 }]);
  });
  it("a new one goes on top", () => {
    expect(topZ(list)).toBe(3);
    expect(topZ([])).toBe(0);
  });
});

describe("a picture dragged from another web page", () => {
  const data = (d: Record<string, string>) => (t: string) => d[t] ?? "";
  it("is the picture, not the link round it", () => {
    expect(droppedUrl(data({ "text/html": '<a href="https://x.example/page"><img alt="" src="https://x.example/a.jpg?w=1&amp;h=2"></a>', "text/uri-list": "https://x.example/page" }))).toBe("https://x.example/a.jpg?w=1&h=2");
  });
  it("takes an address that names a picture, and no other", () => {
    expect(droppedUrl(data({ "text/uri-list": "# note\r\nhttps://x.example/cat.PNG" }))).toBe("https://x.example/cat.PNG");
    expect(droppedUrl(data({ "text/uri-list": "https://x.example/page" }))).toBeNull();
    expect(droppedUrl(data({ "text/html": '<img src="file:///etc/x.png">' }))).toBeNull();
  });
});
