// Examine inpaint, server side: crop around the mask, send only the crop to the GPU worker (JPEG),
// then paste the edited crop back inside the mask with a soft edge that never leaves the mask,
// so every pixel outside the mask stays identical to the original.
// The pixel functions work on raw RGBA arrays and are pure; encode/decode use @napi-rs/canvas.
import { createCanvas } from "@napi-rs/canvas";
import { openPicture } from "../render/open.js";

export type Box = [x0: number, y0: number, x1: number, y1: number];

export interface Rgba {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** Binary mask (1 = may change) from an RGBA mask image: alpha if it has any transparency, else luminance >= 128. */
export function maskFromRgba(img: Rgba): Uint8Array {
  const n = img.width * img.height;
  const d = img.data;
  let hasAlpha = false;
  for (let i = 0; i < n; i++) if (d[i * 4 + 3]! < 255) { hasAlpha = true; break; }
  const m = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v = hasAlpha ? d[i * 4 + 3]! : (d[i * 4]! * 299 + d[i * 4 + 1]! * 587 + d[i * 4 + 2]! * 114) / 1000;
    m[i] = v >= 128 ? 1 : 0;
  }
  return m;
}

/** Tight bounding box [x0,y0,x1,y1) of the set pixels, or undefined when the mask is empty. */
export function maskBBox(mask: Uint8Array, width: number, height: number): Box | undefined {
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (mask[y * width + x]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  return x1 < 0 ? undefined : [x0, y0, x1 + 1, y1 + 1];
}

/** Context box around the mask bbox: padded, at least minSide, clamped to the image. */
export function cropBox(bbox: Box, width: number, height: number, padFrac = 0.35, minSide = 384): Box {
  const [x0, y0, x1, y1] = bbox;
  const w = x1 - x0, h = y1 - y0;
  const pad = Math.round(Math.max(w, h) * padFrac) + 16;
  const sw = Math.min(width, Math.max(w + 2 * pad, Math.min(minSide, width)));
  const sh = Math.min(height, Math.max(h + 2 * pad, Math.min(minSide, height)));
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const bx0 = Math.min(Math.max(0, Math.round(cx - sw / 2)), width - sw);
  const by0 = Math.min(Math.max(0, Math.round(cy - sh / 2)), height - sh);
  return [bx0, by0, bx0 + sw, by0 + sh];
}

/**
 * Soft alpha 0..255: erode the mask by `feather` px, blur it by about the same, then clip to the hard mask.
 * Result is 0 wherever the mask is 0, so compositing cannot touch pixels outside the selection.
 */
export function featherAlpha(mask: Uint8Array, width: number, height: number, feather: number): Uint8Array {
  const out = new Uint8Array(width * height);
  if (feather <= 0) {
    for (let i = 0; i < out.length; i++) out[i] = mask[i] ? 255 : 0;
    return out;
  }
  const r = Math.max(1, Math.round(feather / 2));
  // erode by r (separable min filter)
  const tmp = new Uint8Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let v = 1;
      for (let k = -r; k <= r && v; k++) {
        const xx = x + k;
        if (xx < 0 || xx >= width || !mask[y * width + xx]) v = 0;
      }
      tmp[y * width + x] = v;
    }
  const er = new Float32Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let v = 1;
      for (let k = -r; k <= r && v; k++) {
        const yy = y + k;
        if (yy < 0 || yy >= height || !tmp[yy * width + x]) v = 0;
      }
      er[y * width + x] = v;
    }
  // box blur radius r, twice (close to a gaussian), separable
  let a = er;
  for (let pass = 0; pass < 2; pass++) {
    const h = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += a[y * width + Math.min(width - 1, Math.max(0, k))]!;
      for (let x = 0; x < width; x++) {
        h[y * width + x] = s / (2 * r + 1);
        s += a[y * width + Math.min(width - 1, x + r + 1)]! - a[y * width + Math.max(0, x - r)]!;
      }
    }
    const v = new Float32Array(width * height);
    for (let x = 0; x < width; x++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += h[Math.min(height - 1, Math.max(0, k)) * width + x]!;
      for (let y = 0; y < height; y++) {
        v[y * width + x] = s / (2 * r + 1);
        s += h[Math.min(height - 1, y + r + 1) * width + x]! - h[Math.max(0, y - r) * width + x]!;
      }
    }
    a = v;
  }
  for (let i = 0; i < out.length; i++) out[i] = mask[i] ? Math.round(Math.min(1, a[i]!) * 255) : 0;
  return out;
}

