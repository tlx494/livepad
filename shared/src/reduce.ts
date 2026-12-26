// Applies server messages to a SessionState. Used by the web client for live
// updates and by the server to rebuild state by replaying events.jsonl.
// Every case is idempotent by id: applying the same message twice is a no-op.
import { applyLayerOp, openLayer } from "./layers.js";
import { putSteer, steerAfter, steerOf } from "./steer.js";
import type { OpMessage, PageContent, Review, ServerMessage, SessionState } from "./protocol.js";

/** Round 5: the picked picture is drawn at full strength (it was 0.5). */
export const DEFAULT_PICK_OPACITY = 1;

/** Apply one op (a broadcast client message). Mutates and returns state. */
export function applyOp(state: SessionState, op: OpMessage): SessionState {
  switch (op.type) {
    case "stroke.add":
      if (!state.strokes.some((s) => s.id === op.stroke.id)) state.strokes.push(op.stroke);
      // round 5: the client's own line comes back with the layer the server put it in
      else if (op.stroke.layerId !== undefined) state.strokes = state.strokes.map((s) => (s.id === op.stroke.id ? { ...s, layerId: op.stroke.layerId! } : s));
      break;
    case "stroke.erase": {
      const gone = new Set(op.ids);
      state.strokes = state.strokes.filter((s) => !gone.has(s.id));
      if (op.images?.length && state.images) state.images = state.images.filter((i) => !op.images!.includes(i.id));
      break;
    }
    case "page.add":
      if (!state.pages.some((p) => p.id === op.page.id)) state.pages.push(op.page);
      break;
    case "page.select":
      if (state.pages.some((p) => p.id === op.pageId)) state.currentPageId = op.pageId;
      break;
    case "selection.add":
      if (!state.selections.some((s) => s.id === op.selection.id)) state.selections.push(op.selection);
      break;
    case "transcript.edit": {
      const seg = state.segments.find((s) => s.id === op.segmentId);
      if (seg) {
        seg.text = op.text;
        seg.edited = true;
        // v1.1: an emptied segment is removed from use (kept, hidden, ignored by generation)
        if (op.text.trim() === "") {
          seg.text = "";
          seg.words = [];
        }
      }
      break;
    }
    case "option.pick": {
      const page = state.pages.find((p) => p.id === (op.pageId ?? state.currentPageId));
      if (page) {
        if (op.layer && op.layer.pageId === page.id) openLayer(state, op.layer);
        if (op.optionId === null) delete page.underlay;
        else if (page.underlay?.optionId === op.optionId) {
          // same option again: opacity only (v1.1)
          page.underlay.opacity = op.opacity ?? page.underlay.opacity;
          if (op.image !== undefined) page.underlay.image = op.image;
        } else {
          const u: NonNullable<typeof page.underlay> = { optionId: op.optionId, opacity: op.opacity ?? DEFAULT_PICK_OPACITY };
          const image = op.image ?? findOption(state, op.optionId)?.image;
          if (image !== undefined) u.image = image;
          page.underlay = u;
        }
      }
      break;
    }
    case "page.rename": {
      const page = state.pages.find((p) => p.id === op.pageId);
      if (page) {
        if (op.title === "") delete page.title;
        else page.title = op.title;
      }
      break;
    }
    case "page.delete": {
      const i = state.pages.findIndex((p) => p.id === op.pageId);
      if (i < 0 || state.pages.length <= 1) break; // never the last page
      state.pages.splice(i, 1);
      state.strokes = state.strokes.filter((s) => s.pageId !== op.pageId);
      state.selections = state.selections.filter((s) => s.pageId !== op.pageId);
      if (state.images) state.images = state.images.filter((i) => i.pageId !== op.pageId);
      if (state.layers) state.layers = state.layers.filter((l) => l.pageId !== op.pageId);
      if (state.steers) state.steers = state.steers.filter((x) => x.pageId !== op.pageId);
      // rounds stay (history on the server); trimRounds leaves them out of `state`
      if (state.currentPageId === op.pageId) state.currentPageId = nearestPage(state.pages, i);
      break;
    }
    case "session.update":
      if (op.title !== undefined && op.title.trim() !== "") {
        state.title = op.title;
        state.autoTitle = false;
      }
      if (op.autoTitle !== undefined) state.autoTitle = op.autoTitle;
      if (op.project !== undefined) {
        if (op.project === "") delete state.project;
        else state.project = op.project;
      }
      break;
    case "selection.remove":
      state.selections = state.selections.filter((s) => s.id !== op.id);
      break;
    case "live.set":
      state.live = op.on;
      break;
    case "mic.state":
      break; // transient, not part of SessionState
    case "steer.set":
    case "steer.lock":
    case "steer.reset":
    case "steer.use":
    case "steer.remove":
    case "steer.custom": {
      const next = steerAfter(steerOf(state, op.pageId), op);
      if (next) putSteer(state, next);
      break;
    }
    case "image.add":
      if (state.pages.some((p) => p.id === op.image.pageId) && !state.images?.some((i) => i.id === op.image.id)) state.images = [...(state.images ?? []), op.image];
      break;
    case "image.update": {
      const { v: _v, type: _t, id, ...fields } = op;
      if (state.images) state.images = state.images.map((i) => (i.id === id ? { ...i, ...fields } : i));
      break;
    }
    case "image.remove":
      if (state.images) state.images = state.images.filter((i) => i.id !== op.id);
      break;
    case "page.restore":
    case "page.duplicate":
      if (op.content) putPage(state, op.content);
      break;
    case "page.move": {
      const i = state.pages.findIndex((p) => p.id === op.pageId);
      if (i < 0) break;
      const pages = [...state.pages];
      const [page] = pages.splice(i, 1);
      pages.splice(Math.min(op.index, pages.length), 0, page!);
      state.pages = pages;
      break;
    }
    case "review.verdict":
      patchReview(state, op.pageId, (r) => {
        const { verdict: _v, verdictT: _t, ...rest } = r;
        return op.verdict === null ? rest : { ...rest, verdict: op.verdict, verdictT: op.t };
      });
      break;
    case "layer.show":
    case "layer.merge":
    case "layer.delete":
    case "layer.restore":
      applyLayerOp(state, op);
      break;
  }
  return state;
}

