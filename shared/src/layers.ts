// Round 5: ink layers and what is on a page. Every side that draws, exports or asks the AI uses these,
// so "hidden" and "old" mean the same everywhere. Kotlin mirror: core/Layers.kt.
import type { InkLayer, OpMessage, Page, PlacedImage, SessionState, Stroke } from "./protocol.js";

/** The id of a page's layer n: the same on every side, so nothing has to be agreed while apart. */
export function layerId(pageId: string, n: number): string {
  return `ly_${pageId.replace(/^pg_/, "")}_${n}`;
}

/** A page's ink layers, oldest first; a page nobody picked on has one. */
export function pageLayers(state: SessionState, pageId: string): InkLayer[] {
  const own = (state.layers ?? []).filter((l) => l.pageId === pageId).sort((a, b) => a.n - b.n);
  return own.length ? own : [{ id: layerId(pageId, 1), pageId, n: 1, t0: 0 }];
}

export function newestLayer(state: SessionState, pageId: string): InkLayer {
  return pageLayers(state, pageId).at(-1)!;
}

/** The layer a stroke is in: the one it carries, else the newest that began before its last point. */
export function strokeLayerId(layers: InkLayer[], stroke: Stroke): string {
  if (stroke.layerId !== undefined && layers.some((l) => l.id === stroke.layerId)) return stroke.layerId;
  const t = stroke.points.at(-1)?.t ?? 0;
  for (let i = layers.length - 1; i > 0; i--) if (t > layers[i]!.t0) return layers[i]!.id;
  return layers[0]!.id;
}

export function layerStrokes(state: SessionState, pageId: string, id: string): Stroke[] {
  const layers = pageLayers(state, pageId);
  return state.strokes.filter((s) => s.pageId === pageId && strokeLayerId(layers, s) === id);
}

/** The picked picture, when there is one and it is not switched off. */
export function shownUnderlay(page: Page): Page["underlay"] {
  return page.underlay && !page.underlay.hidden ? page.underlay : undefined;
}

/**
 * Ids of the page's old ink layers: every layer but the newest, while the picked picture shows. With the
 * pick cleared or switched off no picture stands in for that ink, so none of it is old.
 */
export function oldLayerIds(state: SessionState, pageId: string): Set<string> {
  const page = state.pages.find((p) => p.id === pageId);
  if (!page || !shownUnderlay(page)) return new Set();
  return new Set(pageLayers(state, pageId).slice(0, -1).map((l) => l.id));
}

/** The page's visible ink in drawing order, split into old (drawn faint) and new. */
export function shownInk(state: SessionState, pageId: string): { old: Stroke[]; fresh: Stroke[] } {
  const layers = pageLayers(state, pageId);
  const hidden = new Set(layers.filter((l) => l.hidden).map((l) => l.id));
  const oldIds = oldLayerIds(state, pageId);
  const out: { old: Stroke[]; fresh: Stroke[] } = { old: [], fresh: [] };
  for (const s of state.strokes) {
    if (s.pageId !== pageId) continue;
    const id = strokeLayerId(layers, s);
    if (!hidden.has(id)) (oldIds.has(id) ? out.old : out.fresh).push(s);
  }
  return out;
}

/** The strokes the AI gets: visible, and not already in the picked picture. */
export function strokesForAi(state: SessionState, pageId: string): Stroke[] {
  return shownInk(state, pageId).fresh;
}

/** A page's visible placed pictures, bottom first. */
export function shownImages(state: SessionState, pageId: string): PlacedImage[] {
  return (state.images ?? []).filter((i) => i.pageId === pageId && !i.hidden).sort((a, b) => a.z - b.z || a.t - b.t);
}

/** Changes exactly when what the AI gets from the page changes (words, sliders and lassos aside). */
export function aiPageKey(state: SessionState, pageId: string): string {
  const page = state.pages.find((p) => p.id === pageId);
  if (!page) return "";
  return JSON.stringify([page.refImage, shownUnderlay(page)?.optionId, shownImages(state, pageId).map((i) => [i.id, i.x, i.y, i.w, i.h, i.rot]), strokesForAi(state, pageId).map((s) => s.id)]);
}

/** Anything on the page at all: ink, a reference, a picked option or a placed picture. */
export function pageHasContent(state: SessionState, pageId: string): boolean {
  const page = state.pages.find((p) => p.id === pageId);
  return !!page && (!!page.refImage || !!page.underlay || state.strokes.some((s) => s.pageId === pageId) || (state.images ?? []).some((i) => i.pageId === pageId));
}

/** The layer a pick opens. `roundT`: ink after it is not in the picture, so it moves into the new layer. */
export function layerForPick(state: SessionState, pageId: string, roundId: string, roundT: number): InkLayer {
  const n = newestLayer(state, pageId).n + 1;
  return { id: layerId(pageId, n), pageId, n, t0: roundT, roundId };
}

