// Old ink looks old: its own canvas fades slowly between two strengths, one breath in 3 s (decision 12). Only
// the opacity moves, so nothing is drawn again. It holds still while the pen is down and for a second after,
// and stops when the app is not in front. With Reduce Motion it never moves and is drawn dashed instead.
import { OLD_INK_EBB, OLD_INK_EBB_MS, OLD_INK_STILL } from "../../../shared/src/look.js";

export const HOLD_AFTER_MS = 1000;

/** What the old ink does now. */
export function ebbMode(s: { any: boolean; reduced: boolean; penDown: boolean; sincePenMs: number; front: boolean }): "off" | "dashed" | "hold" | "breathe" {
  if (!s.any) return "off";
  if (s.reduced) return "dashed";
  return s.penDown || s.sincePenMs < HOLD_AFTER_MS || !s.front ? "hold" : "breathe";
}

export class Ebb {
  private mode: ReturnType<typeof ebbMode> = "off";
  private anim: Animation | undefined;

  constructor(private el: HTMLElement) {}

  set(mode: ReturnType<typeof ebbMode>): void {
    if (mode === this.mode) return;
    this.mode = mode;
    const [low, high] = OLD_INK_EBB;
    const now = Number(getComputedStyle(this.el).opacity) || low;
    this.anim?.cancel();
    this.anim = undefined;
    this.el.style.opacity = String(mode === "dashed" ? OLD_INK_STILL : low);
    if (mode === "hold") this.anim = this.el.animate?.([{ opacity: now }, { opacity: low }], { duration: 250, easing: "ease-out" });
    if (mode === "breathe") this.anim = this.el.animate?.([{ opacity: now }, { opacity: high }, { opacity: low }], { duration: OLD_INK_EBB_MS, easing: "ease-in-out" });
    if (mode === "breathe" && this.anim)
      this.anim.onfinish = () => {
        // from here on it starts at the low end every time
        this.anim = this.el.animate([{ opacity: low }, { opacity: high }], { duration: OLD_INK_EBB_MS / 2, easing: "ease-in-out", direction: "alternate", iterations: Infinity });
      };
  }
}
