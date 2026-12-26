// Placed pictures: where a new one lands, and what moving, resizing and turning one does. Page units, centre
// and degrees clockwise, as the protocol has them.
import type { PlacedImage } from "../../../shared/src/protocol.js";

type P = { x: number; y: number };
export type Corner = "nw" | "ne" | "se" | "sw";
export const CORNERS: readonly Corner[] = ["nw", "ne", "se", "sw"];
/** no smaller than this on its short side */
export const MIN_SIDE = 24;

const rad = (d: number) => (d * Math.PI) / 180;
const turn = (p: P, deg: number): P => ({ x: p.x * Math.cos(rad(deg)) - p.y * Math.sin(rad(deg)), y: p.x * Math.sin(rad(deg)) + p.y * Math.cos(rad(deg)) });
const tenth = (n: number) => Math.round(n * 10) / 10;

/** Size of a new picture: in its own proportions, half the page, or nearly all of it for a design made from it. */
export function firstSize(px: { width: number; height: number }, pageH: number, large = false): { w: number; h: number } {
  const part = large ? 0.92 : 0.5;
  const k = Math.min((1000 * part) / px.width, (pageH * part) / px.height);
  return { w: tenth(px.width * k), h: tenth(px.height * k) };
}

/** Centre of the n-th of several, each a little further down and right, and never off the page. */
export function firstPlace(at: P | undefined, n: number, pageH: number): P {
  const c = at ?? { x: 500, y: pageH / 2 };
  const step = n * 36;
  return { x: tenth(Math.max(0, Math.min(1000, c.x + step))), y: tenth(Math.max(0, Math.min(pageH, c.y + step))) };
}

/** A page point seen from the picture: 0,0 is its centre, unturned. */
export function inPicture(im: PlacedImage, p: P): P {
  return turn({ x: p.x - im.x, y: p.y - im.y }, -im.rot);
}

/** The topmost picture under a page point. `list` is bottom first. */
export function pictureAt(list: PlacedImage[], p: P): PlacedImage | undefined {
  return list.filter((im) => {
    const q = inPicture(im, p);
    return Math.abs(q.x) <= im.w / 2 && Math.abs(q.y) <= im.h / 2;
  }).at(-1);
}

const side = (c: Corner): P => ({ x: c.endsWith("e") ? 1 : -1, y: c.startsWith("s") ? 1 : -1 });

/** Drag a corner to [to]: the one across stays where it is, and the proportions stay. */
export function resize(im: PlacedImage, c: Corner, to: P): PlacedImage {
  const s = side(c);
  const far = turn({ x: (-s.x * im.w) / 2, y: (-s.y * im.h) / 2 }, im.rot);
  const fixed = { x: im.x + far.x, y: im.y + far.y };
  const d = turn({ x: to.x - fixed.x, y: to.y - fixed.y }, -im.rot);
  // the pointer's reach along the diagonal
  const along = (d.x * s.x * im.w + d.y * s.y * im.h) / (im.w * im.w + im.h * im.h);
  const k = Math.max(MIN_SIDE / Math.min(im.w, im.h), along);
  const w = im.w * k;
  const h = im.h * k;
  const mid = turn({ x: (s.x * w) / 2, y: (s.y * h) / 2 }, im.rot);
  return { ...im, w: tenth(w), h: tenth(h), x: tenth(fixed.x + mid.x), y: tenth(fixed.y + mid.y) };
}

/** Turn it so its top points at [to]; it catches on the quarter turns, and on every 15 degrees with [steps]. */
export function rotate(im: PlacedImage, to: P, steps = false): PlacedImage {
  let deg = (Math.atan2(to.y - im.y, to.x - im.x) * 180) / Math.PI + 90;
  const quarter = Math.round(deg / 90) * 90;
  if (steps) deg = Math.round(deg / 15) * 15;
  else if (Math.abs(deg - quarter) < 3) deg = quarter;
  deg = ((deg % 360) + 360) % 360;
  return { ...im, rot: tenth(deg) % 360 };
}

export function move(im: PlacedImage, dx: number, dy: number): PlacedImage {
  return { ...im, x: tenth(im.x + dx), y: tenth(im.y + dy) };
}

/** Only what changed, for image.update; null when nothing did. */
export function changes(from: PlacedImage, to: PlacedImage): Partial<Pick<PlacedImage, "x" | "y" | "w" | "h" | "rot" | "z">> | null {
  const out: Partial<Pick<PlacedImage, "x" | "y" | "w" | "h" | "rot" | "z">> = {};
  for (const k of ["x", "y", "w", "h", "rot", "z"] as const) if (from[k] !== to[k]) out[k] = to[k];
  return Object.keys(out).length ? out : null;
}

export function topZ(list: { z: number }[]): number {
  return list.reduce((m, i) => Math.max(m, i.z + 1), 0);
}

/**
 * The z changes that take a picture one step up (1) or down (-1) past its neighbour; none at that end. Whole
 * numbers (the phone has no others), and one change where there is room, so it is one undo step.
 */
export function stepZ(list: PlacedImage[], id: string, dir: 1 | -1): { id: string; z: number }[] {
  const i = list.findIndex((x) => x.id === id);
  const next = list[i + dir];
  if (i < 0 || !next) return [];
  const beyond = list[i + 2 * dir];
  if (!beyond || (beyond.z - next.z) * dir > 1) return [{ id, z: next.z + dir }];
  const order = [...list];
  order[i] = next;
  order[i + dir] = list[i]!;
  return order.map((x, z) => ({ id: x.id, z, was: x.z })).filter((x) => x.z !== x.was).map(({ id: k, z }) => ({ id: k, z }));
}

/** Pictures named in what another web page or app dropped: the address of the picture itself comes first. */
export function droppedUrl(get: (type: string) => string): string | null {
  const html = get("text/html");
  const src = /<img[^>]*?\ssrc\s*=\s*["']([^"']+)["']/i.exec(html)?.[1]?.replace(/&amp;/g, "&");
  const uri = get("text/uri-list").split(/\r?\n/).find((l) => l && !l.startsWith("#"));
  const url = src ?? (uri && /\.(png|jpe?g|gif|webp|avif)(\?|#|$)/i.test(uri) ? uri : undefined);
  return url && /^(https?:|data:image\/|blob:)/i.test(url) ? url : null;
}
