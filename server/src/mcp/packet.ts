// The markup packet the AI gets when Send is tapped, written to
// data/<session>/packets/<n>/ (or current/ for an unsent look):
//   packet.md   project, page, his note, what he said since the last Send, intents, file list
//   markup.png  reference/underlay + strokes since the last pick + numbered group boxes,
//               cropped to the marks when they cover a small part of the page
//   clean.png   the same region without strokes (strokes without boxes on a blank page)
//   target.png  the picked option, if any
//   page.png    the whole page at snapshotLongSide
//   meta.json   n, t, page, crop (read back for "since the previous Send")
import { placedPictures } from "../render/placed.js";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { PAGE_WIDTH } from "../../../shared/src/protocol.js";
import { intentsAsText, polygonBox, strokeBox, union, type BBox } from "../fusion/fusion.js";
import { optionImage, type RoundRunner } from "../live/rounds.js";
import type { Session } from "../session/session.js";
import { CROP, cropFor, pickTime, pixelScale, renderRegion, strokesSincePick, subjectBox, type Rect } from "./markup.js";

export interface PacketMeta {
  n: number | null;
  t: number;
  sessionId: string;
  pageId: string;
  note?: string;
  /** region of the page markup.png and clean.png show, in page units; null = whole page */
  crop: Rect | null;
  /** image files in the order Claude should see them */
  images: string[];
}

export interface PacketInfo {
  dir: string;
  text: string;
  meta: PacketMeta;
}

export interface PacketOptions {
  longSide: number;
  note?: string;
  /** packet number, or null for an unsent look (current/) */
  n: number | null;
  dir: string;
  /** strokes and words after this time count as new (the previous Send); default: everything */
  since?: number;
  t?: number;
}

const clock = (t: number) => new Date(t).toLocaleTimeString("en-AU", { hour12: false });

/** Next packet number for a session (1-based). */
export function nextPacketNumber(s: Session): number {
  const root = join(s.dir, "packets");
  if (!existsSync(root)) return 1;
  return readdirSync(root).reduce((m, x) => (/^\d+$/.test(x) ? Math.max(m, Number(x)) : m), 0) + 1;
}