/** Write the page's implied first layer down, so it can be changed. */
function own(state: SessionState, pageId: string): InkLayer[] {
  const layers = pageLayers(state, pageId);
  state.layers = [...(state.layers ?? []).filter((l) => l.pageId !== pageId), ...layers];
  return layers;
}

/** Reducer of option.pick's `layer`: the newest layer closes, ink the picture does not hold moves on. */
export function openLayer(state: SessionState, layer: InkLayer): void {
  const layers = own(state, layer.pageId);
  if (layers.some((l) => l.id === layer.id)) return;
  const last = layers.at(-1)!;
  state.strokes = state.strokes.map((s) => {
    if (s.pageId !== layer.pageId) return s;
    const id = strokeLayerId(layers, s);
    return { ...s, layerId: id === last.id && (s.points.at(-1)?.t ?? 0) > layer.t0 ? layer.id : id };
  });
  state.layers = [...state.layers!.filter((l) => l.id !== last.id), { ...last, t1: Math.max(last.t0, layer.t0) }, layer];
}

type LayerOp = Extract<OpMessage, { type: `layer.${string}` }>;

export function applyLayerOp(state: SessionState, op: LayerOp): void {
  const pageId = op.type === "layer.restore" ? op.layer.pageId : op.pageId;
  if (!state.pages.some((p) => p.id === pageId)) return;
  const flag = <T extends { hidden?: boolean }>(x: T, on: boolean): T => {
    const { hidden: _, ...rest } = x;
    return (on ? rest : { ...rest, hidden: true }) as T;
  };
  switch (op.type) {
    case "layer.show": {
      const ids = new Set(op.ids);
      if (pageLayers(state, pageId).some((l) => ids.has(l.id))) {
        own(state, pageId);
        state.layers = state.layers!.map((l) => (l.pageId === pageId && ids.has(l.id) ? flag(l, op.on) : l));
      }
      if (state.images) state.images = state.images.map((i) => (i.pageId === pageId && ids.has(i.id) ? flag(i, op.on) : i));
      if (ids.has("picture")) state.pages = state.pages.map((p) => (p.id === pageId && p.underlay ? { ...p, underlay: flag(p.underlay, op.on) } : p));
      return;
    }
    case "layer.merge": {
      const layers = pageLayers(state, pageId);
      const to = layers.at(-1)!;
      if (op.id === to.id || !layers.some((l) => l.id === op.id)) return;
      own(state, pageId);
      state.strokes = state.strokes.map((s) => (s.pageId === pageId ? { ...s, layerId: strokeLayerId(layers, s) === op.id ? to.id : strokeLayerId(layers, s) } : s));
      state.layers = state.layers!.filter((l) => l.id !== op.id);
      return;
    }
    case "layer.delete": {
      const layers = pageLayers(state, pageId);
      if (!layers.some((l) => l.id === op.id)) return;
      state.strokes = state.strokes.filter((s) => s.pageId !== pageId || strokeLayerId(layers, s) !== op.id);
      if (op.id !== layers.at(-1)!.id) state.layers = state.layers!.filter((l) => l.id !== op.id);
      return;
    }
    case "layer.restore": {
      const layers = own(state, pageId);
      const ids = new Set(op.ids);
      state.strokes = state.strokes.map((s) => (s.pageId !== pageId ? s : { ...s, layerId: ids.has(s.id) ? op.layer.id : strokeLayerId(layers, s) }));
      state.layers = [...state.layers!.filter((l) => l.id !== op.layer.id), op.layer];
      return;
    }
  }
}

/**
 * What an op overwrites, for "the newest change wins" when two sides changed the same thing while apart.
 * Ops that only add or remove by id have none: they join.
 */
export function opTargets(op: OpMessage, currentPageId = ""): string[] {
  switch (op.type) {
    case "session.update":
      return [...(op.title !== undefined ? ["title"] : []), ...(op.project !== undefined ? ["project"] : [])];
    case "page.rename":
      return [`page:${op.pageId}`];
    case "page.move":
      return ["order"];
    case "page.select":
      return ["select"];
    case "transcript.edit":
      return [`segment:${op.segmentId}`];
    case "option.pick":
      return [`pick:${op.pageId ?? currentPageId}`];
    case "image.update":
      return [`image:${op.id}`];
    case "steer.set":
      return [`steer:${op.pageId}:${op.slider?.id ?? "change"}`];
    case "steer.reset":
      return [`steer:${op.pageId}:${op.id}`];
    case "steer.lock":
      return [`lock:${op.pageId}:${op.id}`];
    case "review.verdict":
      return [`verdict:${op.pageId}`];
    case "layer.show":
      return op.ids.map((id) => `show:${op.pageId}:${id}`);
    default:
      return [];
  }
}
