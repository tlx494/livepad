// What the packet images show: the strokes drawn since the last pick, over
// the page's reference or picked underlay, cropped to the marked area when
// the marks are small so a few lines on a tall screenshot stay readable.
import { strokesForAi } from "../../../shared/src/layers.js";
import { drawPictures, type PlacedPicture } from "../render/placed.js";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import type { Page, SessionState, Stroke } from "../../../shared/src/protocol.js";
import { PAGE_WIDTH } from "../../../shared/src/protocol.js";
import type { BBox } from "../fusion/fusion.js";
import { drawStroke, type PageBox } from "../render/snapshot.js";
import { theme } from "../render/theme.js";

/** A region of the page in page units (page width = 1000). */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const CROP = {
  /** crop only when the marks' box covers less than this share of the page */
  coverMax: 0.4,
  /** margin on every side, as a share of the box's longer side */
  margin: 0.15,
  /** smallest crop side in page units, so a dot still gets some context */
  minSide: 200,
  /** Claude's image limits: long side and total pixels before it downsizes */
  maxLong: 1568,
  maxPixels: 1_150_000,
};

/** Round.t of the option picked as this page's underlay, if any. */
export function pickTime(st: SessionState, pageId: string): number | undefined {
  const page = st.pages.find((p) => p.id === pageId);
  const id = page?.underlay?.optionId;
  if (!id) return undefined;
  return st.rounds.find((r) => r.options.some((o) => o.id === id))?.t;
}

/** The page's strokes that are new since the pick and not switched off (all visible ones when nothing is picked). */
export function strokesSincePick(st: SessionState, pageId: string): Stroke[] {
  return strokesForAi(st, pageId);
}

/**
 * Box (page units) of what stands out from a reference image's background:
 * the background is the commonest border colour; a cell of the image counts
 * when a third of its pixels differ from it, so a 1 px floor or rule line does
 * not count. Undefined when nothing stands out.
 */
