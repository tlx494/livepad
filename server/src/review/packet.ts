// Round 7: one picture's feedback, as files another program can use without LivePad.
//   data/feedback/<project>/<setId>/<n>/v<version>/
//     marked.png   the whole page with his marks, and a numbered box round each group of them
//     clean.png    the same page without them, same size
//     close.png    his marks close up, when they cover a small part of the page
//     packet.json  everything as data (docs/protocol.md "Round 7")
//     packet.md    the same to read
// A version folder is written under another name and then renamed, so a reader never finds half of one.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { shownImages, shownInk, shownUnderlay } from "../../../shared/src/layers.js";
import { PAGE_WIDTH, type Page, type Verdict } from "../../../shared/src/protocol.js";
import { pageWords, setPages, verdictOf } from "../../../shared/src/review.js";
import type { FusionConfig } from "../config.js";
import { fuse, intentsAsText, polygonBox, strokeBox, union, type BBox } from "../fusion/fusion.js";
import { optionImage } from "../live/rounds.js";
import { cropFor, pixelScale, renderRegion, type Rect } from "../mcp/markup.js";
import { placedPictures } from "../render/placed.js";
import type { Session } from "../session/session.js";
import type { ReviewSet } from "./sets.js";

export interface FeedbackWords {
  text: string;
  /** when he began to say it */
  t: number;
  typed?: true;
  /** he put the words right by hand */
  corrected?: true;
}

export interface FeedbackMark {
  /** G<n> on marked.png and close.png */
  n: number;
  /** left, top, right, bottom as a share of the page, 0 to 1 */
  box: [number, number, number, number];
  /** what he said while he drew it */
  words?: string;
}

export interface FeedbackPacket {
  v: 1;
  event: "feedback";
  /** "<setId>.<n>": the same picture has the same id in every version */
  id: string;
  version: number;
  t: number;
  at: string;
  project: string;
  title: string;
  setId: string;
  n: number;
  of: number;
  /** how many pictures of the set he has answered, marked or talked about */
  answered: number;
  /** the picture's name on the page */
  picture?: string;
  /** the file it was made from; absent for a page he added himself */
  source?: string;
  pageId: string;
  sessionId: string;
  /** good: leave it. change: build what the marks and words say. null: he only said something */
  verdict: Verdict | null;
  /** all he said about this picture, in one line */
  text: string;
  words: FeedbackWords[];
  marks: FeedbackMark[];
  /** he took everything back: what an earlier version asked for no longer holds */
  withdrawn: boolean;
  /** what it was made from, in short: the same key means the same feedback */
  key: string;
  dir: string;
  files: { marked: string; clean: string; close?: string; text: string };
}

/** What of a page counts as feedback. The same string means nothing new to tell. */
export function feedbackKey(s: Session, page: Page): string {
  const st = s.state;
  const ink = shownInk(st, page.id);
  const what = [
    verdictOf(st, page) ?? null,
    [...ink.old, ...ink.fresh].map((x) => x.id),
    shownImages(st, page.id).map((i) => [i.id, i.x, i.y, i.w, i.h, i.rot, i.z]),
    shownUnderlay(page)?.optionId ?? null,
    st.selections.filter((x) => x.pageId === page.id).map((x) => x.id),
    pageWords(st, page.id).map((w) => [w.id, w.text]),
  ];
  return what.every((x) => x === null || (Array.isArray(x) && x.length === 0)) ? "" : createHash("sha256").update(JSON.stringify(what)).digest("hex").slice(0, 16);
}

/** A folder name from a project's name, one that cannot lead anywhere else. */
export function folderName(project: string): string {
  return project.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "project";
}

export function pictureDir(root: string, set: ReviewSet, n: number): string {
  return join(root, folderName(set.project), set.id, String(n));
}

const LONG_SIDE = 1568;
const clock = (t: number) => new Date(t).toLocaleTimeString("en-AU", { hour12: false });
const readIf = (p: string | undefined) => (p && existsSync(p) ? readFileSync(p) : undefined);

