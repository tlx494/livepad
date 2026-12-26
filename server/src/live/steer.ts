// The sliders of a page (docs/architecture-review-5.md, decisions 2 to 5): pure rules, no model and no
// clock. What he does is the shared reducer's (shared/src/steer.ts); what the AI answers goes through
// here, and the rules hold whatever it says:
// - a locked or touched slider keeps its name and value;
// - names stay unless a replacement is asked for, and then at most one a reading (more after a pick);
// - ends are one or two words; no two sliders say the same thing; one he took out does not come back by itself.
import { STEER_MAX_MENU, STEER_MAX_SLIDERS, type Slider, type Steer } from "../../../shared/src/protocol.js";
import type { MoodReading } from "../providers/types.js";

/** how many the AI puts in the row at first */
export const FIRST_SHOWN = 4;
type Ends = { low: string; high: string };

export const pct = (n: number) => Math.max(0, Math.min(100, Math.round(Number.isFinite(n) ? n : 50)));

/** One end as the row shows it: at most two plain words, or undefined if nothing is left. */
export function cleanEnd(s: string): string | undefined {
  const w = s
    .replace(/[^\p{L}\p{N}' -]/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .join(" ")
    .replace(/ (and|or|of|to|the|a|an|in|on|with|but|very)$/i, "");
  if (!w) return undefined;
  // "70s poster" and "Art Deco" keep their capitals; "Calm" does not need one
  return /^\p{Lu}\p{Ll}+$/u.test(w) ? w.toLowerCase() : w;
}

const FILLER = new Set(["very", "too", "more", "less", "the", "and", "not"]);
/** calm, calmer, calmness */
const akin = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));
const stems = (s: string) =>
  s
    .toLowerCase()
    .split(/[\s-]+/)
    .filter((w) => w.length > 2 && !FILLER.has(w));

/** The same slider in other words: an end in common, either way round. */
export function near(a: Ends, b: Ends): boolean {
  const x = [...stems(a.low), ...stems(a.high)];
  return [...stems(b.low), ...stems(b.high)].some((w) => x.some((v) => akin(v, w)));
}

const same = (a: Ends, b: Ends) => a.low.toLowerCase() === b.low.toLowerCase() && a.high.toLowerCase() === b.high.toLowerCase();

function cleanPair<T extends Ends>(p: T): T | undefined {
  const low = cleanEnd(p.low);
  const high = cleanEnd(p.high);
  if (!low || !high || near({ low, high: "" }, { low: high, high: "" })) return undefined;
  return { ...p, low, high };
}

function toMenu(out: Slider[], st: Steer): Steer["menu"] {
  return [...out.map(({ id, low, high }) => ({ id, low, high })), ...st.menu].slice(0, STEER_MAX_MENU);
}

/** An option was picked: what he asked for is in the picture now, so every slider starts again from where it stands. */
export function onPick(st: Steer): Steer {
  const next = structuredClone(st);
  for (const sl of next.sliders) {
    sl.read = sl.value;
    if (!sl.locked) sl.touched = false;
  }
  return next;
}

/** The AI's amount for this round. hold: he set it himself and this round uses his value. */
export function autoChange(st: Steer, auto: number, hold = false): Steer {
  const a = pct(auto);
  const value = st.change.locked || hold ? st.change.value : a;
  if (a === st.change.auto && value === st.change.value) return st;
  return { ...st, change: { ...st.change, auto: a, value } };
}

export interface MergeOptions {
  newId: () => string;
  /** pairs he took out of the row himself */
  removed?: Ends[];
  /** how many untouched sliders may be replaced (default 1) */
  swaps?: number;
}

