// Round 5: what every render shares about a page's parts: placed pictures (above the reference and the
// picked picture, below the ink, turned about their centre) and old ink (faint, as one layer, so lines
// that cross do not add up).
import { existsSync, readFileSync } from "node:fs";
import { createCanvas, loadImage, type Image, type SKRSContext2D } from "@napi-rs/canvas";
import { shownImages } from "../../../shared/src/layers.js";
import { OLD_INK_STILL } from "../../../shared/src/look.js";
import type { Stroke } from "../../../shared/src/protocol.js";
import { insideSession } from "../session/inside.js";
import type { Session } from "../session/session.js";

export interface PlacedPicture {
  /** the file's bytes */
  image: Buffer;
  /** centre and size in page units, degrees clockwise */
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
}

/** The page's visible placed pictures, bottom first; one whose file is gone is left out. */
export function placedPictures(s: Session, pageId: string): PlacedPicture[] {
  const out: PlacedPicture[] = [];
  for (const i of shownImages(s.state, pageId)) {
    const file = insideSession(s.dir, i.image);
    if (file && existsSync(file)) out.push({ image: readFileSync(file), x: i.x, y: i.y, w: i.w, h: i.h, rot: i.rot });
  }
  return out;
}

/** Draw one placed picture. `scale`: context units per page unit. */
export function drawPlaced(ctx: SKRSContext2D, img: Image, p: Omit<PlacedPicture, "image">, scale: number): void {
  ctx.save();
  ctx.translate(p.x * scale, p.y * scale);
  ctx.rotate((p.rot * Math.PI) / 180);
  ctx.drawImage(img, (-p.w / 2) * scale, (-p.h / 2) * scale, p.w * scale, p.h * scale);
  ctx.restore();
}

/** Decode and draw them all; a file that is not a picture is skipped. */
export async function drawPictures(ctx: SKRSContext2D, pictures: PlacedPicture[] | undefined, scale: number): Promise<void> {
  for (const p of pictures ?? []) {
    const img = await loadImage(p.image).catch(() => undefined);
    if (img) drawPlaced(ctx, img, p, scale);
  }
}

/** Old ink that is showing, where nothing moves. `w`, `h`: the page in context units. */
export function drawOldInk(ctx: SKRSContext2D, strokes: Stroke[], w: number, h: number, scale: number, draw: (ctx: SKRSContext2D, s: Stroke, scale: number) => void): void {
  if (strokes.length === 0) return;
  const c = createCanvas(w, h);
  const g = c.getContext("2d");
  for (const s of strokes) draw(g, s, scale);
  ctx.globalAlpha = OLD_INK_STILL;
  ctx.drawImage(c, 0, 0);
  ctx.globalAlpha = 1;
}
