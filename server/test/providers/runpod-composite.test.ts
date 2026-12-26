import { describe, expect, it } from "vitest";
import {
  changedOutside,
  compositeInto,
  crop,
  cropBox,
  decode,
  encodePng,
  featherAlpha,
  maskBBox,
  maskFromRgba,
  dilateMask,
  edgeMatch,
  ringStats,
  type Rgba,
} from "../../src/providers/runpod-composite.js";

function solid(w: number, h: number, rgb: [number, number, number], fn?: (x: number, y: number) => [number, number, number]): Rgba {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = fn ? fn(x, y) : rgb;
      data.set([c[0], c[1], c[2], 255], (y * w + x) * 4);
    }
  return { width: w, height: h, data };
}

function disc(w: number, h: number, cx: number, cy: number, r: number): Uint8Array {
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) m[y * w + x] = (x - cx) ** 2 + (y - cy) ** 2 <= r * r ? 1 : 0;
  return m;
}

describe("mask geometry", () => {
  it("bbox of a disc", () => {
    expect(maskBBox(disc(100, 100, 50, 40, 10), 100, 100)).toEqual([40, 30, 61, 51]);
  });
  it("empty mask has no bbox", () => {
    expect(maskBBox(new Uint8Array(16), 4, 4)).toBeUndefined();
  });
  it("crop box pads, keeps a minimum side and stays inside the image", () => {
    const b = cropBox([400, 400, 500, 450], 1024, 1024);
    expect(b[0]).toBeLessThanOrEqual(384);
    expect(b[2]).toBeGreaterThanOrEqual(516);
    expect(b[2] - b[0]).toBeGreaterThanOrEqual(384);
    expect(cropBox([0, 0, 50, 50], 1024, 768).slice(0, 2)).toEqual([0, 0]);
    expect(cropBox([10, 10, 300, 200], 320, 240)).toEqual([0, 0, 320, 240]);
  });
  it("reads the mask from alpha when the image has transparency, else from luminance", () => {
    const a = solid(2, 1, [0, 0, 0]);
    a.data[3] = 0; // first pixel transparent
    expect(Array.from(maskFromRgba(a))).toEqual([0, 1]);
    const l = solid(2, 1, [0, 0, 0], (x) => (x ? [255, 255, 255] : [0, 0, 0]));
    expect(Array.from(maskFromRgba(l))).toEqual([0, 1]);
  });
});

describe("feathered composite", () => {
  const W = 128, H = 96;
  const base = solid(W, H, [0, 0, 0], (x, y) => [(x * 2) % 256, (y * 3) % 256, 77]);
  const mask = disc(W, H, 64, 48, 25);

  it("alpha is zero everywhere outside the mask and full in its middle", () => {
    const al = featherAlpha(mask, W, H, 8);
    for (let i = 0; i < al.length; i++) if (!mask[i]) expect(al[i]).toBe(0);
    expect(al[48 * W + 64]).toBe(255);
  });

  it("never changes a pixel outside the mask", () => {
    const box = cropBox(maskBBox(mask, W, H)!, W, H, 0.35, 64);
    const patch = solid(box[2] - box[0], box[3] - box[1], [250, 10, 10]);
    const out = compositeInto(base, patch, box, featherAlpha(mask, W, H, 8));
    expect(changedOutside(base, out, mask)).toBe(0);
    expect(Array.from(out.data.slice((48 * W + 64) * 4, (48 * W + 64) * 4 + 3))).toEqual([250, 10, 10]);
  });

  it("rejects a patch that is not box sized", () => {
    expect(() => compositeInto(base, solid(3, 3, [0, 0, 0]), [0, 0, 10, 10], new Uint8Array(W * H))).toThrow();
  });

  it("crop copies the box region", () => {
    const c = crop(base, [10, 20, 14, 22]);
    expect(c.width).toBe(4);
    expect(Array.from(c.data.slice(0, 4))).toEqual(Array.from(base.data.slice((20 * W + 10) * 4, (20 * W + 10) * 4 + 4)));
  });

  it("PNG round trip through the canvas codec keeps pixels", async () => {
    const back = await decode(await encodePng(base));
    expect(back.width).toBe(W);
    expect(changedOutside(base, back, new Uint8Array(W * H))).toBe(0);
  });
});

