// Things Claude (via MCP) or the HTTP API do to a session from outside the
// drawing clients: push a reference page, push an option image.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import type { Option, Page, Round } from "../../../shared/src/protocol.js";
import { newId } from "../ids.js";
import { openPicture } from "../render/open.js";
import type { Session } from "../session/session.js";

/** Decode any PNG/JPEG/WebP, cap its long side, re-encode as PNG. */
export async function normalizeImage(bytes: Buffer, maxLongSide = 2048): Promise<{ png: Buffer; width: number; height: number }> {
  const img = await openPicture(bytes);
  const k = Math.min(1, maxLongSide / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * k));
  const h = Math.max(1, Math.round(img.height * k));
  const c = createCanvas(w, h);
  c.getContext("2d").drawImage(img, 0, 0, w, h);
  return { png: await c.encode("png"), width: w, height: h };
}

/** New page with the image as its background; clients switch to it when the pen is idle. */
export async function pushReference(s: Session, bytes: Buffer, title?: string): Promise<Page> {
  const { png, width, height } = await normalizeImage(bytes);
  const refId = newId("ref");
  mkdirSync(join(s.dir, "refs"), { recursive: true });
  writeFileSync(join(s.dir, "refs", `${refId}.png`), png);
  const page: Page = { id: newId("pg"), aspect: Math.round((width / height) * 10000) / 10000, refImage: `refs/${refId}.png` };
  if (title) page.title = title;
  s.record({ v: 1, type: "ref.pushed", page });
  return page;
}

/** Add an image Claude made to the options strip (newest round on the current page, or a new round). */
export async function pushOption(s: Session, bytes: Buffer, note?: string): Promise<Option> {
  const { png } = await normalizeImage(bytes);
  const pageId = s.state.currentPageId;
  let round = s.state.rounds[s.state.rounds.length - 1];
  if (!round || round.pageId !== pageId) {
    const r: Round = { id: newId("rd"), pageId, mode: "refine", t: Date.now(), options: [] };
    s.record({ v: 1, type: "round.started", round: r });
    round = r;
  }
  const optId = newId("op");
  const rel = `gens/${round.id}/${optId}.png`;
  mkdirSync(join(s.dir, "gens", round.id), { recursive: true });
  writeFileSync(join(s.dir, rel), png);
  const slot = round.options.reduce((m, o) => Math.max(m, o.slot + 1), 0);
  const option: Option = { id: optId, roundId: round.id, slot, status: "ready", image: rel, source: "claude" };
  if (note) option.prompt = note;
  s.record({ v: 1, type: "option.ready", roundId: round.id, option });
  return option;
}
