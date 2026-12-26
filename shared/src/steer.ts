// Round 5: the sliders' reducer. What the AI does with them is the server's (server/src/live/).
import type { OpMessage, SessionState, Slider, Steer } from "./protocol.js";
import { STEER_MAX_MENU, STEER_MAX_SLIDERS } from "./protocol.js";

/** A page's sliders before the AI has looked: only "how much to change", in the middle. */
export function newSteer(pageId: string): Steer {
  return { pageId, change: { value: 50, locked: false, auto: 50 }, sliders: [], menu: [] };
}

export function steerOf(state: SessionState, pageId: string): Steer | undefined {
  return state.steers?.find((s) => s.pageId === pageId);
}

/** Put a whole set in place (the `steer` message). Sets of pages that are gone are ignored. */
export function putSteer(state: SessionState, steer: Steer): void {
  if (!state.pages.some((p) => p.id === steer.pageId)) return;
  state.steers = [...(state.steers ?? []).filter((s) => s.pageId !== steer.pageId), steer];
}

type SteerOp = Extract<OpMessage, { type: `steer.${string}` }>;

/**
 * The set after an op, or undefined when the op changes nothing. `steer.custom` changes nothing by itself:
 * the AI answers with the two ends and the server sends the new set. A locked slider is never replaced or
 * removed, and never moved; unlock it first.
 */
export function steerAfter(cur: Steer | undefined, op: SteerOp): Steer | undefined {
  const s = cur ?? newSteer(op.pageId);
  const withSlider = (id: string, f: (x: Slider) => Slider): Steer | undefined => {
    const old = s.sliders.find((x) => x.id === id);
    if (!old) return undefined;
    const next = f(old);
    if (next.value === old.value && next.touched === old.touched && next.locked === old.locked) return undefined;
    return { ...s, sliders: s.sliders.map((x) => (x.id === id ? next : x)) };
  };
  const toMenu = (gone: Slider, menu: Steer["menu"]) => [{ id: gone.id, low: gone.low, high: gone.high }, ...menu.filter((m) => m.id !== gone.id)].slice(0, STEER_MAX_MENU);
  switch (op.type) {
    case "steer.set": {
      if (op.slider) {
        const { id, value } = op.slider;
        return withSlider(id, (x) => ({ ...x, value, touched: true }));
      }
      if (op.change === undefined || (cur && s.change.value === op.change)) return undefined;
      return { ...s, change: { ...s.change, value: op.change } };
    }
    case "steer.lock":
      if (op.id === "change") return s.change.locked === op.locked ? undefined : { ...s, change: { ...s.change, locked: op.locked } };
      return withSlider(op.id, (x) => ({ ...x, locked: op.locked }));
    case "steer.reset":
      if (op.id === "change") return s.change.value === s.change.auto && !s.change.locked ? undefined : { ...s, change: { ...s.change, value: s.change.auto, locked: false } };
      return withSlider(op.id, (x) => ({ ...x, value: x.read, touched: false }));
    case "steer.use": {
      const m = s.menu.find((x) => x.id === op.menuId);
      if (!m || s.sliders.some((x) => x.id === m.id)) return undefined;
      const fresh: Slider = { id: m.id, low: m.low, high: m.high, value: 50, read: 50, touched: false, locked: false };
      const menu = s.menu.filter((x) => x.id !== m.id);
      if (op.replace !== undefined) {
        const old = s.sliders.find((x) => x.id === op.replace);
        if (!old || old.locked) return undefined;
        return { ...s, sliders: s.sliders.map((x) => (x.id === old.id ? fresh : x)), menu: toMenu(old, menu) };
      }
      if (s.sliders.length >= STEER_MAX_SLIDERS) return undefined;
      return { ...s, sliders: [...s.sliders, fresh], menu };
    }
    case "steer.remove": {
      const old = s.sliders.find((x) => x.id === op.id);
      if (!old || old.locked) return undefined;
      return { ...s, sliders: s.sliders.filter((x) => x.id !== op.id), menu: toMenu(old, s.menu) };
    }
    case "steer.custom":
      return undefined;
  }
}
