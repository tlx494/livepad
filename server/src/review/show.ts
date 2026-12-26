// Round 7: put pictures up for him. One design per set, one page per picture, each the page's reference, so
// his pen draws straight on it. Live is off: these pictures are to be judged, not turned into options.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { Page } from "../../../shared/src/protocol.js";
import { setPages } from "../../../shared/src/review.js";
import { newId } from "../ids.js";
import { normalizeImage } from "../live/actions.js";
import type { Session } from "../session/session.js";
import type { SessionStore } from "../session/store.js";
import type { ReviewSet, ReviewSets, SetPicture } from "./sets.js";

export interface PictureIn {
  /** absolute path of a PNG, JPEG or WebP */
  path: string;
  title?: string;
}

export const MAX_PICTURES = 30;

/** A file that is not there or not a picture; the message names it. */
export class BadPicture extends Error {}

interface Ready extends PictureIn {
  png: Buffer;
  page: Page;
  refId: string;
}

/** "02-kitchen_dusk.png" reads "Kitchen dusk". */
export function titleFrom(path: string): string {
  const words = basename(path, extname(path)).replace(/[-_]+/g, " ").replace(/^\d+\s+/, "").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : "";
}

async function ready(p: PictureIn, setId: string, n: number): Promise<Ready> {
  let made: Awaited<ReturnType<typeof normalizeImage>>;
  try {
    made = await normalizeImage(readFileSync(p.path));
  } catch (e) {
    throw new BadPicture(`${p.path}: ${(e as NodeJS.ErrnoException).code === "ENOENT" ? "no such file" : "not a PNG, JPEG or WebP picture"}`);
  }
  const refId = newId("ref");
  const page: Page = { id: newId("pg"), aspect: Math.round((made.width / made.height) * 10000) / 10000, refImage: `refs/${refId}.png`, review: { setId, n } };
  const title = p.title?.trim() || titleFrom(p.path);
  if (title) page.title = title;
  return { ...p, png: made.png, page, refId };
}

function write(s: Session, r: Ready): void {
  mkdirSync(join(s.dir, "refs"), { recursive: true });
  writeFileSync(join(s.dir, "refs", `${r.refId}.png`), r.png);
}

function listed(r: Ready): SetPicture {
  return { n: r.page.review!.n, pageId: r.page.id, source: r.path, ...(r.page.title ? { title: r.page.title } : {}) };
}

/** Every picture is read before anything is made, so a bad file leaves nothing behind. */
export async function showSet(store: SessionStore, sets: ReviewSets, project: string, title: string, pictures: PictureIn[], now = Date.now()): Promise<{ set: ReviewSet; session: Session }> {
  const id = newId("set");
  const all: Ready[] = [];
  for (const [i, p] of pictures.entries()) all.push(await ready(p, id, i + 1));
  const session = store.create({ title, project, firstPage: all[0]!.page });
  for (const r of all) write(session, r);
  for (const r of all.slice(1)) session.record({ v: 1, type: "ref.pushed", page: r.page });
  session.record({ v: 1, type: "op", op: { v: 1, type: "live.set", on: false }, rev: 0, by: "server" });
  const set: ReviewSet = { id, sessionId: session.id, project, title, t: now, pictures: all.map(listed) };
  sets.add(set);
  return { set, session };
}

/** One more picture at the end of a set: what was built after his feedback. */
export async function addToSet(session: Session, sets: ReviewSets, setId: string, picture: PictureIn, now = Date.now()): Promise<Page> {
  const n = Math.max(0, ...setPages(session.state, setId).map((p) => p.review!.n)) + 1;
  const r = await ready(picture, setId, n);
  write(session, r);
  session.record({ v: 1, type: "ref.pushed", page: r.page });
  sets.addPicture(setId, listed(r), now);
  return r.page;
}
