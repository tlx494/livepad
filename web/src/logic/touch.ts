// What a finger does on the page, the same rule as Android's core/TouchRule.kt: one finger uses the tool,
// two fingers move and zoom, and a hand resting beside the pen does nothing.

/** A finger this soon after the pen touched or hovered is a palm. */
export const PALM_MS = 700;
/** How far (CSS px) the first finger may have moved for a second finger still to mean a pinch. */
export const PINCH_SLOP = 12;

export function touchDown(o: { fingers: number; penDown: boolean; sincePenMs: number }): "tool" | "pan" | "ignore" {
  if (o.penDown) return "ignore";
  if (o.fingers >= 2) return "pan";
  return o.sincePenMs < PALM_MS ? "ignore" : "tool";
}

export function secondFingerPans(movedPx: number): boolean {
  return movedPx <= PINCH_SLOP;
}
