// The sliders beside the options: which change may show at once, and what "More" does.
import { STEER_MAX_SLIDERS, type Slider, type Steer } from "../../../shared/src/protocol.js";

/** Changes when a row gets other words, or rows come or go; not when a handle moves. */
export function rowKey(s: Steer | undefined): string {
  return (s?.sliders ?? []).map((x) => `${x.id}|${x.low}|${x.high}`).join("\n");
}

/** The slider a new one takes the place of with the row full: the last he has not touched, else the last not locked. */
export function makeRoom(sliders: Slider[]): { full: boolean; replace?: string } {
  if (sliders.length < STEER_MAX_SLIDERS) return { full: false };
  const free = sliders.filter((x) => !x.locked);
  const out = free.filter((x) => !x.touched).at(-1) ?? free.at(-1);
  return { full: true, ...(out ? { replace: out.id } : {}) };
}

/** How far towards an end, in words for a screen reader: "70 % tense". */
export function towards(low: string, high: string, value: number): string {
  if (value === 50) return `${low} / ${high}`;
  return value > 50 ? `${(value - 50) * 2} % ${high}` : `${(50 - value) * 2} % ${low}`;
}