/** Round 7: change what a picture of a set carries; other pages have nothing to change. */
function patchReview(state: SessionState, pageId: string, f: (r: Review) => Review): void {
  state.pages = state.pages.map((p) => (p.id === pageId && p.review ? { ...p, review: f(p.review) } : p));
}

/** Round 5: put a whole page in at its place, unless the page is there. */
function putPage(state: SessionState, c: PageContent): void {
  const id = c.page.id;
  if (state.pages.some((p) => p.id === id)) return;
  const pages = [...state.pages];
  pages.splice(Math.max(0, Math.min(c.index, pages.length)), 0, c.page);
  state.pages = pages;
  state.strokes = [...state.strokes.filter((s) => s.pageId !== id), ...c.strokes];
  if (c.layers) state.layers = [...(state.layers ?? []).filter((l) => l.pageId !== id), ...c.layers];
  if (c.images) state.images = [...(state.images ?? []).filter((i) => i.pageId !== id), ...c.images];
  if (c.steer) putSteer(state, c.steer);
}

/** Round 5: everything on a page, as page.restore carries it. */
export function pageContent(state: SessionState, pageId: string): PageContent | undefined {
  const index = state.pages.findIndex((p) => p.id === pageId);
  if (index < 0) return undefined;
  const c: PageContent = { page: state.pages[index]!, index, strokes: state.strokes.filter((s) => s.pageId === pageId) };
  const layers = (state.layers ?? []).filter((l) => l.pageId === pageId);
  if (layers.length) c.layers = layers;
  const images = (state.images ?? []).filter((i) => i.pageId === pageId);
  if (images.length) c.images = images;
  const steer = steerOf(state, pageId);
  if (steer) c.steer = steer;
  return c;
}

