// Snapshot renderer: a page's strokes over its reference image and picked
// underlay, as PNG at a fixed long side. Also the numbered-box variant the
// director sees, lasso masks for inpainting, and the stub image recolour.
import { createCanvas, loadImage, type SKRSContext2D } from "@napi-rs/canvas";
import type { Page, Stroke } from "../../../shared/src/protocol.js";
import { PAGE_WIDTH } from "../../../shared/src/protocol.js";
import { drawOldInk, drawPictures, type PlacedPicture } from "./placed.js";
import { theme } from "./theme.js";

export interface PageBox {
  n: number;
  bbox: [number, number, number, number];
}

export interface RenderInput {
  page: Page;
  strokes: Stroke[];
  longSide: number;
  refPng?: Buffer;
  underlayPng?: Buffer;
  underlayOpacity?: number;
  /** round 5: placed pictures (render/placed.ts placedPictures), over the underlay and under the ink */
  images?: PlacedPicture[];
  /** round 5: old ink that is showing, drawn faint under the strokes; never for the AI */
  oldStrokes?: Stroke[];
  /** numbered group boxes (page units) */
  boxes?: PageBox[];
  /** Examine lasso outlines (page units), dashed */
  lassos?: { x: number; y: number }[][];
  /** no paper: transparent background (export layers=ink) */
  transparent?: boolean;
  /** draw the strokes (default true) */
  ink?: boolean;
  /** output format (default png) */
  format?: "png" | "jpeg";
}

/** Pixel size of a page; aspect = width / height. */
export function pageSize(aspect: number, longSide: number) {
  const pageH = PAGE_WIDTH / aspect;
  const scale = aspect >= 1 ? longSide / PAGE_WIDTH : longSide / pageH;
  return { w: Math.round(PAGE_WIDTH * scale), h: Math.round(pageH * scale), scale };
}

async function drawContain(ctx: SKRSContext2D, png: Buffer, w: number, h: number, alpha = 1) {
  const img = await loadImage(png);
  const k = Math.min(w / img.width, h / img.height);
  const dw = img.width * k;
  const dh = img.height * k;
  ctx.globalAlpha = alpha;
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
  ctx.globalAlpha = 1;
}

export function drawStroke(ctx: SKRSContext2D, s: Stroke, scale: number) {
  const pts = s.points;
  if (pts.length === 0) return;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  if (s.tool === "highlighter") {
    ctx.globalAlpha = theme.highlighterAlpha;
    ctx.lineWidth = s.width * scale;
    ctx.beginPath();
    ctx.moveTo(pts[0]!.x * scale, pts[0]!.y * scale);
    for (const p of pts.slice(1)) ctx.lineTo(p.x * scale, p.y * scale);
    if (pts.length === 1) ctx.lineTo(pts[0]!.x * scale + 0.01, pts[0]!.y * scale);
    ctx.stroke();
    ctx.globalAlpha = 1;
    return;
  }
  const widthAt = (p: number) => Math.max(0.5, s.width * scale * (theme.minPressureWidth + (1 - theme.minPressureWidth) * p));
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0]!.x * scale, pts[0]!.y * scale, widthAt(pts[0]!.p) / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    ctx.lineWidth = widthAt((a.p + b.p) / 2);
    ctx.beginPath();
    ctx.moveTo(a.x * scale, a.y * scale);
    ctx.lineTo(b.x * scale, b.y * scale);
    ctx.stroke();
  }
}

export async function renderPage(input: RenderInput): Promise<Buffer> {
  const { w, h, scale } = pageSize(input.page.aspect, input.longSide);
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  if (!input.transparent) {
    ctx.fillStyle = theme.paper;
    ctx.fillRect(0, 0, w, h);
  }
  if (input.refPng) await drawContain(ctx, input.refPng, w, h);
  if (input.underlayPng) await drawContain(ctx, input.underlayPng, w, h, input.underlayOpacity ?? 1);
  await drawPictures(ctx, input.images, scale);
  if (input.ink !== false) drawOldInk(ctx, (input.oldStrokes ?? []).filter((s) => s.pageId === input.page.id), w, h, scale, drawStroke);
  if (input.ink !== false) for (const s of input.strokes) if (s.pageId === input.page.id) drawStroke(ctx, s, scale);

  for (const poly of input.lassos ?? []) {
    if (poly.length < 3) continue;
    ctx.setLineDash([8, 6]);
    ctx.strokeStyle = theme.lasso;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(poly[0]!.x * scale, poly[0]!.y * scale);
    for (const p of poly.slice(1)) ctx.lineTo(p.x * scale, p.y * scale);
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
  }

  for (const b of input.boxes ?? []) {
    const pad = theme.boxPad;
    const x0 = b.bbox[0] * scale - pad;
    const y0 = b.bbox[1] * scale - pad;
    const bw = (b.bbox[2] - b.bbox[0]) * scale + pad * 2;
    const bh = (b.bbox[3] - b.bbox[1]) * scale + pad * 2;
    ctx.strokeStyle = theme.box;
    ctx.lineWidth = 2;
    ctx.strokeRect(x0, y0, bw, bh);
    // tag outside the box (above, or below when at the top edge) so it hides no strokes
    const label = `G${b.n}`;
    ctx.font = theme.boxFont;
    const tw = ctx.measureText(label).width + 8;
    const th = 20;
    const ty = y0 - th >= 0 ? y0 - th : y0 + bh;
    ctx.fillStyle = theme.box;
    ctx.fillRect(x0, ty, tw, th);
    ctx.fillStyle = theme.boxText;
    ctx.fillText(label, x0 + 4, ty + 15);
  }
  return input.format === "jpeg" ? canvas.encode("jpeg", 85) : canvas.encode("png");
}