/** Blend `patch` (exactly box-sized) into a copy of `base` using alpha (full image size). */
export function compositeInto(base: Rgba, patch: Rgba, box: Box, alpha: Uint8Array): Rgba {
  const [bx0, by0, bx1, by1] = box;
  if (patch.width !== bx1 - bx0 || patch.height !== by1 - by0) throw new Error("patch size must equal the box");
  const out = new Uint8ClampedArray(base.data);
  for (let y = by0; y < by1; y++)
    for (let x = bx0; x < bx1; x++) {
      const al = alpha[y * base.width + x]!;
      if (!al) continue;
      const o = (y * base.width + x) * 4;
      const p = ((y - by0) * patch.width + (x - bx0)) * 4;
      for (let c = 0; c < 3; c++) out[o + c] = Math.round((patch.data[p + c]! * al + base.data[o + c]! * (255 - al)) / 255);
      out[o + 3] = 255;
    }
  return { width: base.width, height: base.height, data: out };
}

// ---- No halo (round 2) ----
// The model redraws the whole crop, and its colours drift a little from the original (a warmer
// cast, a lighter sky). Blending that drifted patch through a feathered edge leaves a visible
// ring. So: the crop is taken around the lasso grown by a margin (the model sees the whole object
// and its surroundings), and before compositing the patch's colour is pulled towards the original
// near the lasso edge, by the offset measured on a thin ring just outside the lasso (where the
// patch should equal the original). The pull fades to nothing towards the middle of the lasso, so
// the new object keeps its own colours. The feather stays inside the lasso: pixels outside it
// never change.

/** Grow a binary mask by r px (square kernel, separable max filter). */
export function dilateMask(mask: Uint8Array, width: number, height: number, r: number): Uint8Array {
  if (r <= 0) return Uint8Array.from(mask);
  const tmp = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    let last = -Infinity; // last set x seen
    for (let x = 0; x < width + r; x++) {
      if (x < width && mask[y * width + x]) last = x;
      const ox = x - r;
      if (ox >= 0) {
        // set if any set pixel in [ox - r, ox + r]: the last one at or before x, or one before it
        tmp[y * width + ox] = last >= ox - r ? 1 : 0;
      }
    }
  }
  const out = new Uint8Array(width * height);
  for (let x = 0; x < width; x++) {
    let last = -Infinity;
    for (let y = 0; y < height + r; y++) {
      if (y < height && tmp[y * width + x]) last = y;
      const oy = y - r;
      if (oy >= 0) out[oy * width + x] = last >= oy - r ? 1 : 0;
    }
  }
  return out;
}

/** Sum over a (2r+1) square window, zero outside the array (separable running sums). */
function windowSum(a: Float32Array, w: number, h: number, r: number): Float32Array {
  const t = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let acc = 0;
    for (let x = -r; x < w + r; x++) {
      const add = x + r < w && x + r >= 0 ? a[y * w + x + r]! : 0;
      acc += add;
      const sub = x - r - 1 >= 0 && x - r - 1 < w ? a[y * w + x - r - 1]! : 0;
      acc -= sub;
      if (x >= 0 && x < w) t[y * w + x] = acc;
    }
  }
  const o = new Float32Array(w * h);
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y < h + r; y++) {
      acc += y + r < h && y + r >= 0 ? t[(y + r) * w + x]! : 0;
      acc -= y - r - 1 >= 0 && y - r - 1 < h ? t[(y - r - 1) * w + x]! : 0;
      if (y >= 0 && y < h) o[y * w + x] = acc;
    }
  }
  return o;
}

/** Ring pixels (outside the lasso, within ringPx of it, inside the box) and the mean original minus patch there. */
export function ringStats(base: Rgba, patch: Rgba, box: Box, lasso: Uint8Array, ringPx: number): { n: number; mean: [number, number, number]; ring: Uint8Array } {
  const [bx0, by0, bx1, by1] = box;
  const bw = bx1 - bx0, bh = by1 - by0;
  const grown = dilateMask(lasso, base.width, base.height, ringPx);
  const ring = new Uint8Array(bw * bh);
  const sum = [0, 0, 0];
  let n = 0;
  for (let y = 0; y < bh; y++)
    for (let x = 0; x < bw; x++) {
      const gi = (y + by0) * base.width + (x + bx0);
      if (!grown[gi] || lasso[gi]) continue;
      ring[y * bw + x] = 1;
      n++;
      for (let c = 0; c < 3; c++) sum[c]! += base.data[gi * 4 + c]! - patch.data[(y * bw + x) * 4 + c]!;
    }
  const mean = (n ? sum.map((v) => Math.round(v / n)) : [0, 0, 0]) as [number, number, number];
  return { n, mean, ring };
}

/**
 * The patch (box sized) with its colour near the lasso edge matched to the original: the offset is
 * measured locally on the ring (a window of 2 x fadePx), falls back to the ring's mean where no ring
 * pixel is near, and applies in full at the lasso edge, fading to 0 about fadePx inside it.
 */
/** Mean ring difference (largest channel) taken out in full up to this, and not at all from CAST_NONE_AT. */
export const CAST_FULL_UPTO = 20;
export const CAST_NONE_AT = 32;