/** A reading, as far as the rules let it through. */
export function mergeReading(st: Steer, r: MoodReading, o: MergeOptions): Steer {
  const next = structuredClone(st);
  delete next.reading;
  const first = st.mood === undefined && st.sliders.length === 0;
  const answered = r.sliders.map(cleanPair).filter((x): x is NonNullable<typeof x> => !!x);
  const find = (sl: Slider) => answered.find((x) => x.id === sl.id) ?? answered.find((x) => same(x, sl));
  const used = new Set<(typeof answered)[number]>();
  for (const sl of next.sliders) {
    const a = find(sl);
    if (a) used.add(a);
    // `read` stands still while he holds the slider, so what he asked for keeps its strength
    if (!a || sl.touched || sl.locked) continue;
    const v = pct(a.value);
    if (Math.abs(v - sl.value) < 5) continue;
    sl.value = v;
    sl.read = v;
  }
  const wanted = answered.filter((x) => !used.has(x) && !st.sliders.some((s) => s.id === x.id) && !(o.removed ?? []).some((y) => near(x, y)));
  const fits = (x: Ends, but?: Slider) => !next.sliders.some((s) => s !== but && near(s, x));
  const make = (x: (typeof answered)[number]): Slider => {
    const had = st.menu.find((m) => same(m, x));
    return { id: had?.id ?? o.newId(), low: x.low, high: x.high, value: pct(x.value), read: pct(x.value), touched: false, locked: false };
  };
  if (first) {
    // an answer with a menu and no row still gives him a row
    const spare = wanted.length ? [] : r.menu.map((m) => cleanPair({ ...m, value: 50 })).filter((x): x is NonNullable<typeof x> => !!x);
    for (const x of [...wanted, ...spare]) if (next.sliders.length < FIRST_SHOWN && fits(x)) next.sliders.push(make(x));
  } else {
    let swaps = o.swaps ?? 1;
    for (const [i, sl] of next.sliders.entries()) {
      if (swaps <= 0) break;
      if (sl.touched || sl.locked || sl.custom || find(sl)) continue;
      const k = wanted.findIndex((x) => fits(x, sl));
      if (k < 0) continue;
      next.sliders[i] = make(wanted.splice(k, 1)[0]!);
      next.menu = toMenu([sl], next);
      swaps--;
    }
  }
  const menu: Steer["menu"] = [];
  const offer = (x: Ends & { id?: string }) => {
    if (menu.length >= STEER_MAX_MENU || next.sliders.some((s) => near(s, x)) || menu.some((m) => near(m, x))) return;
    menu.push({ id: x.id ?? next.menu.find((m) => same(m, x))?.id ?? o.newId(), low: x.low, high: x.high });
  };
  // what he took out himself stays on offer; then the AI's; then what was there
  for (const m of next.menu) if ((o.removed ?? []).some((y) => same(m, y))) offer(m);
  for (const x of r.menu) {
    const c = cleanPair(x);
    if (c) offer({ low: c.low, high: c.high });
  }
  for (const m of next.menu) offer(m);
  next.menu = menu;
  const mood = r.mood.trim().replace(/[.\s]+$/, "").split(/\s+/).slice(0, 8).join(" ").replace(/,$/, "");
  if (mood) next.mood = mood;
  else if (first) next.mood = "";
  return next;
}

/** The slider he typed, with the two ends the AI gave it. A full row makes room among what he has not touched. */
export function addCustom(st: Steer, id: string, r: { low: string; high: string; value: number }): Steer {
  const p = cleanPair(r);
  if (!p || st.sliders.some((x) => x.id === id)) return st;
  const next = structuredClone(st);
  const v = pct(r.value);
  const sl: Slider = { id, low: p.low, high: p.high, value: v, read: v, touched: false, locked: false, custom: true };
  next.menu = next.menu.filter((m) => !same(m, p));
  if (next.sliders.length < STEER_MAX_SLIDERS) next.sliders.push(sl);
  else {
    const i = next.sliders.map((x) => !x.touched && !x.locked && !x.custom).lastIndexOf(true);
    if (i < 0) next.menu = toMenu([sl], next);
    else next.menu = toMenu(next.sliders.splice(i, 1, sl), next);
  }
  return next;
}

export interface Ask {
  low: string;
  high: string;
  value: number;
  /** "much calmer" said without grammar: "much more calm" */
  say: string;
}

const strength = (d: number) => (d < 8 ? "" : d < 20 ? "slightly" : d < 40 ? "clearly" : d < 65 ? "much" : "extremely");

/** What the sliders ask of the picture, in words with their strength; those that ask nothing are left out. */
export function asks(sliders: Slider[]): Ask[] {
  const out: Ask[] = [];
  for (const sl of sliders) {
    const d = sl.value - sl.read;
    const end = d > 0 ? sl.high : sl.low;
    const other = d > 0 ? sl.low : sl.high;
    const s = strength(Math.abs(d));
    if (s) out.push({ low: sl.low, high: sl.high, value: sl.value, say: `${s} more ${end}, ${sl.value <= 12 || sl.value >= 88 ? `as ${end} as it can be, nothing ${other} left` : `less ${other}`}` });
    else if (sl.locked || sl.touched) {
      const at = sl.value < 35 ? sl.low : sl.value > 65 ? sl.high : `halfway between ${sl.low} and ${sl.high}`;
      out.push({ low: sl.low, high: sl.high, value: sl.value, say: `stay ${at}` });
    }
  }
  return out;
}

/** The sliders as a round used them, to tell whether they have moved since. */
export const asksKey = (a: Ask[]) => a.map((x) => `${x.low}|${x.high}|${x.value}|${x.say}`).join("\n");