/**
 * Apply a server message. Returns the (possibly replaced) state.
 * Messages that carry no state (clock, pong, notice, transcript.partial) return it unchanged.
 */
export function applyServerMessage(state: SessionState, msg: ServerMessage): SessionState {
  switch (msg.type) {
    case "state":
      return structuredClone(msg.state);
    case "op":
      applyOp(state, msg.op);
      state.rev = Math.max(state.rev, msg.rev);
      return state;
    case "transcript.final": {
      const i = state.segments.findIndex((s) => s.id === msg.segment.id);
      if (i >= 0) state.segments[i] = msg.segment;
      else state.segments.push(msg.segment);
      return state;
    }
    case "round.started": {
      const i = state.rounds.findIndex((r) => r.id === msg.round.id);
      if (i >= 0) state.rounds[i] = msg.round;
      else state.rounds.push(msg.round);
      return state;
    }
    case "option.ready": {
      const r = state.rounds.find((x) => x.id === msg.roundId);
      if (r) {
        const i = r.options.findIndex((o) => o.id === msg.option.id);
        if (i >= 0) r.options[i] = msg.option;
        else r.options.push(msg.option);
      }
      return state;
    }
    case "option.failed": {
      const o = state.rounds.find((x) => x.id === msg.roundId)?.options.find((x) => x.id === msg.optionId);
      if (o) o.status = "failed";
      return state;
    }
    case "intents":
      state.intents = msg.intents;
      return state;
    case "budget":
      state.budget = msg.budget;
      return state;
    case "ref.pushed":
      // Adds the page only. Each client switches to it itself (page.select) once the pen
      // has been idle for 3 s, else shows a chip.
      // Round 2 (P): a page the client already has is replaced (it gained its picture after an import).
      if (!state.pages.some((p) => p.id === msg.page.id)) state.pages.push(msg.page);
      else state.pages = state.pages.map((p) => (p.id === msg.page.id ? msg.page : p));
      return state;
    case "gpu":
      state.gpu = msg.state;
      if (msg.etaMs !== undefined && msg.state === "warming") state.gpuEtaMs = msg.etaMs;
      else delete state.gpuEtaMs;
      return state;
    case "steer":
      putSteer(state, msg.steer);
      return state;
    case "settings":
      state.settings = msg.settings;
      return state;
    case "claude": {
      const c: SessionState["claude"] = { state: msg.state, t: msg.t };
      if (msg.text !== undefined) c.text = msg.text;
      state.claude = c;
      return state;
    }
    case "review":
      if (msg.setId !== undefined && msg.n !== undefined) {
        const review: Review = { setId: msg.setId, n: msg.n };
        state.pages = state.pages.map((p) => (p.id === msg.pageId && !p.review ? { ...p, review } : p));
      }
      patchReview(state, msg.pageId, (r) => {
        const next: Review = { ...r };
        if (msg.saved) next.saved = msg.saved;
        if (msg.ai) next.ai = msg.ai;
        if (msg.pending) next.pending = true;
        else if (msg.pending === false) delete next.pending;
        return next;
      });
      return state;
    case "review.open":
    case "session.closed":
    case "session.follow":
    case "mic.off":
    case "token":
    case "clock":
    case "pong":
    case "notice":
    case "transcript.partial":
    case "stroke.progress":
      return state;
  }
}

/** The page a client lands on after page `index` was removed: the one now at that index, else the last. */
export function nearestPage(pages: { id: string }[], index: number): string {
  return (pages[Math.min(index, pages.length - 1)] ?? pages[0])?.id ?? "";
}

/** Find an option anywhere in state.rounds (on the server: the full history). */
export function findOption(state: SessionState, optionId: string) {
  for (let i = state.rounds.length - 1; i >= 0; i--) {
    const o = state.rounds[i]!.options.find((x) => x.id === optionId);
    if (o) return o;
  }
  return undefined;
}

/** Newest round's options for display. */
export function currentOptions(state: SessionState) {
  return state.rounds[state.rounds.length - 1]?.options ?? [];
}
