// Round 7: pictures the AI put up for him to look at. What counts as his answer, the same on every side.
// Kotlin mirror: core/ReviewSets.kt.
import { shownImages, strokesForAi } from "./layers.js";
import type { Page, Segment, SessionState, Verdict } from "./protocol.js";

/** The pages of a set, in the order they were put up. */
export function setPages(state: SessionState, setId: string): Page[] {
  return state.pages.filter((p) => p.review?.setId === setId).sort((a, b) => a.review!.n - b.review!.n);
}

/** Session time of the newest mark on the page: ink that shows, or a picture he placed. 0 for none. */
export function lastMark(state: SessionState, pageId: string): number {
  let t = 0;
  for (const s of strokesForAi(state, pageId)) t = Math.max(t, s.points.at(-1)?.t ?? 0);
  for (const i of shownImages(state, pageId)) t = Math.max(t, i.t);
  return t;
}

/**
 * His answer to a picture. The tap counts, but marks made after "Good as is" mean it is not, and marks
 * with no tap mean change. Words alone decide nothing: he may be saying that it is fine.
 */
export function verdictOf(state: SessionState, page: Page): Verdict | undefined {
  const r = page.review;
  if (!r) return undefined;
  const mark = lastMark(state, page.id);
  if (r.verdict === "good" && mark > (r.verdictT ?? 0)) return "change";
  return r.verdict ?? (mark > 0 ? "change" : undefined);
}

/** What he said or typed while the page was open, in order; emptied lines are left out. */
export function pageWords(state: SessionState, pageId: string): Segment[] {
  return state.segments.filter((s) => s.pageId === pageId && s.final && s.text.trim() !== "").sort((a, b) => a.t0 - b.t0);
}
