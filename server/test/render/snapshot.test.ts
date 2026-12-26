import { createCanvas, loadImage } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { pageSize, renderMask, renderPage, stubVariant } from "../../src/render/snapshot.js";
import { line } from "../helpers.js";

async function pixels(png: Buffer) {
  const img = await loadImage(png);
  const c = createCanvas(img.width, img.height);
  const x = c.getContext("2d");
  x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, img.width, img.height);
  return {
    w: img.width,
    h: img.height,
    at: (px: number, py: number) => Array.from(d.data.slice((py * img.width + px) * 4, (py * img.width + px) * 4 + 4)),
  };
}

async function solid(w: number, h: number, color: string) {
  const c = createCanvas(w, h);
  const x = c.getContext("2d");
  x.fillStyle = color;
  x.fillRect(0, 0, w, h);
  return c.encode("png");
}

describe("pageSize", () => {
  it("puts 1092 px on the long side", () => {
    expect(pageSize(0.75, 1092)).toMatchObject({ w: 819, h: 1092 });
    expect(pageSize(16 / 9, 1092)).toMatchObject({ w: 1092, h: 614 });
    expect(pageSize(1, 1092).scale).toBeCloseTo(1.092);
  });
});

describe("renderPage", () => {
  const page = { id: "pg_1", aspect: 1 };

  it("draws pen strokes dark on white, scaled from page units", async () => {
    const s = line(100, 500, 900, 500, 0, 1000, { width: 6, color: "#000000" });
    const p = await pixels(await renderPage({ page, strokes: [s], longSide: 1092 }));
    expect([p.w, p.h]).toEqual([1092, 1092]);
    expect(p.at(546, 546)[0]).toBeLessThan(40); // on the line (500 * 1.092)
    expect(p.at(546, 300)[0]).toBeGreaterThan(250); // background
  });

  it("pressure widens the line", async () => {
    const thin = line(100, 500, 900, 500, 0, 1000, { width: 20 });
    thin.points.forEach((pt) => (pt.p = 0.05));
    const thick = line(100, 500, 900, 500, 0, 1000, { width: 20 });
    thick.points.forEach((pt) => (pt.p = 1));
    const a = await pixels(await renderPage({ page, strokes: [thin], longSide: 1092 }));
    const b = await pixels(await renderPage({ page, strokes: [thick], longSide: 1092 }));
    // 9 px above the centre line: inside the thick stroke (half width ~10.9 px), outside the thin one
    expect(a.at(546, 537)[0]).toBeGreaterThan(200);
    expect(b.at(546, 537)[0]).toBeLessThan(60);
  });

  it("highlighter is translucent", async () => {
    const h = line(100, 500, 900, 500, 0, 1000, { tool: "highlighter", width: 30, color: "#0000FF" });
    const p = await pixels(await renderPage({ page, strokes: [h], longSide: 1092 }));
    const [r, g, b] = p.at(546, 546);
    expect(b).toBeGreaterThan(240);
    expect(r).toBeGreaterThan(100); // blended with white, not solid blue
    expect(r).toBeLessThan(230);
    expect(g).toBe(r);
  });

  it("strokes sit over the underlay, which sits over the reference", async () => {
    const ref = await solid(100, 100, "#FF0000");
    const under = await solid(100, 100, "#00FF00");
    const s = line(0, 500, 1000, 500, 0, 1000, { width: 10, color: "#000000" });
    const p = await pixels(
      await renderPage({ page, strokes: [s], refPng: ref, underlayPng: under, underlayOpacity: 1, longSide: 1092 }),
    );
    expect(p.at(546, 546).slice(0, 3)).toEqual([0, 0, 0]);
    expect(p.at(546, 100).slice(0, 3)).toEqual([0, 255, 0]);
    const half = await pixels(await renderPage({ page, strokes: [], refPng: ref, underlayPng: under, underlayOpacity: 0.5, longSide: 1092 }));
    const [r, g] = half.at(546, 100);
    expect(r).toBeGreaterThan(100);
    expect(g).toBeGreaterThan(100);
  });

  it("only draws strokes of the page given", async () => {
    const other = line(100, 500, 900, 500, 0, 1000, { width: 10, pageId: "other" });
    const p = await pixels(await renderPage({ page, strokes: [other], longSide: 1092 }));
    expect(p.at(546, 546)[0]).toBeGreaterThan(250);
  });

  it("boxed variant draws numbered group boxes", async () => {
    const s = line(400, 400, 600, 600, 0, 1000, { width: 4 });
    const clean = await pixels(await renderPage({ page, strokes: [s], longSide: 1092 }));
    const boxed = await pixels(
      await renderPage({ page, strokes: [s], longSide: 1092, boxes: [{ n: 1, bbox: [400, 400, 600, 600] }] }),
    );
    // the box edge sits a few px outside the bbox; left edge around x = 400 * 1.092 - pad
    const y = 546;
    const row = (p: typeof clean) => Array.from({ length: 30 }, (_, i) => p.at(420 + i, y)[1]!);
    expect(Math.min(...row(clean))).toBeGreaterThan(250);
    expect(Math.min(...row(boxed))).toBeLessThan(200);
  });
});

describe("renderMask", () => {
  it("is white inside the lasso and black outside", async () => {
    const m = await pixels(
      await renderMask({ id: "p", aspect: 1 }, [{ x: 100, y: 100 }, { x: 500, y: 100 }, { x: 500, y: 500 }, { x: 100, y: 500 }], 1092),
    );
    expect(m.at(300, 300).slice(0, 3)).toEqual([255, 255, 255]);
    expect(m.at(800, 800).slice(0, 3)).toEqual([0, 0, 0]);
  });
});

describe("stubVariant", () => {
  it("recolours the snapshot and keeps its size", async () => {
    const snap = await solid(300, 200, "#FFFFFF");
    const out = await pixels(await stubVariant(snap, 1, "option 2, stub"));
    expect([out.w, out.h]).toEqual([300, 200]);
    const [r, g, b] = out.at(150, 150);
    expect(r === g && g === b).toBe(false);
  });
});

describe("compositeMasked", () => {
  it("keeps pixels outside the mask identical and takes the edit inside", async () => {
    const { compositeMasked } = await import("../../src/render/snapshot.js");
    const base = await solid(100, 100, "#336699");
    const edit = await solid(100, 100, "#FF0000");
    const mask = await renderMask({ id: "p", aspect: 1 }, [{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 500, y: 1000 }, { x: 0, y: 1000 }], 100);
    const out = await pixels(await compositeMasked(base, edit, mask));
    expect(out.at(20, 50).slice(0, 3)).toEqual([255, 0, 0]);
    expect(out.at(80, 50).slice(0, 3)).toEqual([0x33, 0x66, 0x99]);
  });
});