export async function subjectBox(png: Buffer, aspect: number, cell = 8): Promise<BBox | undefined> {
  const img = await loadImage(png);
  const down = Math.min(1, Math.sqrt(4_000_000 / (img.width * img.height)));
  const w = Math.max(1, Math.round(img.width * down));
  const h = Math.max(1, Math.round(img.height * down));
  const c = createCanvas(w, h);
  const g = c.getContext("2d");
  g.drawImage(img, 0, 0, w, h);
  const px = g.getImageData(0, 0, w, h).data;
  const key = (i: number) => ((px[i]! >> 3) << 10) | ((px[i + 1]! >> 3) << 5) | (px[i + 2]! >> 3);
  const counts = new Map<number, number>();
  const tally = (x: number, y: number) => {
    const k = key((y * w + x) * 4);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  };
  for (let x = 0; x < w; x++) {
    tally(x, 0);
    tally(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    tally(0, y);
    tally(w - 1, y);
  }
  const bg = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  const [br, bgG, bb] = [((bg >> 10) & 31) * 8 + 4, ((bg >> 5) & 31) * 8 + 4, (bg & 31) * 8 + 4];
  let box: BBox | undefined;
  for (let cy = 0; cy < h; cy += cell) {
    for (let cx = 0; cx < w; cx += cell) {
      let n = 0;
      let on = 0;
      for (let y = cy; y < Math.min(h, cy + cell); y++) {
        for (let x = cx; x < Math.min(w, cx + cell); x++) {
          const i = (y * w + x) * 4;
          n++;
          if (Math.max(Math.abs(px[i]! - br), Math.abs(px[i + 1]! - bgG), Math.abs(px[i + 2]! - bb)) > 24) on++;
        }
      }
      if (on * 3 >= n) box = union(box, [cx, cy, Math.min(w, cx + cell), Math.min(h, cy + cell)]);
    }
  }
  if (!box) return undefined;
  const pageH = PAGE_WIDTH / aspect;
  const k = Math.min(PAGE_WIDTH / w, pageH / h);
  const ox = (PAGE_WIDTH - w * k) / 2;
  const oy = (pageH - h * k) / 2;
  return [ox + box[0] * k, oy + box[1] * k, ox + box[2] * k, oy + box[3] * k];
}

function union(a: BBox | undefined, b: BBox): BBox {
  return a ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : b;
}

/**
 * Crop rectangle for marks in bbox, or null when they cover coverMax of the
 * page or more. With the reference's subject box: marks that reach out past
 * the subject (an arm drawn longer than the figure's) are cropped together
 * with the whole subject, so the crop shows what the marks relate to.
 */
export function cropFor(bbox: BBox | undefined, pageH: number, opts = CROP, subject?: BBox): Rect | null {
  if (!bbox) return null;
  const slack = 0.02 * PAGE_WIDTH;
  if (subject && (bbox[0] < subject[0] - slack || bbox[1] < subject[1] - slack || bbox[2] > subject[2] + slack || bbox[3] > subject[3] + slack)) {
    bbox = union(bbox, subject);
  }
  const bw = bbox[2] - bbox[0];
  const bh = bbox[3] - bbox[1];
  if ((bw * bh) / (PAGE_WIDTH * pageH) >= opts.coverMax) return null;
  const m = opts.margin * Math.max(bw, bh);
  const grow = (lo: number, hi: number, max: number): [number, number] => {
    let a = lo - m;
    let b = hi + m;
    if (b - a < opts.minSide) {
      const c = (lo + hi) / 2;
      a = c - opts.minSide / 2;
      b = c + opts.minSide / 2;
    }
    if (a < 0) [a, b] = [0, Math.min(max, b - a)];
    if (b > max) [a, b] = [Math.max(0, a - (b - max)), max];
    return [a, b];
  };
  const [x0, x1] = grow(bbox[0], bbox[2], PAGE_WIDTH);
  const [y0, y1] = grow(bbox[1], bbox[3], pageH);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Pixels per page unit for a crop: long side up to maxLong, total pixels up to maxPixels. */
export function pixelScale(r: Rect, opts = CROP): number {
  return Math.min(opts.maxLong / Math.max(r.w, r.h), Math.sqrt(opts.maxPixels / (r.w * r.h)));
}

export interface RegionInput {
  page: Page;
  strokes: Stroke[];
  rect: Rect;
  /** pixels per page unit */
  scale: number;
  refPng?: Buffer;
  underlayPng?: Buffer;
  underlayOpacity?: number;
  /** round 5: placed pictures, over the underlay and under the strokes */
  images?: PlacedPicture[];
  boxes?: PageBox[];
  lassos?: { x: number; y: number }[][];
}

/** Renders one region of a page (background, strokes, lasso outlines, numbered boxes) as PNG. */
export async function renderRegion(input: RegionInput): Promise<Buffer> {
  const { rect, scale } = input;
  const w = Math.max(1, Math.floor(rect.w * scale + 1e-6));
  const h = Math.max(1, Math.floor(rect.h * scale + 1e-6));
  const pageH = PAGE_WIDTH / input.page.aspect;
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = theme.paper;
  ctx.fillRect(0, 0, w, h);
  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(-rect.x, -rect.y);
  for (const [png, alpha] of [
    [input.refPng, 1],
    [input.underlayPng, input.underlayOpacity ?? 1],
  ] as const) {
    if (!png) continue;
    const img = await loadImage(png);
    const k = Math.min(PAGE_WIDTH / img.width, pageH / img.height);
    ctx.globalAlpha = alpha;
    ctx.drawImage(img, (PAGE_WIDTH - img.width * k) / 2, (pageH - img.height * k) / 2, img.width * k, img.height * k);
    ctx.globalAlpha = 1;
  }
  await drawPictures(ctx, input.images, 1);
  for (const s of input.strokes) drawStroke(ctx, s, 1);
  ctx.restore();

  const px = (x: number, y: number) => [(x - rect.x) * scale, (y - rect.y) * scale] as const;
  for (const poly of input.lassos ?? []) {
    if (poly.length < 3) continue;
    ctx.setLineDash([8, 6]);
    ctx.strokeStyle = theme.lasso;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(...px(poly[0]!.x, poly[0]!.y));
    for (const p of poly.slice(1)) ctx.lineTo(...px(p.x, p.y));
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
  }
  for (const b of input.boxes ?? []) {
    const pad = theme.boxPad;
    const [ax, ay] = px(b.bbox[0], b.bbox[1]);
    const [bx, by] = px(b.bbox[2], b.bbox[3]);
    const x0 = ax - pad;
    const y0 = ay - pad;
    const bw = bx - ax + pad * 2;
    const bh = by - ay + pad * 2;
    ctx.strokeStyle = theme.box;
    ctx.lineWidth = 2;
    ctx.strokeRect(x0, y0, bw, bh);
    const label = `G${b.n}`;
    ctx.font = theme.boxFont;
    const tw = ctx.measureText(label).width + 8;
    const th = 20;
    const ty = y0 - th >= 0 ? y0 - th : Math.min(h - th, y0 + bh);
    const tx = Math.max(0, Math.min(w - tw, x0));
    ctx.fillStyle = theme.box;
    ctx.fillRect(tx, ty, tw, th);
    ctx.fillStyle = theme.boxText;
    ctx.fillText(label, tx + 4, ty + 15);
  }
  return canvas.encode("png");
}
