// Round 6: a design's title follows what it shows until he types one himself.
import type { SessionState } from "./protocol.js";

/** What the apps call a new design: blank, "Untitled", or when it was made ("16 Dec, 1:02 am"). */
const MADE = /^(|untitled|(?=.*\d{1,2}[:.]\d{2}).{0,30})$/iu;

export function titleFollows(s: Pick<SessionState, "title" | "autoTitle">): boolean {
  return s.autoTitle ?? MADE.test((s.title ?? "").trim());
}
