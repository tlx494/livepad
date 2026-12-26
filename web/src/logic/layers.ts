// The page's layers as the panel and the "Clear old ink" button see them (decision 12).
import { layerStrokes, oldLayerIds, pageLayers } from "../../../shared/src/layers.js";
import type { InkLayer, PlacedImage, SessionState, Stroke } from "../../../shared/src/protocol.js";

export type LayerRow =
  | { kind: "ink"; id: string; layer: InkLayer; strokes: Stroke[]; newest: boolean; hidden: boolean }
  | { kind: "image"; id: string; image: PlacedImage; hidden: boolean }
  | { kind: "picture"; id: "picture"; optionId: string; opacity: number; hidden: boolean };

/** Newest on top, in the order they are drawn: new ink, older ink, placed pictures, the picked picture. An older layer with nothing in it is left out. */
export function layerRows(s: SessionState, pageId: string): LayerRow[] {
  const layers = pageLayers(s, pageId);
  const out: LayerRow[] = [];
  for (const layer of [...layers].reverse()) {
    const newest = layer === layers.at(-1);
    const strokes = layerStrokes(s, pageId, layer.id);
    if (newest || strokes.length) out.push({ kind: "ink", id: layer.id, layer, strokes, newest, hidden: !!layer.hidden });
  }
  const images = (s.images ?? []).filter((i) => i.pageId === pageId).sort((a, b) => b.z - a.z || b.t - a.t);
  for (const image of images) out.push({ kind: "image", id: image.id, image, hidden: !!image.hidden });
  const u = s.pages.find((p) => p.id === pageId)?.underlay;
  if (u) out.push({ kind: "picture", id: "picture", optionId: u.optionId, opacity: u.opacity, hidden: !!u.hidden });
  return out;
}

/** What "Clear old ink" would do now: hide what shows, or bring back what is hidden; null when there is no old ink. */
export function oldInkSwitch(s: SessionState, pageId: string): { ids: string[]; on: boolean } | null {
  const layers = pageLayers(s, pageId);
  const old = layers.slice(0, -1).filter((l) => layerStrokes(s, pageId, l.id).length > 0);
  const faint = oldLayerIds(s, pageId);
  const showing = old.filter((l) => !l.hidden && faint.has(l.id)).map((l) => l.id);
  if (showing.length) return { ids: showing, on: false };
  const hidden = old.filter((l) => l.hidden).map((l) => l.id);
  return hidden.length ? { ids: hidden, on: true } : null;
}
