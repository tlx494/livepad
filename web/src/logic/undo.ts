// This client's own undo history, the twin of the server's per-client stack (server/src/session/session.ts)
// and of Android's UndoStack: it shows the effect at once, says whether the buttons have anything to do, and
// is the whole of undo while no computer is there. It must take the same steps as the server, or the page
// here and the page there drift apart.
import { layerStrokes, pageLayers } from "../../../shared/src/layers.js";
import type { ClientMessage, ImageUpdateMsg, InkLayer, OpMessage, PlacedImage, SessionState, Stroke } from "../../../shared/src/protocol.js";

type UndoMessage = Extract<ClientMessage, { type: "undo" | "redo" }>;

export type UndoStep =
  | { kind: "add" | "erase"; strokes: Stroke[]; images?: PlacedImage[] }
  | { kind: "layer"; layer: InkLayer; strokes: Stroke[] }
  | { kind: "ops"; undo: OpMessage[]; redo: OpMessage[] };

export class UndoStack {
  private done: UndoStep[] = [];
  private undone: UndoStep[] = [];

  constructor(private maxDepth = 200) {}

  get canUndo(): boolean {
    return this.done.length > 0;
  }

  get canRedo(): boolean {
    return this.undone.length > 0;
  }

  record(step: UndoStep): void {
    this.done.push(step);
    if (this.done.length > this.maxDepth) this.done.shift();
    this.undone = [];
  }

  undo(): UndoStep | null {
    const a = this.done.pop();
    if (!a) return null;
    this.undone.push(a);
    return a;
  }

  redo(): UndoStep | null {
    const a = this.undone.pop();
    if (!a) return null;
    this.done.push(a);
    return a;
  }

  clear(): void {
    this.done = [];
    this.undone = [];
  }
}

/**
 * The ops a client message stands for in [state], recorded in [stack]: an undo or redo becomes the ops that do
 * it, any other op is itself. Empty when the message changes nothing.
 */
export function opsFor(m: OpMessage | UndoMessage, state: SessionState, stack: UndoStack): OpMessage[] {
  switch (m.type) {
    case "undo":
    case "redo": {
      const step = m.type === "undo" ? stack.undo() : stack.redo();
      return step ? replay(step, m.type === "undo", state) : [];
    }
    case "stroke.add":
      stack.record({ kind: "add", strokes: [m.stroke] });
      return [m];
    case "stroke.erase": {
      const strokes = state.strokes.filter((s) => m.ids.includes(s.id));
      const images = (state.images ?? []).filter((i) => m.images?.includes(i.id));
      if (strokes.length || images.length) stack.record({ kind: "erase", strokes, ...(images.length ? { images } : {}) });
      return [m];
    }
    case "image.add":
      stack.record({ kind: "ops", redo: [m], undo: [{ v: 1, type: "image.remove", id: m.image.id }] });
      return [m];
    case "image.update": {
      const old = state.images?.find((i) => i.id === m.id);
      if (!old) return [];
      const back: ImageUpdateMsg = { v: 1, type: "image.update", id: m.id };
      const next: ImageUpdateMsg = { v: 1, type: "image.update", id: m.id };
      for (const k of ["x", "y", "w", "h", "rot", "z"] as const) {
        if (m[k] === undefined || m[k] === old[k]) continue;
        next[k] = m[k];
        back[k] = old[k];
      }
      if (Object.keys(next).length === 3) return [];
      stack.record({ kind: "ops", redo: [next], undo: [back] });
      return [next];
    }
    case "image.remove": {
      const image = state.images?.find((i) => i.id === m.id);
      if (!image) return [];
      stack.record({ kind: "ops", redo: [m], undo: [{ v: 1, type: "image.add", image }] });
      return [m];
    }
    case "layer.show": {
      const page = state.pages.find((p) => p.id === m.pageId);
      const layers = pageLayers(state, m.pageId);
      const ids = m.ids.filter((id) => {
        const it = id === "picture" ? page?.underlay : (layers.find((l) => l.id === id) ?? state.images?.find((i) => i.id === id && i.pageId === m.pageId));
        return !!it && !!it.hidden === m.on;
      });
      if (!ids.length) return [];
      const op: OpMessage = { ...m, ids };
      stack.record({ kind: "ops", redo: [op], undo: [{ ...op, on: !m.on }] });
      return [op];
    }
    case "layer.merge": {
      const layers = pageLayers(state, m.pageId);
      const layer = layers.find((l) => l.id === m.id);
      if (!layer || layer === layers.at(-1)) return [];
      stack.record({ kind: "ops", redo: [m], undo: [{ v: 1, type: "layer.restore", layer, ids: layerStrokes(state, m.pageId, m.id).map((s) => s.id) }] });
      return [m];
    }
    case "layer.delete": {
      const layers = pageLayers(state, m.pageId);
      const layer = layers.find((l) => l.id === m.id);
      const strokes = layer ? layerStrokes(state, m.pageId, m.id) : [];
      if (!layer || (strokes.length === 0 && layer === layers.at(-1))) return [];
      stack.record({ kind: "layer", layer, strokes });
      return [m];
    }
    default:
      return [m];
  }
}

function replay(e: UndoStep, invert: boolean, state: SessionState): OpMessage[] {
  const page = (id: string) => state.pages.some((p) => p.id === id);
  const image = (id: string) => state.images?.some((i) => i.id === id) ?? false;
  const fits = (op: OpMessage): boolean => {
    if (op.type === "image.add") return page(op.image.pageId) && !image(op.image.id);
    if (op.type === "image.update" || op.type === "image.remove") return image(op.id);
    if (op.type === "layer.restore") return page(op.layer.pageId);
    if (op.type === "layer.merge" || op.type === "layer.delete") return pageLayers(state, op.pageId).some((l) => l.id === op.id);
    return op.type === "layer.show" ? page(op.pageId) : true;
  };
  // a stroke whose page was deleted stays gone
  const addBack = (strokes: Stroke[]): OpMessage[] =>
    strokes.filter((s) => page(s.pageId) && !state.strokes.some((x) => x.id === s.id)).map((stroke) => ({ v: 1, type: "stroke.add", stroke }));

  if (e.kind === "ops") return (invert ? e.undo : e.redo).filter(fits);
  if (e.kind === "layer") {
    if (!invert) {
      e.strokes = layerStrokes(state, e.layer.pageId, e.layer.id);
      const op: OpMessage = { v: 1, type: "layer.delete", pageId: e.layer.pageId, id: e.layer.id };
      return fits(op) ? [op] : [];
    }
    const op: OpMessage = { v: 1, type: "layer.restore", layer: e.layer, ids: [] };
    return fits(op) ? [op, ...addBack(e.strokes)] : [];
  }
  if ((e.kind === "add") !== invert) {
    return [...addBack(e.strokes), ...(e.images ?? []).map((im): OpMessage => ({ v: 1, type: "image.add", image: im })).filter(fits)];
  }
  // keep them as they are now: a pick or a merge may have moved them to another layer
  const ids = new Set(e.strokes.map((s) => s.id));
  const now = new Map(state.strokes.filter((s) => ids.has(s.id)).map((s) => [s.id, s]));
  e.strokes = e.strokes.map((s) => now.get(s.id) ?? s);
  const out: OpMessage[] = now.size ? [{ v: 1, type: "stroke.erase", ids: [...now.keys()] }] : [];
  if (e.images) {
    const there = (state.images ?? []).filter((i) => e.images!.some((x) => x.id === i.id));
    e.images = there;
    out.push(...there.map((i): OpMessage => ({ v: 1, type: "image.remove", id: i.id })));
  }
  return out;
}