describe("no halo (round 2)", () => {
  const W = 120, H = 100;
  const lasso = disc(W, H, 60, 50, 20);

  it("dilate grows the mask by r px and never shrinks it", () => {
    const g = dilateMask(lasso, W, H, 6);
    for (let i = 0; i < lasso.length; i++) if (lasso[i]) expect(g[i]).toBe(1);
    expect(maskBBox(g, W, H)).toEqual([34, 24, 87, 77]);
    expect(dilateMask(lasso, W, H, 0)).toEqual(lasso);
  });

  it("the ring is just outside the lasso: where the patch should match the original", () => {
    const base = solid(W, H, [100, 120, 140]);
    const patch = solid(W, H, [130, 120, 100]); // a full-frame patch with a colour cast
    const r = ringStats(base, patch, [0, 0, W, H], lasso, 6);
    expect(r.n).toBeGreaterThan(100);
    expect(r.mean).toEqual([-30, 0, 40]);
  });

  it("edge match pulls the patch's edge to the ring's colour and leaves its middle alone", () => {
    const base = solid(W, H, [100, 120, 140]);
    const patch = solid(W, H, [130, 120, 100]);
    const fixed = edgeMatch(base, patch, [0, 0, W, H], lasso, { ringPx: 6, fadePx: 12 });
    const at = (x: number, y: number) => Array.from(fixed.data.slice((y * W + x) * 4, (y * W + x) * 4 + 3));
    // just inside the lasso edge (x = 41): close to the surrounding colour
    const edge = at(41, 50);
    expect(Math.abs(edge[0]! - 100)).toBeLessThan(8);
    expect(Math.abs(edge[2]! - 140)).toBeLessThan(8);
    // the middle keeps (nearly) the generated colour: a 40-level difference is content, not a cast
    const mid = at(60, 50);
    [130, 120, 100].forEach((v, c) => expect(Math.abs(mid[c]! - v)).toBeLessThanOrEqual(3));
  });

  it("a small colour cast (a lighter sky) is taken out across the whole lasso, so no lighter disc is left in the middle", () => {
    const base = solid(W, H, [60, 120, 220]);
    const patch = solid(W, H, [74, 133, 232]); // the model's sky, 12-14 levels lighter
    const fixed = edgeMatch(base, patch, [0, 0, W, H], lasso, { ringPx: 6, fadePx: 12 });
    const at = (x: number, y: number) => Array.from(fixed.data.slice((y * W + x) * 4, (y * W + x) * 4 + 3));
    [60, 120, 220].forEach((v, c) => expect(Math.abs(at(60, 50)[c]! - v)).toBeLessThanOrEqual(2));
    [60, 120, 220].forEach((v, c) => expect(Math.abs(at(45, 50)[c]! - v)).toBeLessThanOrEqual(2));
  });

  it("composited with the feathered lasso, no pixel outside the lasso changes and the seam step is small", () => {
    const base = solid(W, H, [100, 120, 140]);
    const patch = solid(W, H, [160, 60, 60]);
    const box: [number, number, number, number] = [0, 0, W, H];
    const alpha = featherAlpha(lasso, W, H, 8);
    const plain = compositeInto(base, patch, box, alpha);
    const matched = compositeInto(base, edgeMatch(base, patch, box, lasso, { ringPx: 6, fadePx: 12 }), box, alpha);
    expect(changedOutside(base, matched, lasso)).toBe(0);
    // largest colour step between neighbours along a row through the lasso edge
    const step = (img: Rgba) => {
      let m = 0;
      for (let x = 30; x < 60; x++) {
        const a = (50 * W + x) * 4, b = (50 * W + x + 1) * 4;
        m = Math.max(m, Math.abs(img.data[a]! - img.data[b]!) + Math.abs(img.data[a + 1]! - img.data[b + 1]!));
      }
      return m;
    };
    expect(step(matched)).toBeLessThan(step(plain));
  });

  it("a patch that already matches is left as it is", () => {
    const base = solid(W, H, [90, 90, 90], (x) => [x, 90, 200 - x]);
    const fixed = edgeMatch(base, base, [0, 0, W, H], lasso, { ringPx: 6, fadePx: 12 });
    expect(Array.from(fixed.data)).toEqual(Array.from(base.data));
  });

  it("works on a crop box smaller than the image (patch is box sized)", () => {
    const base = solid(W, H, [100, 120, 140]);
    const box: [number, number, number, number] = [30, 20, 90, 80];
    const patch = solid(60, 60, [130, 120, 100]);
    const fixed = edgeMatch(base, patch, box, lasso, { ringPx: 6, fadePx: 12 });
    expect(fixed.width).toBe(60);
    expect(fixed.data[(30 * 60 + 11) * 4]).toBeLessThan(110); // x = 41 in the image
  });
});