/** Inpaint mask: white inside the lasso polygon (page units), black elsewhere. */
export async function renderMask(page: Page, polygon: { x: number; y: number }[], longSide: number): Promise<Buffer> {
  const { w, h, scale } = pageSize(page.aspect, longSide);
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, w, h);
  if (polygon.length >= 3) {
    ctx.fillStyle = "#FFFFFF";
    ctx.beginPath();
    ctx.moveTo(polygon[0]!.x * scale, polygon[0]!.y * scale);
    for (const p of polygon.slice(1)) ctx.lineTo(p.x * scale, p.y * scale);
    ctx.closePath();
    ctx.fill();
  }
  return canvas.encode("png");
}

/** Stub "generation": the snapshot tinted per option index, with a label. */
export async function stubVariant(png: Buffer, index: number, label: string): Promise<Buffer> {
  const img = await loadImage(png);
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0);
  ctx.globalCompositeOperation = "multiply";
  ctx.fillStyle = theme.stubTints[index % theme.stubTints.length]!;
  ctx.fillRect(0, 0, img.width, img.height);
  ctx.globalCompositeOperation = "source-over";
  const size = Math.max(16, Math.round(img.width / 18));
  ctx.font = `bold ${size}px ${theme.fontFamily}`;
  const tw = ctx.measureText(label).width;
  ctx.fillStyle = theme.stubLabelBg;
  ctx.fillRect(size * 0.5, size * 0.5, tw + size, size * 1.6);
  ctx.fillStyle = theme.stubLabelText;
  ctx.fillText(label, size, size * 1.65);
  return canvas.encode("png");
}

/** Contact sheet of up to 4 images in a 2x2 grid, for MCP packets. */
export async function contactSheet(pngs: Buffer[], longSide: number, labels: string[]): Promise<Buffer> {
  const imgs = await Promise.all(pngs.slice(0, 4).map((p) => loadImage(p)));
  const cols = imgs.length > 1 ? 2 : 1;
  const rows = Math.ceil(imgs.length / cols);
  // cells take the first image's shape so portrait pages don't leave wide gutters
  const aspect = imgs[0] ? imgs[0].width / imgs[0].height : 1;
  const k = longSide / Math.max(cols * aspect, rows);
  const cw = Math.floor(k * aspect);
  const chh = Math.floor(k);
  const canvas = createCanvas(cw * cols, chh * rows);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = theme.paper;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  imgs.forEach((img, i) => {
    const cx = (i % cols) * cw;
    const cy = Math.floor(i / cols) * chh;
    const f = Math.min(cw / img.width, chh / img.height);
    ctx.drawImage(img, cx + (cw - img.width * f) / 2, cy + (chh - img.height * f) / 2, img.width * f, img.height * f);
    ctx.font = theme.boxFont;
    ctx.fillStyle = theme.box;
    ctx.fillRect(cx, cy, ctx.measureText(labels[i] ?? "").width + 10, 22);
    ctx.fillStyle = theme.boxText;
    ctx.fillText(labels[i] ?? "", cx + 5, cy + 16);
  });
  return canvas.encode("png");
}

/**
 * Inpaint compositing: pixels where the mask is white come from `edited`,
 * everything else stays identical to `base`. All three are scaled to base's size.
 */
export async function compositeMasked(base: Buffer, edited: Buffer, mask: Buffer): Promise<Buffer> {
  const [b, e, m] = await Promise.all([loadImage(base), loadImage(edited), loadImage(mask)]);
  const w = b.width;
  const h = b.height;
  const layer = (img: typeof b) => {
    const c = createCanvas(w, h);
    const x = c.getContext("2d");
    x.drawImage(img, 0, 0, w, h);
    return x.getImageData(0, 0, w, h);
  };
  const bd = layer(b);
  const ed = layer(e).data;
  const md = layer(m).data;
  for (let i = 0; i < bd.data.length; i += 4) {
    if (md[i]! >= 128) {
      bd.data[i] = ed[i]!;
      bd.data[i + 1] = ed[i + 1]!;
      bd.data[i + 2] = ed[i + 2]!;
      bd.data[i + 3] = ed[i + 3]!;
    }
  }
  const out = createCanvas(w, h);
  out.getContext("2d").putImageData(bd, 0, 0);
  return out.encode("png");
}
