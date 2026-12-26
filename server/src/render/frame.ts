// Frames for the local API (round 3): the page as every client sees it, fitted inside w by h and
// centred, transparent outside the page. Paper, the reference picture, the picked option at its
// opacity, the stored ink, ink still being drawn (when asked) and the open selection's outline.
//
// The look is the snapshot renderer's (render/snapshot.ts: drawStroke, the same paper and the same
// "contain" fit for pictures) with the web canvas's selection outline (web/src/ui/canvas.ts paint()).
// No third look: change strokes in snapshot.ts, and they change here.
//
// Speed: the committed layer (paper, pictures, stored ink) is cached per session, page, page rev and
// size, so a frame that only adds ink in progress draws that layer once and the new ink on top.
import { statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { createCanvas, loadImage, type Canvas, type Image, type SKRSContext2D } from "@napi-rs/canvas";
import type { Page, SessionState, Stroke } from "../../../shared/src/protocol.js";
import { PAGE_WIDTH } from "../../../shared/src/protocol.js";
import { findOption } from "../../../shared/src/reduce.js";
import { shownImages, shownInk, shownUnderlay } from "../../../shared/src/layers.js";
import { drawOldInk, drawPlaced } from "./placed.js";
import { drawStroke } from "./snapshot.js";
import { theme } from "./theme.js";

export const FRAME_MIN = 16;
export const FRAME_MAX = 2048;
/** zlib level for frame PNGs: 1 is several times faster than the default 6 and about 20 % bigger. */
export const FRAME_PNG_LEVEL = 1;

/** The web canvas's selection look (web/src/theme.ts, light scheme: accent and lassoFill), in frame pixels. */
export const SELECTION_LOOK = {
  outline: "#0a7cff",
  fill: "rgba(10,124,255,0.08)",
  width: 1.5,
  dash: [8, 6] as [number, number],
};

export type FrameFormat = "png" | "rgba";

/** A stroke still being drawn (net/live-ink.ts LiveStroke has this shape). */
export interface InkInProgress {
  id: string;
  pageId: string;
  tool: Stroke["tool"];
  color: string;
  width: number;
  points: Stroke["points"];
}

export interface FrameInput {
  state: SessionState;
  /** the session's folder; picture paths in the state are relative to it */
  dir: string;
  pageId: string;
  w: number;
  h: number;
  format: FrameFormat;
  /** ink in progress to draw on top (pass [] or leave out for live=0) */
  live?: InkInProgress[];
  /** the page's rev (Session.pageRev): cache key of the committed layer; leave out to skip the cache */
  pageRev?: number;
}

export interface Frame {
  body: Buffer;
  type: string;
  w: number;
  h: number;
  /** where the page sits inside the frame, in frame pixels */
  page: { x: number; y: number; w: number; h: number; scale: number };
}

/** Where a page of this aspect sits when fitted inside w by h and centred (whole pixels). */
export function fitPage(aspect: number, w: number, h: number) {
  const pageH = PAGE_WIDTH / aspect;
  const scale = Math.min(w / PAGE_WIDTH, h / pageH);
  const pw = Math.max(1, Math.min(w, Math.round(PAGE_WIDTH * scale)));
  const ph = Math.max(1, Math.min(h, Math.round(pageH * scale)));
  return { x: Math.floor((w - pw) / 2), y: Math.floor((h - ph) / 2), w: pw, h: ph, scale };
}

/** Clamp a requested frame side; undefined when it is not a number. */
export function frameSide(raw: string | null | undefined): number | undefined {
  if (raw === null || raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  return Math.round(Math.min(FRAME_MAX, Math.max(FRAME_MIN, n)));
}

/** A session-relative picture path as an absolute path, refusing anything outside the session. */
function inside(dir: string, rel: string | undefined): string | undefined {
  if (!rel) return undefined;
  const p = resolve(dir, rel);
  return p.startsWith(resolve(dir) + sep) ? p : undefined;
}

function underlayRel(state: SessionState, page: Page): string | undefined {
  const u = shownUnderlay(page);
  if (!u) return undefined;
  return u.image ?? findOption(state, u.optionId)?.image;
}

/** Small LRU of decoded pictures and committed layers. */
export class FrameCache {
  private images = new Map<string, { key: string; img: Image }>();
  private layers = new Map<string, Canvas>();
  constructor(
    private maxImages = 24,
    private maxLayers = 12,
  ) {}

  async image(path: string): Promise<Image | undefined> {
    let key: string;
    try {
      const st = statSync(path);
      key = `${st.size}:${st.mtimeMs}`;
    } catch {
      return undefined;
    }
    const hit = this.images.get(path);
    if (hit && hit.key === key) {
      this.images.delete(path);
      this.images.set(path, hit);
      return hit.img;
    }
    try {
      const img = await loadImage(path);
      this.images.set(path, { key, img });
      while (this.images.size > this.maxImages) this.images.delete(this.images.keys().next().value!);
      return img;
    } catch {
      return undefined;
    }
  }

  layer(key: string): Canvas | undefined {
    const hit = this.layers.get(key);
    if (hit) {
      this.layers.delete(key);
      this.layers.set(key, hit);
    }
    return hit;
  }

  putLayer(key: string, c: Canvas): void {
    this.layers.set(key, c);
    while (this.layers.size > this.maxLayers) this.layers.delete(this.layers.keys().next().value!);
  }

  get layerCount(): number {
    return this.layers.size;
  }
}

export const defaultFrameCache = new FrameCache();

function contain(ctx: SKRSContext2D, img: Image, w: number, h: number, alpha: number) {
  // the same fit as snapshot.ts drawContain and the web canvas
  const k = Math.min(w / img.width, h / img.height);
  const dw = img.width * k;
  const dh = img.height * k;
  ctx.globalAlpha = alpha;
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
  ctx.globalAlpha = 1;
}

/** Paper, pictures and stored ink inside the page rectangle; transparent around it. */
async function committedLayer(input: FrameInput, page: Page, fit: ReturnType<typeof fitPage>, cache: FrameCache): Promise<Canvas> {
  const c = createCanvas(input.w, input.h);
  const ctx = c.getContext("2d");
  ctx.save();
  ctx.translate(fit.x, fit.y);
  ctx.beginPath();
  ctx.rect(0, 0, fit.w, fit.h);
  ctx.clip();
  ctx.fillStyle = theme.paper;
  ctx.fillRect(0, 0, fit.w, fit.h);
  const ref = inside(input.dir, page.refImage);
  const refImg = ref ? await cache.image(ref) : undefined;
  if (refImg) contain(ctx, refImg, fit.w, fit.h, 1);
  const under = inside(input.dir, underlayRel(input.state, page));
  const underImg = under ? await cache.image(under) : undefined;
  if (underImg) contain(ctx, underImg, fit.w, fit.h, page.underlay?.opacity ?? 1);
  for (const p of shownImages(input.state, page.id)) {
    const file = inside(input.dir, p.image);
    const img = file ? await cache.image(file) : undefined;
    if (img) drawPlaced(ctx, img, p, fit.scale);
  }
  const ink = shownInk(input.state, page.id);
  drawOldInk(ctx, ink.old, fit.w, fit.h, fit.scale, drawStroke);
  for (const s of ink.fresh) drawStroke(ctx, s, fit.scale);
  ctx.restore();
  return c;
}

function drawSelection(ctx: SKRSContext2D, poly: { x: number; y: number }[], scale: number) {
  if (poly.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(poly[0]!.x * scale, poly[0]!.y * scale);
  for (const p of poly.slice(1)) ctx.lineTo(p.x * scale, p.y * scale);
  ctx.closePath();
  ctx.fillStyle = SELECTION_LOOK.fill;
  ctx.fill();
  ctx.setLineDash(SELECTION_LOOK.dash);
  ctx.strokeStyle = SELECTION_LOOK.outline;
  ctx.lineWidth = SELECTION_LOOK.width;
  ctx.stroke();
  ctx.setLineDash([]);
}

/**
 * The page as pixels. Throws when the page is not in the state. `live` ink is drawn on top of the
 * stored ink and under the selection outline, as on the web canvas.
 */
export async function renderFrame(input: FrameInput, cache: FrameCache = defaultFrameCache): Promise<Frame> {
  const page = input.state.pages.find((p) => p.id === input.pageId);
  if (!page) throw new Error(`no page ${input.pageId}`);
  const fit = fitPage(page.aspect, input.w, input.h);
  const key = input.pageRev === undefined ? undefined : `${input.state.id}|${page.id}|${input.pageRev}|${input.w}x${input.h}`;
  let base = key ? cache.layer(key) : undefined;
  if (!base) {
    base = await committedLayer(input, page, fit, cache);
    if (key) cache.putLayer(key, base);
  }
  const live = (input.live ?? []).filter((s) => s.pageId === page.id && s.points.length > 0);
  const sel = input.state.selections.filter((x) => x.pageId === page.id).slice(-1)[0];
  let out: Canvas = base;
  if (live.length || sel) {
    out = createCanvas(input.w, input.h);
    const ctx = out.getContext("2d");
    ctx.drawImage(base, 0, 0);
    ctx.save();
    ctx.translate(fit.x, fit.y);
    ctx.beginPath();
    ctx.rect(0, 0, fit.w, fit.h);
    ctx.clip();
    for (const s of live) drawStroke(ctx, { ...s }, fit.scale);
    if (sel) drawSelection(ctx, sel.polygon, fit.scale);
    ctx.restore();
  }
  const pageBox = { x: fit.x, y: fit.y, w: fit.w, h: fit.h, scale: fit.scale };
  if (input.format === "rgba") {
    const data = out.getContext("2d").getImageData(0, 0, input.w, input.h).data;
    return { body: Buffer.from(data.buffer, data.byteOffset, data.byteLength), type: "application/octet-stream", w: input.w, h: input.h, page: pageBox };
  }
  return { body: await out.encode("png", { compressionLevel: FRAME_PNG_LEVEL }), type: "image/png", w: input.w, h: input.h, page: pageBox };
}