export async function writeFeedback(s: Session, page: Page, set: ReviewSet, root: string, version: number, fusion: FusionConfig, now = Date.now()): Promise<FeedbackPacket> {
  const st = s.state;
  const review = page.review!;
  const pageH = PAGE_WIDTH / page.aspect;
  // everything from the state is read before the first await: he may go on drawing meanwhile
  const ink = shownInk(st, page.id);
  const strokes = [...ink.old, ...ink.fresh];
  const selections = st.selections.filter((x) => x.pageId === page.id);
  const words = pageWords(st, page.id);
  const fused = fuse({ strokes, selections, segments: words, now }, fusion);
  const verdict = verdictOf(st, page) ?? null;
  const pages = setPages(st, set.id);
  const answered = pages.filter((p) => feedbackKey(s, p) !== "").length;
  const listed = set.pictures.find((p) => p.pageId === page.id);
  const under = shownUnderlay(page);
  const underRel = under && optionImage(s, under.optionId);
  const refPng = readIf(page.refImage && join(s.dir, page.refImage));
  const underlayPng = readIf(underRel && join(s.dir, underRel));
  const placed = placedPictures(s, page.id);
  const key = feedbackKey(s, page);

  const whole: Rect = { x: 0, y: 0, w: PAGE_WIDTH, h: pageH };
  const base = { page, ...(refPng ? { refPng } : {}), ...(underlayPng ? { underlayPng, underlayOpacity: under!.opacity } : {}) };
  const marks = { strokes, images: placed, boxes: fused.groups.map((g) => ({ n: g.n, bbox: g.bbox })), lassos: selections.map((x) => x.polygon) };
  const scale = Math.min(LONG_SIDE / Math.max(PAGE_WIDTH, pageH), pixelScale(whole));
  let bbox: BBox | undefined;
  for (const x of strokes) bbox = union(bbox, strokeBox(x));
  for (const x of selections) bbox = union(bbox, polygonBox(x.polygon));
  const crop = cropFor(bbox, pageH);

  const dir = join(pictureDir(root, set, review.n), `v${version}`);
  const tmp = `${dir}.part`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  writeFileSync(join(tmp, "marked.png"), await renderRegion({ ...base, rect: whole, scale, ...marks }));
  writeFileSync(join(tmp, "clean.png"), await renderRegion({ ...base, rect: whole, scale, strokes: [] }));
  if (crop) writeFileSync(join(tmp, "close.png"), await renderRegion({ ...base, rect: crop, scale: pixelScale(crop), ...marks }));

  const share = (b: BBox): FeedbackMark["box"] => [b[0] / PAGE_WIDTH, b[1] / pageH, b[2] / PAGE_WIDTH, b[3] / pageH].map((x) => Math.round(Math.max(0, Math.min(1, x)) * 1000) / 1000) as FeedbackMark["box"];
  const packet: FeedbackPacket = {
    v: 1,
    event: "feedback",
    id: `${set.id}.${review.n}`,
    version,
    t: now,
    at: new Date(now).toISOString(),
    project: set.project,
    title: set.title,
    setId: set.id,
    n: review.n,
    of: pages.length,
    answered,
    ...(page.title ? { picture: page.title } : {}),
    ...(listed ? { source: listed.source } : {}),
    pageId: page.id,
    sessionId: s.id,
    verdict,
    text: words.map((w) => w.text.trim()).join(" "),
    words: words.map((w) => ({ text: w.text, t: w.t0, ...(w.src === "typed" ? { typed: true as const } : {}), ...(w.edited ? { corrected: true as const } : {}) })),
    marks: fused.groups.map((g) => {
      const ids = new Set(g.strokeIds);
      const intent = fused.intents.find((i) => i.strokeIds.some((id) => ids.has(id)) && i.segmentIds.length > 0);
      const said = intent && fused.utterances.filter((u) => intent.segmentIds.includes(u.segmentId)).map((u) => u.text).join(" ");
      return { n: g.n, box: share(g.bbox), ...(said ? { words: said } : {}) };
    }),
    withdrawn: key === "",
    key,
    dir,
    files: { marked: join(dir, "marked.png"), clean: join(dir, "clean.png"), ...(crop ? { close: join(dir, "close.png") } : {}), text: join(dir, "packet.md") },
  };
  writeFileSync(join(tmp, "packet.json"), JSON.stringify(packet, null, 2) + "\n");
  writeFileSync(join(tmp, "packet.md"), asText(packet, intentsAsText(fused)));
  rmSync(dir, { recursive: true, force: true });
  renameSync(tmp, dir);
  return packet;
}

function asText(p: FeedbackPacket, intents: string): string {
  const L = [`# Feedback ${p.id}, version ${p.version}`, ""];
  L.push(`Project ${p.project}, "${p.title}". Picture ${p.n} of ${p.of}${p.picture ? `: "${p.picture}"` : ""}. ${new Date(p.t).toLocaleDateString("en-AU")} ${clock(p.t)}.`);
  L.push(p.source ? `Made from ${p.source}` : "A page he added himself.");
  L.push("");
  const verdict = p.verdict === "good" ? "Good as is." : p.verdict === "change" ? "Change this." : "No answer tapped; read the words.";
  L.push(p.withdrawn ? "He took everything back. What an earlier version asked for no longer holds." : verdict);
  if (p.version > 1 && !p.withdrawn) L.push("This replaces the versions before it: it holds all of his marks and words, not only the new ones.");
  L.push("", "## What he said");
  if (p.words.length === 0) L.push("(nothing)");
  for (const w of p.words) L.push(`- ${clock(w.t)}${w.typed ? " typed" : ""}: "${w.text}"${w.corrected ? " (he corrected the words)" : ""}`);
  L.push("", "## His marks (G numbers are the boxes on the pictures; boxes are left, top, right, bottom, 0 to 1)");
  if (p.marks.length === 0) L.push("(none)");
  for (const m of p.marks) L.push(`- G${m.n} at ${m.box.join(", ")}${m.words ? `, while saying "${m.words}"` : ""}`);
  if (p.marks.length) L.push("", intents, "Marks say where, how big and at what angle; words say what.");
  L.push("", "## Files", `- ${p.files.marked}`, `- ${p.files.clean}`);
  if (p.files.close) L.push(`- ${p.files.close}`);
  return L.join("\n") + "\n";
}