export function edgeMatch(base: Rgba, patch: Rgba, box: Box, lasso: Uint8Array, opts: { ringPx?: number; fadePx?: number } = {}): Rgba {
  const ringPx = opts.ringPx ?? 6;
  const fadePx = opts.fadePx ?? 16;
  const [bx0, by0, bx1, by1] = box;
  const bw = bx1 - bx0, bh = by1 - by0;
  if (patch.width !== bw || patch.height !== by1 - by0) throw new Error("patch size must equal the box");
  const { n, mean, ring } = ringStats(base, patch, box, lasso, ringPx);
  const out = new Uint8ClampedArray(patch.data);
  if (!n) return { width: bw, height: bh, data: out };
  // local offset: windowed mean of (original - patch) over ring pixels
  const ringF = Float32Array.from(ring);
  const cnt = windowSum(ringF, bw, bh, 2 * fadePx);
  const local: Float32Array[] = [];
  for (let c = 0; c < 3; c++) {
    const d = new Float32Array(bw * bh);
    for (let i = 0; i < d.length; i++) {
      if (!ring[i]) continue;
      const gi = (Math.floor(i / bw) + by0) * base.width + (i % bw) + bx0;
      d[i] = base.data[gi * 4 + c]! - patch.data[i * 4 + c]!;
    }
    local.push(windowSum(d, bw, bh, 2 * fadePx));
  }
  // A small mean difference is a colour cast (the model's sky a little lighter): it is taken out
  // across the whole lasso, or the middle stays a lighter disc. A large one is content (a red barn
  // where there was sky): only the edge is matched then.
  const m = Math.max(...mean.map(Math.abs));
  const castK = Math.min(1, Math.max(0, (CAST_NONE_AT - m) / (CAST_NONE_AT - CAST_FULL_UPTO)));
  // weight: 1 at the lasso edge, 0 deep inside (1 - a feathered, eroded lasso)
  const lassoBox = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) lassoBox[y * bw + x] = lasso[(y + by0) * base.width + x + bx0]!;
  const inner = featherAlpha(lassoBox, bw, bh, fadePx);
  for (let i = 0; i < bw * bh; i++) {
    if (!lassoBox[i]) continue;
    const w = 1 - inner[i]! / 255;
    if (w <= 0 && castK <= 0) continue;
    for (let c = 0; c < 3; c++) {
      const off = cnt[i]! >= 1 ? local[c]![i]! / cnt[i]! : mean[c]!;
      out[i * 4 + c] = Math.round(patch.data[i * 4 + c]! + off * w + mean[c]! * castK * (1 - w));
    }
  }
  return { width: bw, height: bh, data: out };
}

/** Count pixels outside the mask whose RGB differs between a and b (must be 0 after compositing). */
export function changedOutside(a: Rgba, b: Rgba, mask: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) continue;
    const o = i * 4;
    if (a.data[o] !== b.data[o] || a.data[o + 1] !== b.data[o + 1] || a.data[o + 2] !== b.data[o + 2]) n++;
  }
  return n;
}

// ---- codec helpers (@napi-rs/canvas) ----

export async function decode(buf: Buffer, width?: number, height?: number): Promise<Rgba> {
  const img = await openPicture(buf);
  const w = width ?? img.width, h = height ?? img.height;
  const c = createCanvas(w, h);
  const ctx = c.getContext("2d");
  ctx.drawImage(img, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h);
  return { width: w, height: h, data: new Uint8ClampedArray(d.data) };
}

function toCanvas(img: Rgba) {
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext("2d");
  const id = ctx.createImageData(img.width, img.height);
  id.data.set(img.data);
  ctx.putImageData(id, 0, 0);
  return c;
}

export function crop(img: Rgba, box: Box): Rgba {
  const [x0, y0, x1, y1] = box;
  const w = x1 - x0, h = y1 - y0;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) data.set(img.data.subarray(((y + y0) * img.width + x0) * 4, ((y + y0) * img.width + x1) * 4), y * w * 4);
  return { width: w, height: h, data };
}

export async function encodeJpeg(img: Rgba, quality = 90): Promise<Buffer> {
  return toCanvas(img).encode("jpeg", quality);
}

export async function encodePng(img: Rgba): Promise<Buffer> {
  return toCanvas(img).encode("png");
}

/** Resize an encoded image to exactly w x h and return RGBA. */
export async function decodeResized(buf: Buffer, w: number, h: number): Promise<Rgba> {
  return decode(buf, w, h);
}

/** Re-encode any image as JPEG with its long side at most `longSide` (never upscaled). */
export async function toJpeg(buf: Buffer, longSide: number, quality = 85): Promise<Buffer> {
  const img = await openPicture(buf);
  const s = Math.min(1, longSide / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * s)), h = Math.max(1, Math.round(img.height * s));
  const c = createCanvas(w, h);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff"; // transparent sketch PNGs flatten onto white paper
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return c.encode("jpeg", quality);
}
