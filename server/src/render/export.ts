// Page images for the gallery and for sharing (protocol v1.1):
// Round 5: what is switched off in Layers is in none of them; old ink that shows is faint in "all".
//   thumb: the page as drawn (reference, underlay at its opacity, placed pictures, ink), JPEG, 320 px long side,
//          cached in <session>/thumbs/<pageId>-<rev>.jpg (rev = session rev of the page's last change)
//   export: PNG up to 4096 px, layers all | ink (transparent background) | image (reference or
//          underlay at full strength, no ink)
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { Page } from "../../../shared/src/protocol.js";
import { findOption } from "../../../shared/src/reduce.js";
import type { Session } from "../session/session.js";
import { shownInk, shownUnderlay } from "../../../shared/src/layers.js";
import { placedPictures } from "./placed.js";
import { renderPage } from "./snapshot.js";

export type ExportLayers = "all" | "ink" | "image";
export const THUMB_LONG_SIDE = 320;
export const EXPORT_DEFAULT_LONG = 2048;
export const EXPORT_MIN_LONG = 64;
export const EXPORT_MAX_LONG = 4096;

/** Clamp a requested long side; anything unparsable gives the default. */
export function exportLong(raw: string | null | undefined): number {
  const n = Number(raw);
  if (raw === null || raw === undefined || raw === "" || !Number.isFinite(n)) return EXPORT_DEFAULT_LONG;
  return Math.round(Math.min(EXPORT_MAX_LONG, Math.max(EXPORT_MIN_LONG, n)));
}

export function exportLayers(raw: string | null | undefined): ExportLayers | undefined {
  if (raw === null || raw === undefined || raw === "") return "all";
  return raw === "all" || raw === "ink" || raw === "image" ? raw : undefined;
}

/** Read a session-relative image path, refusing anything outside the session dir. */
function readInside(dir: string, rel: string | undefined): Buffer | undefined {
  if (!rel) return undefined;
  const p = resolve(dir, rel);
  if (!p.startsWith(resolve(dir) + sep) || !existsSync(p)) return undefined;
  return readFileSync(p);
}

function underlayPath(s: Session, page: Page): string | undefined {
  const u = shownUnderlay(page);
  if (!u) return undefined;
  return u.image ?? findOption(s.state, u.optionId)?.image;
}

export async function renderPageImage(s: Session, page: Page, layers: ExportLayers, longSide: number, format: "png" | "jpeg" = "png"): Promise<Buffer> {
  const { old, fresh } = shownInk(s.state, page.id);
  const images = placedPictures(s, page.id);
  const refPng = readInside(s.dir, page.refImage);
  const underlayPng = readInside(s.dir, underlayPath(s, page));
  const base = { page, strokes: fresh, longSide, format };
  if (layers === "ink") return renderPage({ ...base, strokes: [...old, ...fresh], transparent: true });
  if (layers === "image") {
    return renderPage({ ...base, images, ink: false, ...(refPng ? { refPng } : {}), ...(underlayPng ? { underlayPng, underlayOpacity: 1 } : {}) });
  }
  return renderPage({
    ...base,
    images,
    oldStrokes: old,
    ...(refPng ? { refPng } : {}),
    ...(underlayPng ? { underlayPng, underlayOpacity: page.underlay?.opacity ?? 1 } : {}),
  });
}

/** File name of a page's current thumb, relative to the session dir. */
export function thumbPath(s: Session, pageId: string): string {
  return `thumbs/${pageId}-${s.pageRev(pageId)}.jpg`;
}

/**
 * The thumb for `rel` (thumbs/<pageId>-<rev>.jpg) as an absolute path, rendering it if missing.
 * Only the page's current rev is rendered; an old rev that is not on disk gives undefined.
 * Older thumbs of the same page are removed when a new one is written.
 */
export async function ensureThumb(s: Session, rel: string): Promise<string | undefined> {
  const m = /^thumbs\/([a-z0-9_]+)-(\d+)\.jpg$/.exec(rel);
  if (!m) return undefined;
  const file = join(s.dir, rel);
  if (existsSync(file)) return file;
  const page = s.state.pages.find((p) => p.id === m[1]);
  if (!page || Number(m[2]) !== s.pageRev(page.id)) return undefined;
  const jpg = await renderPageImage(s, page, "all", THUMB_LONG_SIDE, "jpeg");
  const dir = join(s.dir, "thumbs");
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) if (f.startsWith(`${page.id}-`) && f !== `${page.id}-${m[2]}.jpg`) rmSync(join(dir, f), { force: true });
  writeFileSync(file, jpg);
  return file;
}
