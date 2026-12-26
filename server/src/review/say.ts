// Round 7: what the AI answers under a picture: that it read the feedback, is at work on it, or is done.
import type { ReviewAiState } from "../../../shared/src/protocol.js";
import type { Page } from "../../../shared/src/protocol.js";
import { setPages } from "../../../shared/src/review.js";
import type { SessionStore } from "../session/store.js";
import type { ReviewSet, ReviewSets } from "./sets.js";
import { addToSet, type PictureIn } from "./show.js";

export const AI_STATES = ["seen", "working", "done"] as const satisfies readonly ReviewAiState[];
/** Longer than this does not fit under a picture. */
export const SAY_MAX = 400;

export interface Said {
  set: ReviewSet;
  /** the pictures the words were put under */
  pages: Page[];
  /** the new picture, when there is one */
  added?: Page;
}

/** [id]: "<setId>.<n>" for one picture, "<setId>" for all of them. Undefined when there is no such picture. */
export async function say(store: SessionStore, sets: ReviewSets, id: string, text: string, state: ReviewAiState, picture?: PictureIn, now = Date.now()): Promise<Said | undefined> {
  const [setId, n] = id.split(".") as [string, string | undefined];
  const set = sets.get(setId);
  const session = set && store.get(set.sessionId);
  if (!session) return undefined;
  const pages = setPages(session.state, setId).filter((p) => n === undefined || String(p.review!.n) === n);
  if (pages.length === 0) return undefined;
  // the new picture first: one that cannot be read leaves nothing said
  const added = picture && (await addToSet(session, sets, setId, picture, now));
  for (const p of pages) session.record({ v: 1, type: "review", pageId: p.id, ai: { text, state, t: now } });
  return { set, pages, ...(added ? { added } : {}) };
}
