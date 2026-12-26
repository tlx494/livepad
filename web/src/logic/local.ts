// Web local mode (round 3 F, deferred by round 2 P): a browser with no token draws on a session kept in
// localStorage. Once paired, the session goes to the computer as `session.import` (the first message of
// the connection, as on Android) and the local copy is cleared when the computer's state for it arrives.
import { layerId, pageLayers } from "../../../shared/src/layers.js";
import type { ClientMessage, OpMessage, PageContent, SessionImportMsg, SessionState } from "../../../shared/src/protocol.js";
import { newSessionState } from "../../../shared/src/protocol.js";
import { applyOp, pageContent } from "../../../shared/src/reduce.js";
import { opsFor, UndoStack } from "./undo.js";
import { isOpType } from "../../../shared/src/validate.js";

export const LOCAL_KEY = "livepad.local";

export interface KeyStore {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

function rid(n: number): string {
  const b = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(b, (x) => (x % 36).toString(36)).join("");
}

function read(store: KeyStore): SessionState | null {
  try {
    const raw = store.getItem(LOCAL_KEY);
    const s = raw ? (JSON.parse(raw) as SessionState) : null;
    return s && Array.isArray(s.pages) && s.pages.length > 0 && Array.isArray(s.strokes) ? s : null;
  } catch {
    return null;
  }
}

export class LocalSession {
  readonly undo = new UndoStack();
  /** pages deleted here, for "Deleted. Undo"; gone with the tab */
  private deleted = new Map<string, PageContent>();

  private constructor(
    readonly state: SessionState,
    private store: KeyStore,
  ) {}

  /** The saved local session, or a new one with one 3:4 page. `title` names a new one. */
  static load(store: KeyStore, title = ""): LocalSession {
    const s = read(store) ?? newSessionState(`ses_${rid(12)}`, title, { id: `pg_${rid(10)}`, aspect: 0.75 });
    s.live = false;
    const l = new LocalSession(s, store);
    l.save();
    return l;
  }

  /** Messages that only a computer can answer (options, speech, Claude). */
  needsComputer(m: ClientMessage): boolean {
    if (m.type === "live.set" || m.type === "mic.state") return true;
    return !isOpType(m.type) && m.type !== "undo" && m.type !== "redo" && m.type !== "ping" && m.type !== "presence" && m.type !== "stroke.progress";
  }

  /** Applies a message as the computer would; returns the ops to show (none for what needs a computer). */
  apply(m: ClientMessage): OpMessage[] {
    const mine = m.type === "undo" || m.type === "redo" || (isOpType(m.type) && m.type !== "live.set" && m.type !== "mic.state");
    const ops = mine ? opsFor(m as OpMessage, this.state, this.undo).flatMap((op) => this.fill(op)) : [];
    for (const op of ops) applyOp(this.state, op);
    if (ops.length) {
      this.state.rev += ops.length;
      this.save();
    }
    return ops;
  }

  /** What the computer adds to the page messages: the content of a copy or a page brought back, and a blank page for the last one deleted. */
  private fill(op: OpMessage): OpMessage[] {
    if (op.type === "page.delete") {
      const c = pageContent(this.state, op.pageId);
      if (!c) return [];
      this.deleted.set(op.pageId, structuredClone(c));
      if (this.state.pages.length > 1) return [op];
      return [{ v: 1, type: "page.add", page: { id: `pg_${rid(10)}`, aspect: c.page.aspect } }, op];
    }
    if (op.type === "page.restore") {
      const content = this.deleted.get(op.pageId);
      this.deleted.delete(op.pageId);
      return content && !this.state.pages.some((p) => p.id === op.pageId) ? [{ ...op, content }] : [];
    }
    if (op.type === "page.duplicate") {
      const c = pageContent(this.state, op.pageId);
      if (!c) return [];
      const layers = pageLayers(this.state, op.pageId);
      const to = new Map(layers.map((l) => [l.id, layerId(op.newId, l.n)]));
      const content: PageContent = {
        page: { ...structuredClone(c.page), id: op.newId },
        index: c.index + 1,
        strokes: c.strokes.map((s) => ({ ...s, id: `st_${rid(12)}`, pageId: op.newId, layerId: to.get(s.layerId ?? "") ?? layerId(op.newId, layers.at(-1)!.n) })),
        layers: layers.map((l) => ({ ...l, id: to.get(l.id)!, pageId: op.newId })),
      };
      return [{ ...op, content }];
    }
    return [op];
  }

  private save(): void {
    try {
      this.store.setItem(LOCAL_KEY, JSON.stringify(this.state));
    } catch {
      // storage full or blocked: the page still works until it is closed
    }
  }

  /** The first message for a newly paired connection, or null when there is no ink to carry. */
  static pendingImport(store: KeyStore, clientId: string, clientMono: number): SessionImportMsg | null {
    const s = read(store);
    if (!s || s.strokes.length === 0) return null;
    const pages = s.pages.map((p) => ({ id: p.id, aspect: p.aspect, ...(p.title ? { title: p.title } : {}) }));
    const session: SessionImportMsg["session"] = { id: s.id, pages, currentPageId: s.currentPageId, strokes: s.strokes };
    if (s.title) session.title = s.title;
    if (s.project) session.project = s.project;
    return { v: 1, type: "session.import", role: "web", clientId, clientMono, session };
  }

  /** The computer sent its state for session `id`: when that is the local session, it is on the computer now. */
  static imported(store: KeyStore, id: string): void {
    if (read(store)?.id === id) store.removeItem(LOCAL_KEY);
  }
}
