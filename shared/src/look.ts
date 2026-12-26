// Ink look shared by every renderer that draws strokes: the web canvas, server frames and
// snapshots. Android mirrors it in LP.HIGHLIGHTER_ALPHA and LocalRender; its unit tests read
// fixtures/look-ink.json, which must carry the same value (shared/test/look.test.ts).

/** Highlighter opacity over the page. */
export const HIGHLIGHTER_ALPHA = 0.4;

/** Round 5: how strong old ink that is showing is drawn where nothing moves (frames, thumbs, exports, Reduce Motion). */
export const OLD_INK_STILL = 0.35;
/** Round 5: on screen it ebbs between these, one breath in OLD_INK_EBB_MS. */
export const OLD_INK_EBB = [0.2, 0.55] as const;
export const OLD_INK_EBB_MS = 3000;