/** The newest packet written by a Send, if any. */
export function lastPacket(s: Session): PacketInfo | undefined {
  const n = nextPacketNumber(s) - 1;
  if (n < 1) return undefined;
  const dir = join(s.dir, "packets", String(n));
  if (!existsSync(join(dir, "meta.json"))) return undefined;
  return { dir, text: readFileSync(join(dir, "packet.md"), "utf8"), meta: JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")) };
}

async function fitPng(png: Buffer): Promise<Buffer> {
  const img = await loadImage(png);
  const k = Math.min(1, pixelScale({ x: 0, y: 0, w: img.width, h: img.height }));
  if (k >= 1) return png;
  const c = createCanvas(Math.round(img.width * k), Math.round(img.height * k));
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return c.encode("png");
}

export async function writePacket(s: Session, runner: RoundRunner, o: PacketOptions): Promise<PacketInfo> {
  const t = o.t ?? Date.now();
  const since = o.since ?? 0;
  const ctx = await runner.context(s);
  const st = s.state;
  const page = ctx.page;
  const pageH = PAGE_WIDTH / page.aspect;
  mkdirSync(o.dir, { recursive: true });

  // marks: strokes since the pick (all of them without a pick), plus an Examine lasso drawn after it
  const picked = pickTime(st, page.id);
  const fresh = strokesSincePick(st, page.id);
  const freshIds = new Set(fresh.map((x) => x.id));
  const lasso = ctx.selections.filter((x) => picked === undefined || x.t1 > picked).slice(-1);
  let bbox: BBox | undefined;
  for (const x of fresh) bbox = union(bbox, strokeBox(x));
  for (const x of lasso) bbox = union(bbox, polygonBox(x.polygon));
  // on a reference page, marks that reach past the subject are cropped with it (see cropFor)
  const subject = ctx.refPng && !page.underlay ? await subjectBox(ctx.refPng, page.aspect) : undefined;
  const crop = cropFor(bbox, pageH, CROP, subject);
  const rect: Rect = crop ?? { x: 0, y: 0, w: PAGE_WIDTH, h: pageH };
  const scale = crop ? pixelScale(crop) : Math.min(o.longSide / Math.max(PAGE_WIDTH, pageH), pixelScale(rect, CROP));
  const groups = ctx.fused.groups.filter((g) => g.strokeIds.some((id) => freshIds.has(id)));
  const background = {
    ...(ctx.refPng ? { refPng: ctx.refPng } : {}),
    ...(ctx.underlayPng ? { underlayPng: ctx.underlayPng } : {}),
    images: placedPictures(s, page.id),
  };
  const hasBackground = !!(ctx.refPng || ctx.underlayPng || background.images.length);
  const markup = await renderRegion({
    page,
    rect,
    scale,
    strokes: fresh,
    ...background,
    underlayOpacity: page.underlay?.opacity ?? 1,
    boxes: groups.map((g) => ({ n: g.n, bbox: g.bbox })),
    lassos: lasso.map((x) => x.polygon),
  });
  const clean = await renderRegion({ page, rect, scale, strokes: hasBackground ? [] : fresh, ...background, underlayOpacity: 1 });
  writeFileSync(join(o.dir, "markup.png"), markup);
  writeFileSync(join(o.dir, "clean.png"), clean);
  writeFileSync(join(o.dir, "page.png"), ctx.snapshotPng);
  const under = page.underlay && optionImage(s, page.underlay.optionId);
  const targetSrc = under && join(s.dir, under);
  const images = ["markup.png", "clean.png"];
  if (targetSrc && existsSync(targetSrc)) {
    writeFileSync(join(o.dir, "target.png"), await fitPng(readFileSync(targetSrc)));
    images.push("target.png");
  }

  // ---- packet.md ----
  const L: string[] = [];
  const pageIndex = st.pages.findIndex((p) => p.id === page.id);
  L.push(o.n === null ? `# LivePad: current page (not sent; a live look)` : `# LivePad packet ${o.n}`);
  L.push("");
  L.push(`Project: ${st.project ?? "(none)"}. Session: "${st.title}" (${st.id}).`);
  L.push(`Page ${pageIndex + 1} of ${st.pages.length}${page.title ? `: "${page.title}"` : ""} (page ${page.id}, ${PAGE_WIDTH} x ${Math.round(pageH)} units).`);
  L.push(`${o.n === null ? "Rendered" : "Sent"} ${new Date(t).toLocaleDateString("en-AU")} ${clock(t)}.`);
  if (o.note) L.push(`Note with Send: ${o.note}`);
  if (page.refImage) L.push(`Reference image (what he drew over): ${join(s.dir, page.refImage)}`);
  if (page.underlay) L.push(`Picked option under the strokes: ${page.underlay.optionId} at opacity ${page.underlay.opacity}; strokes before the pick are left out of markup.png.`);
  L.push(`${fresh.length} new stroke${fresh.length === 1 ? "" : "s"}${picked !== undefined ? " since the pick" : ""}${lasso.length ? ", 1 Examine lasso (dashed outline)" : ""}.`);
  L.push("");
  L.push(`## What he said${since ? " since the previous Send" : ""}`);
  const said = st.segments.filter((x) => x.final && !(x.edited && x.text.trim() === "") && x.t1 > since);
  if (said.length === 0) L.push("(nothing said)");
  for (const seg of said) {
    const ago = Math.max(0, Math.round((t - seg.t0) / 1000));
    L.push(`- ${clock(seg.t0)} (${ago} s before ${o.n === null ? "now" : "Send"})${seg.src === "typed" ? " typed" : ""}: "${seg.text}"${seg.edited ? " (he corrected the words)" : ""}`);
  }
  L.push("");
  L.push("## Intents (pen + speech fused; G numbers match the boxes on markup.png)");
  const saidIds = new Set(said.map((x) => x.id));
  const intents = ctx.fused.intents.filter((i) => i.strokeIds.some((id) => freshIds.has(id)) || i.segmentIds.some((id) => saidIds.has(id)));
  L.push(intents.length ? intentsAsText({ ...ctx.fused, intents }) : "No new pen or speech.");
  L.push("Rule: strokes give geometry (where, how big, what angle); words give content and style.");
  L.push("");
  const round = [...st.rounds].reverse().find((r) => r.pageId === page.id);
  if (round) {
    L.push(`## Generated options on this page (round ${round.id}, ${round.mode})`);
    for (const x of round.options) L.push(`- slot ${x.slot} ${x.id} ${x.status} ${x.source}${x.prompt ? `: ${x.prompt}` : ""}${x.image ? ` -> ${join(s.dir, x.image)}` : ""}`);
    L.push("");
  }
  L.push("## Files");
  const where = crop ? `crop of page units x ${Math.round(crop.x)}-${Math.round(crop.x + crop.w)}, y ${Math.round(crop.y)}-${Math.round(crop.y + crop.h)}` : "whole page";
  L.push(`- ${join(o.dir, "markup.png")}: ${hasBackground ? "the reference/picked option" : "blank paper"} with the new strokes and numbered group boxes (${where}).`);
  L.push(`- ${join(o.dir, "clean.png")}: ${hasBackground ? "the same region without his strokes" : "the same strokes without boxes"}.`);
  if (images.includes("target.png")) L.push(`- ${join(o.dir, "target.png")}: the generated option he picked (the look he is after).`);
  L.push(`- ${join(o.dir, "page.png")}: the whole page with every stroke (${o.longSide} px long side; not attached, open it if you need context).`);
  L.push(`- ${join(o.dir, "packet.md")}: this text.`);
  const text = L.join("\n");
  const meta: PacketMeta = { n: o.n, t, sessionId: s.id, pageId: page.id, crop, images };
  if (o.note) meta.note = o.note;
  writeFileSync(join(o.dir, "packet.md"), text + "\n");
  writeFileSync(join(o.dir, "meta.json"), JSON.stringify(meta, null, 2) + "\n");
  return { dir: o.dir, text, meta };
}

export type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/** MCP tool result for a packet: packet.md, then up to maxImages images (markup, clean, target) read from disk. */
export function packetContent(p: PacketInfo, maxImages: number): Content[] {
  const imgs = p.meta.images.slice(0, maxImages).filter((f) => existsSync(join(p.dir, f)));
  return [
    { type: "text", text: `${p.text}\n\nAttached in order: ${imgs.join(", ")}.` },
    ...imgs.map((f) => ({ type: "image" as const, data: readFileSync(join(p.dir, f)).toString("base64"), mimeType: "image/png" })),
  ];
}
