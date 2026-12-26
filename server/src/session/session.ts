// One drawing session: state (a replay of events.jsonl), per-client undo
// stacks, id-based dedupe. Emits:
//   "broadcast" (ServerMessage) for every client of this session
//   "direct" (clientId, ServerMessage) for one client only (refusal notices)
//   "change" (Change) for the live scheduler
//   "send" (note?: string) when someone taps Send to Claude
//   "meta" (SessionMeta) after a session.update changed title or project
//   "steer" (op: steer.* ClientMessage, clientId) after a slider op was applied and broadcast (round 5);
//           no "change": the live engine starts the round for steer.set and steer.reset itself. The AI's answers go out with record({ type: "steer" }).
// The hub adds "client.join" and "presence" (see net/hub.ts).
import { EventEmitter } from "node:events";
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type {
  ClientMessage,
  ImageUpdateMsg,
  InkLayer,
  OpMessage,
  Page,
  PageContent,
  PlacedImage,
  Segment,
  ServerMessage,
  SessionState,
  Stroke,
  SyncOp,
} from "../../../shared/src/protocol.js";
import { alignEdit } from "../fusion/align.js";
import { withoutHeard } from "./overlap.js";
import { segmentWords } from "../fusion/fusion.js";
import { applyServerMessage, findOption, nearestPage, pageContent } from "../../../shared/src/reduce.js";
import { aiPageKey, layerForPick, layerId, layerStrokes, newestLayer, opTargets, pageHasContent, pageLayers } from "../../../shared/src/layers.js";
import { steerAfter, steerOf } from "../../../shared/src/steer.js";
import { newId } from "../ids.js";
import { insideSession } from "./inside.js";
import type { Change } from "../live/scheduler.js";

export interface SessionMeta {
  id: string;
  title: string;
  project?: string;
  createdAt: number;
}

type UndoEntry =
  | { kind: "add" | "erase"; strokes: Stroke[]; images?: PlacedImage[] }
  /** round 5: a deleted ink layer (undo puts the layer back, then its strokes) */
  | { kind: "layer"; layer: InkLayer; strokes: Stroke[] }
  /** round 5: placed pictures, eyes and merges: the ops that undo and redo it */
  | { kind: "ops"; undo: OpMessage[]; redo: OpMessage[] };
/** On disk (undo.json): stroke ids only; the strokes come from the log on load. */
type SavedEntry = { kind: "add" | "erase" | "layer"; ids: string[]; layer?: InkLayer; images?: PlacedImage[] } | { kind: "ops"; undo: OpMessage[]; redo: OpMessage[] };
type SavedStacks = Record<string, { undo: SavedEntry[]; redo: SavedEntry[] }>;
/** Round 5: messages a sync push may hold but that mean nothing after the fact. */
const NOT_SYNCED = new Set<ClientMessage["type"]>([
  "hello", "session.import", "ping", "presence", "stroke.progress", "mic.state", "undo", "redo", "send", "option.refine", "option.more", "budget.extend", "live.set", "layer.restore",
]);
/** Round 7: the page as an ordinary one, in no set. */
function withoutReview(page: Page): Page {
  const { review: _, ...rest } = page;
  return rest;
}
/** Undo steps kept per client (and per direction). */
export const UNDO_DEPTH = 200;

/** Messages that change SessionState and therefore go into the log. */
const LOGGED = new Set<ServerMessage["type"]>([
  "op",
  "transcript.final",
  "round.started",
  "option.ready",
  "option.failed",
  "intents",
  "budget",
  "ref.pushed",
  "claude",
  "steer",
  "review",
]);

/** Applied to state and broadcast, not logged (transient). */
const TRANSIENT_STATE = new Set<ServerMessage["type"]>(["gpu"]);

export class Session extends EventEmitter {
  readonly id: string;
  /** moves to the trash folder when the session is deleted ([SessionStore.trash]), so late writes still land */
  dir: string;
  updatedAt: number;
  micOn = new Map<string, boolean>();
  private seen = new Set<string>();
  private stacks = new Map<string, { undo: UndoEntry[]; redo: UndoEntry[] }>();
  /** every stroke the log has ever added, by id (undo across restarts needs erased ones too) */
  private everStroke = new Map<string, Stroke>();
  private deletedPages = new Set<string>();
  /** session rev of each page's last visible change (thumb cache key) */
  private pageRevs = new Map<string, number>();
  /** round 5: what was on each deleted page, for page.restore */
  private deletedContent = new Map<string, PageContent>();
  /** round 5: blank pages made because the only page was deleted: deleted page -> blank page */
  private blankFor = new Map<string, string>();
  /** round 5: when each thing the newest change wins on was last changed (layers.ts opTargets) */
  private changedAt = new Map<string, number>();
  /** round 7: when each page was opened, oldest first; the first entry holds from the start */
  private opened: { t: number; pageId: string }[];
  /** round 5: rev of the last change a person made (not spend, rounds or the AI's status) */
  contentRev = 0;
  /** round 5: set while sync ops are replayed: their time, no undo steps, and no live rounds if nobody is here */
  private syncing: { t: number; quiet: boolean; pageId?: string } | undefined;
  /** round 5: ids of sync ops taken, as in synced.log */
  private taken: Set<string> | undefined;

  constructor(
    public meta: SessionMeta,
    public state: SessionState,
    dir: string,
    updatedAt: number,
  ) {
    super();
    this.id = meta.id;
    this.dir = dir;
    this.updatedAt = updatedAt;
    this.opened = [{ t: 0, pageId: state.currentPageId }];
  }

  get logPath(): string {
    return join(this.dir, "events.jsonl");
  }

  /** Apply a replayed log line (no write, no broadcast). */
  replay(msg: ServerMessage): void {
    const next = this.state.rev + 1;
    if (msg.type === "op") this.fillLayers(msg.op);
    this.notePages(msg, next);
    this.state = applyServerMessage(this.state, msg);
    this.state.rev = next;
    if (msg.type === "op") this.markSeen(msg.op);
    this.syncMeta(msg);
  }

  /**
   * Round 5: logs from before ink layers. A stroke goes into the layer that was newest when it was drawn
   * (or back into its own, when an undo brought it back), and a pick opens the layer it would open today.
   */
  private fillLayers(op: OpMessage): void {
    if (op.type === "stroke.add" && op.stroke.layerId === undefined) {
      op.stroke.layerId = this.everStroke.get(op.stroke.id)?.layerId ?? newestLayer(this.state, op.stroke.pageId).id;
    }
    if (op.type === "option.pick" && op.optionId !== null && !op.layer) {
      const page = this.state.pages.find((p) => p.id === (op.pageId ?? this.state.currentPageId));
      if (page && page.underlay?.optionId !== op.optionId) {
        const round = this.roundOf(op.optionId);
        if (round) op.layer = layerForPick(this.state, page.id, round.id, round.t);
      }
    }
  }

  private roundOf(optionId: string) {
    return this.state.rounds.find((r) => r.options.some((o) => o.id === optionId));
  }

  /** Round 5: after the log was replayed: nothing is being read any more. */
  loaded(): void {
    for (const s of this.state.steers ?? []) delete s.reading;
    this.loadStacks();
  }

  /** Session rev of the page's last visible change (0 if never changed). */
  pageRev(pageId: string): number {
    return this.pageRevs.get(pageId) ?? 0;
  }

  /** Round 7: the page most of a line was said on. He often talks on while he turns the page. */
  private pageOf(seg: Segment): string {
    const at = (t: number) => (this.opened.filter((x) => x.t <= t).at(-1) ?? this.opened[0]!).pageId;
    const times = seg.words.length ? seg.words.map((w) => w.t0) : [seg.t0];
    const n = new Map<string, number>();
    for (const t of times) n.set(at(t), (n.get(at(t)) ?? 0) + 1);
    return [...n].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  }

  /** Round 7: a line keeps the page it was said on, however often it is corrected. */
  private onItsPage(seg: Segment): Segment {
    const known = this.state.segments.find((x) => x.id === seg.id)?.pageId ?? seg.pageId;
    return { ...seg, pageId: known ?? this.syncing?.pageId ?? this.pageOf(seg) };
  }

  /** Remember which pages a message is about to change (call before applying it). */
  private notePages(msg: ServerMessage, rev: number): void {
    const touch = (id: string | undefined) => id && this.pageRevs.set(id, rev);
    if (msg.type === "ref.pushed") touch(msg.page.id);
    if (msg.type === "ref.pushed" || msg.type === "transcript.final" || (msg.type === "op" && msg.by !== "server")) this.contentRev = rev;
    if (msg.type !== "op") return;
    const op = msg.op;
    if (msg.t !== undefined) for (const k of opTargets(op, this.state.currentPageId)) this.changedAt.set(k, Math.max(msg.t, this.changedAt.get(k) ?? 0));
    if (op.type === "page.select") this.opened.push({ t: msg.t ?? 0, pageId: op.pageId });
    if (op.type === "stroke.add") this.everStroke.set(op.stroke.id, op.stroke);
    if (op.type === "page.delete" && this.state.pages.length > 1) {
      this.deletedPages.add(op.pageId);
      const content = pageContent(this.state, op.pageId);
      if (content) this.deletedContent.set(op.pageId, content);
    }
    if ((op.type === "page.restore" || op.type === "page.duplicate") && op.content) {
      this.deletedPages.delete(op.content.page.id);
      this.deletedContent.delete(op.content.page.id);
      for (const st of op.content.strokes) this.everStroke.set(st.id, st);
    }
    switch (op.type) {
      case "stroke.add":
        touch(op.stroke.pageId);
        break;
      case "stroke.erase": {
        const ids = new Set(op.ids);
        for (const st of this.state.strokes) {
          if (!ids.has(st.id)) continue;
          touch(st.pageId);
          this.everStroke.set(st.id, st); // as it was when it went: its layer may have changed since it was drawn
        }
        break;
      }
      case "page.add":
        touch(op.page.id);
        break;
      case "page.rename":
      case "page.restore":
        touch(op.pageId);
        break;
      case "page.duplicate":
        touch(op.newId);
        break;
      case "option.pick":
        touch(op.pageId ?? this.state.currentPageId);
        break;
      case "image.add":
        touch(op.image.pageId);
        break;
      case "image.update":
      case "image.remove":
        touch(this.state.images?.find((i) => i.id === op.id)?.pageId);
        break;
      case "layer.delete":
        for (const st of layerStrokes(this.state, op.pageId, op.id)) this.everStroke.set(st.id, st);
        touch(op.pageId);
        break;
      case "layer.show":
      case "layer.merge":
        touch(op.pageId);
        break;
      case "layer.restore":
        touch(op.layer.pageId);
        break;
    }
  }

  /** Keep meta (title, project) in step with session.update ops. Returns true if it changed. */
  private syncMeta(msg: ServerMessage): boolean {
    if (msg.type !== "op" || msg.op.type !== "session.update") return false;
    const before = JSON.stringify(this.meta);
    this.meta.title = this.state.title;
    if (this.state.project) this.meta.project = this.state.project;
    else delete this.meta.project;
    return JSON.stringify(this.meta) !== before;
  }

  /** Write title and project to session.json (the gallery reads it without replaying). */
  private saveMeta(): void {
    const p = join(this.dir, "session.json");
    if (!existsSync(p)) return;
    const raw = JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>;
    raw.title = this.meta.title;
    if (this.meta.project) raw.project = this.meta.project;
    else delete raw.project;
    writeFileSync(`${p}.tmp`, JSON.stringify(raw, null, 2));
    renameSync(`${p}.tmp`, p);
  }

  /** Send a message to one client of this session only (not logged). */
  private direct(clientId: string, msg: ServerMessage): void {
    this.emit("direct", clientId, msg);
  }

  private markSeen(op: OpMessage): void {
    if (op.type === "stroke.add") this.seen.add(`s:${op.stroke.id}`);
    if (op.type === "page.add") this.seen.add(`p:${op.page.id}`);
    if (op.type === "selection.add") this.seen.add(`l:${op.selection.id}`);
    if (op.type === "image.add") this.seen.add(`i:${op.image.id}`);
    if ((op.type === "page.restore" || op.type === "page.duplicate") && op.content) {
      this.seen.add(`p:${op.content.page.id}`);
      for (const s of op.content.strokes) this.seen.add(`s:${s.id}`);
      for (const i of op.content.images ?? []) this.seen.add(`i:${i.id}`);
    }
  }

  /** Apply, log (if state-changing) and broadcast a server-originated message. */
  record(msg: ServerMessage): ServerMessage {
    if (msg.type === "transcript.final" || msg.type === "transcript.partial") msg = { ...msg, segment: this.onItsPage(msg.segment) };
    if (LOGGED.has(msg.type)) {
      const next = this.state.rev + 1;
      if (msg.type === "op") msg.rev = next;
      this.notePages(msg, next);
      this.state = applyServerMessage(this.state, msg);
      this.state.rev = next;
      appendFileSync(this.logPath, JSON.stringify(msg) + "\n");
      this.updatedAt = Date.now();
      if (this.syncMeta(msg)) {
        this.saveMeta();
        this.emit("meta", this.meta);
      }
    } else if (TRANSIENT_STATE.has(msg.type)) {
      this.state = applyServerMessage(this.state, msg);
    }
    this.emit("broadcast", msg);
    return msg;
  }

  private op(op: OpMessage, by: string): void {
    this.markSeen(op);
    if (op.type === "mic.state") {
      this.micOn.set(by, op.on);
      this.emit("broadcast", { v: 1, type: "op", op, rev: this.state.rev, by } satisfies ServerMessage);
      return;
    }
    const msg: ServerMessage = { v: 1, type: "op", op, rev: 0, by };
    if (opTargets(op, this.state.currentPageId).length) msg.t = this.syncing?.t ?? Date.now();
    this.record(msg);
  }

  /** Round 6: the examined area was about the picture as it stood; an undo or another picture ends it. */
  private dropSelections(by: string, pageId = this.state.currentPageId): void {
    for (const x of this.state.selections.filter((y) => y.pageId === pageId)) this.op({ v: 1, type: "selection.remove", id: x.id }, by);
  }

  /** Tell the live loop, unless this is a sync with nobody here: pictures cost money. */
  private change(c: Change): void {
    if (!this.syncing?.quiet) this.emit("change", c);
  }

  /** A new undo step of this client; what it had undone is gone. */
  private step(clientId: string, e: UndoEntry): void {
    if (this.syncing) return;
    const st = this.stack(clientId);
    st.undo.push(e);
    st.redo = [];
  }

  /** Apply ops and remember how to take them back, as one undo step. */
  private undoable(clientId: string, redo: OpMessage[], undo: OpMessage[]): void {
    this.step(clientId, { kind: "ops", undo, redo });
    for (const op of redo) this.op(op, clientId);
    this.saveStacks();
  }

  private stack(clientId: string) {
    let s = this.stacks.get(clientId);
    if (!s) this.stacks.set(clientId, (s = { undo: [], redo: [] }));
    return s;
  }

  get undoPath(): string {
    return join(this.dir, "undo.json");
  }

  /** Write the undo stacks (ids only) so undo survives a server restart. */
  private saveStacks(): void {
    const out: SavedStacks = {};
    const ids = (es: UndoEntry[]) =>
      es.slice(-UNDO_DEPTH).map((e): SavedEntry => (e.kind === "ops" ? e : { kind: e.kind, ids: e.strokes.map((x) => x.id), ...(e.kind === "layer" ? { layer: e.layer } : e.images ? { images: e.images } : {}) }));
    for (const [client, st] of this.stacks) {
      if (st.undo.length > UNDO_DEPTH) st.undo.splice(0, st.undo.length - UNDO_DEPTH);
      if (st.redo.length > UNDO_DEPTH) st.redo.splice(0, st.redo.length - UNDO_DEPTH);
      out[client] = { undo: ids(st.undo), redo: ids(st.redo) };
    }
    try {
      writeFileSync(`${this.undoPath}.tmp`, JSON.stringify(out));
      renameSync(`${this.undoPath}.tmp`, this.undoPath);
    } catch {
      // the session folder went (deleted while a message was in flight): nothing to keep
    }
  }

  /** Load undo.json after the log has been replayed. Unknown stroke ids are dropped. */
  loadStacks(): void {
    if (!existsSync(this.undoPath)) return;
    let saved: SavedStacks;
    try {
      saved = JSON.parse(readFileSync(this.undoPath, "utf8")) as SavedStacks;
    } catch {
      return;
    }
    const back = (es: SavedEntry[] | undefined): UndoEntry[] =>
      (es ?? [])
        .map((e): UndoEntry => {
          if (e.kind === "ops") return e;
          const strokes = e.ids.map((id) => this.everStroke.get(id)).filter((x): x is Stroke => !!x);
          return e.kind === "layer" ? { kind: "layer", layer: e.layer!, strokes } : { kind: e.kind, strokes, ...(e.images ? { images: e.images } : {}) };
        })
        .filter((e) => e.kind === "ops" || e.kind === "layer" || e.strokes.length > 0 || !!e.images?.length);
    for (const [client, st] of Object.entries(saved)) this.stacks.set(client, { undo: back(st.undo), redo: back(st.redo) });
  }

  private live(ids: string[]): Stroke[] {
    const set = new Set(ids);
    return this.state.strokes.filter((s) => set.has(s.id));
  }

  /** Apply the inverse (undo) or the entry itself (redo). */
  private replayEntry(e: UndoEntry, invert: boolean, by: string): void {
    const before = this.state.pages.map((p) => aiPageKey(this.state, p.id)).join();
    if (e.kind === "ops") {
      for (const op of invert ? e.undo : e.redo) if (this.fits(op)) this.op({ ...op }, by);
      // an eye on old ink changes nothing the AI gets
      if (before !== this.state.pages.map((p) => aiPageKey(this.state, p.id)).join()) this.change({ significant: true });
      return;
    }
    if (e.kind === "layer") {
      if (!invert) e.strokes = layerStrokes(this.state, e.layer.pageId, e.layer.id);
      const op: OpMessage = invert ? { v: 1, type: "layer.restore", layer: e.layer, ids: [] } : { v: 1, type: "layer.delete", pageId: e.layer.pageId, id: e.layer.id };
      if (this.fits(op)) this.op(op, by);
      if (invert) this.addBack(e.strokes, by);
    } else if ((e.kind === "add") !== invert) {
      this.addBack(e.strokes, by);
      for (const image of e.images ?? []) {
        const op: OpMessage = { v: 1, type: "image.add", image };
        if (this.fits(op)) this.op(op, by);
      }
    } else {
      const there = this.live(e.strokes.map((s) => s.id));
      // keep them as they are now: a pick or a merge may have moved them to another layer
      const now = new Map(there.map((s) => [s.id, s]));
      e.strokes = e.strokes.map((s) => now.get(s.id) ?? s);
      if (there.length) this.op({ v: 1, type: "stroke.erase", ids: there.map((s) => s.id) }, by);
      if (e.images) e.images = this.removeImages(e.images.map((i) => i.id), by);
    }
    this.change({ significant: true });
  }

  /** Take placed pictures off; returns those that were there, as they were. */
  private removeImages(ids: string[], by: string): PlacedImage[] {
    const there = (this.state.images ?? []).filter((i) => ids.includes(i.id));
    for (const i of there) this.op({ v: 1, type: "image.remove", id: i.id }, by);
    return there;
  }

  /** Put strokes back, except those that are there and those whose page was deleted. */
  private addBack(strokes: Stroke[], by: string): void {
    const present = new Set(this.state.strokes.map((s) => s.id));
    for (const st of strokes) if (!present.has(st.id) && !this.deletedPages.has(st.pageId)) this.op({ v: 1, type: "stroke.add", stroke: st }, by);
  }

  /** An undo step's op still has something to act on. */
  private fits(op: OpMessage): boolean {
    const page = (id: string) => this.state.pages.some((p) => p.id === id);
    if (op.type === "image.add") return page(op.image.pageId) && !this.image(op.image.id);
    if (op.type === "image.update" || op.type === "image.remove") return !!this.image(op.id);
    if (op.type === "layer.restore") return page(op.layer.pageId);
    if (op.type === "layer.merge" || op.type === "layer.delete") return pageLayers(this.state, op.pageId).some((l) => l.id === op.id);
    return op.type === "layer.show" ? page(op.pageId) : true;
  }

  private image(id: string): PlacedImage | undefined {
    return this.state.images?.find((i) => i.id === id);
  }

  /** The stroke as it goes into the log: in the page's newest layer, whatever layer the client thought of. */
  private inNewest(stroke: Stroke): Stroke {
    return { ...stroke, layerId: newestLayer(this.state, stroke.pageId).id };
  }

  /** Round 5: a copy of a page under new ids, to go right after it. */
  private copyOfPage(pageId: string, newPageId: string): PageContent | undefined {
    const c = pageContent(this.state, pageId);
    if (!c) return undefined;
    const layers = pageLayers(this.state, pageId);
    const lid = new Map(layers.map((l) => [l.id, layerId(newPageId, l.n)]));
    // round 7: his answer and the AI's are about the other page
    const out: PageContent = {
      page: { ...withoutReview(structuredClone(c.page)), id: newPageId },
      index: c.index + 1,
      strokes: c.strokes.map((s) => ({ ...s, id: newId("st"), pageId: newPageId, layerId: lid.get(s.layerId ?? "") ?? layerId(newPageId, layers.at(-1)!.n) })),
      layers: layers.map((l) => ({ ...l, id: lid.get(l.id)!, pageId: newPageId })),
    };
    if (c.images) out.images = c.images.map((i) => ({ ...i, id: newId("im"), pageId: newPageId }));
    if (c.steer) {
      out.steer = { ...structuredClone(c.steer), pageId: newPageId };
      delete out.steer.reading;
    }
    return out;
  }

  // ---- sync (round 5; docs/protocol.md "Sync") ----

  private get syncedPath(): string {
    return join(this.dir, "synced.log");
  }

  /**
   * Replay changes a client made while it was apart. Each op is taken once, by its id; where both sides
   * changed the same thing the newer one wins. `joined`: somebody has the design open now, so their page
   * stays where it is, and what comes in may start a round. Returns how many ops were new.
   */
  applySync(ops: SyncOp[], clientId: string, joined: boolean): number {
    this.taken ??= new Set(existsSync(this.syncedPath) ? readFileSync(this.syncedPath, "utf8").split("\n") : []);
    let n = 0;
    let onPage: string | undefined;
    let select: SyncOp | undefined;
    for (const o of ops) {
      const op = o.op;
      if (op.type === "page.select") {
        onPage = op.pageId;
        select = o;
      }
      if (this.taken.has(o.id)) continue;
      n++;
      if (!NOT_SYNCED.has(op.type) && op.type !== "page.select") this.syncOne(o, clientId, onPage, joined);
      // after it is applied: a crash in between replays one op, and those that could double go by id as well
      this.taken.add(o.id);
      appendFileSync(this.syncedPath, `${o.id}\n`);
    }
    if (select && !joined && n > 0) this.syncOne(select, clientId, undefined, joined);
    return n;
  }

  private syncOne(o: SyncOp, clientId: string, onPage: string | undefined, joined: boolean): void {
    let op = o.op;
    const older = (target: string) => (this.changedAt.get(target) ?? 0) > o.t;
    if (op.type === "session.update") {
      op = { ...op };
      if (older("title")) {
        delete op.title;
        delete op.autoTitle;
      }
      if (older("project")) delete op.project;
    } else if (op.type === "layer.show") {
      const { pageId, ids } = op;
      op = { ...op, ids: ids.filter((id) => !older(`show:${pageId}:${id}`)) };
    } else {
      if (op.type === "option.pick" && op.pageId === undefined && onPage) op = { ...op, pageId: onPage };
      if (opTargets(op as OpMessage, this.state.currentPageId).some(older)) return;
    }
    // deleted over there, drawn on here since: the page stays
    if (op.type === "page.delete") {
      const { pageId } = op;
      const last = Math.max(0, ...this.state.strokes.filter((s) => s.pageId === pageId).map((s) => s.points.at(-1)?.t ?? 0), ...(this.state.images ?? []).filter((i) => i.pageId === pageId).map((i) => i.t));
      if (last > o.t) return;
    }
    this.syncing = { t: o.t, quiet: !joined, ...(onPage ? { pageId: onPage } : {}) };
    try {
      // drawn over there on a page deleted here: the page comes back
      const pageId = op.type === "stroke.add" ? op.stroke.pageId : op.type === "image.add" ? op.image.pageId : undefined;
      const known = op.type === "stroke.add" ? this.seen.has(`s:${op.stroke.id}`) : op.type === "image.add" && this.seen.has(`i:${op.image.id}`);
      if (pageId && !known && this.deletedContent.has(pageId)) this.handle({ v: 1, type: "page.restore", pageId }, clientId);
      this.handle(op, clientId);
    } finally {
      this.syncing = undefined;
    }
  }

  /** A picture of this design, in its own folder. A client names it by its path, so the path is not taken on trust. */
  private ownPicture(rel: string | undefined): boolean {
    const file = insideSession(this.dir, rel);
    return !!file && /^(refs|gens)[\\/]/.test(relative(this.dir, file)) && existsSync(file);
  }

  private ownPictures(page: Page): Page {
    const { refImage, underlay, ...rest } = page;
    return {
      ...rest,
      ...(refImage !== undefined && this.ownPicture(refImage) ? { refImage } : {}),
      ...(underlay && (underlay.image === undefined || this.ownPicture(underlay.image)) ? { underlay } : {}),
    };
  }

  /**
   * Round 2 (P): add what a `session.import` carries that this session has not seen: pages, then strokes
   * on pages it has, then transcript lines (round 4 U), then the client's current page. Logged as ordinary
   * ops by `by` (lines as `transcript.final`), never erases, and not on anyone's undo stack. Returns the
   * number of entries written.
   */
  importContent(pages: Page[], strokes: Stroke[], currentPageId: string, by: string, segments: Segment[] = [], quiet = false): number {
    let n = 0;
    const has = (id: string) => this.state.pages.some((p) => p.id === id);
    for (const page of pages) {
      if (has(page.id) || this.seen.has(`p:${page.id}`)) continue;
      this.op({ v: 1, type: "page.add", page }, by);
      n++;
    }
    for (const stroke of strokes) {
      if (this.seen.has(`s:${stroke.id}`) || this.state.strokes.some((s) => s.id === stroke.id) || !has(stroke.pageId)) continue;
      this.op({ v: 1, type: "stroke.add", stroke: this.inNewest(stroke) }, by);
      n++;
    }
    for (const segment of segments) if (this.addSegment(segment)) n++;
    if (has(currentPageId) && this.state.currentPageId !== currentPageId) {
      this.op({ v: 1, type: "page.select", pageId: currentPageId }, by);
      n++;
    }
    if (n > 0 && !quiet) this.emit("change", { significant: true } satisfies Change);
    return n;
  }

  /** Round 4 (U): a finished line a client made, once. Segments are never removed, so a known id means seen. */
  private addSegment(segment: Segment): boolean {
    if (!segment.final || this.state.segments.some((x) => x.id === segment.id)) return false;
    this.record({ v: 1, type: "transcript.final", segment: withoutHeard(segment, this.state.segments) });
    return true;
  }

  /** Handle one validated client message from clientId. */
  handle(msg: ClientMessage, clientId: string): void {
    switch (msg.type) {
      case "hello":
      case "session.import":
      case "ping":
        return; // handled by the hub
      case "stroke.add": {
        if (this.seen.has(`s:${msg.stroke.id}`)) return;
        const { pageId } = msg.stroke;
        const top = newestLayer(this.state, pageId);
        // ink he cannot see would look like a broken pen
        if (top.hidden) this.op({ v: 1, type: "layer.show", pageId, ids: [top.id], on: true }, clientId);
        const stroke = this.inNewest(msg.stroke);
        this.step(clientId, { kind: "add", strokes: [stroke] });
        this.op({ ...msg, stroke }, clientId);
        this.saveStacks();
        this.change({ points: msg.stroke.points.length });
        return;
      }
      case "stroke.erase": {
        const strokes = this.live(msg.ids);
        // sent on as the ops every client knows: the erase, then one image.remove each
        const images = this.removeImages(msg.images ?? [], clientId);
        if (strokes.length === 0 && images.length === 0) return;
        this.step(clientId, { kind: "erase", strokes, ...(images.length ? { images } : {}) });
        if (strokes.length) this.op({ v: 1, type: "stroke.erase", ids: strokes.map((s) => s.id) }, clientId);
        this.saveStacks();
        this.change({ significant: true });
        return;
      }
      case "undo":
      case "redo": {
        const st = this.stack(clientId);
        const from = msg.type === "undo" ? st.undo : st.redo;
        const to = msg.type === "undo" ? st.redo : st.undo;
        const e = from.pop();
        if (!e) return;
        to.push(e);
        this.replayEntry(e, msg.type === "undo", clientId);
        this.dropSelections(clientId);
        this.saveStacks();
        return;
      }
      case "page.add":
        if (this.seen.has(`p:${msg.page.id}`)) return;
        // only the server puts a page in a set
        this.op({ ...msg, page: this.ownPictures(withoutReview(msg.page)) }, clientId);
        return;
      case "page.select":
        if (!this.state.pages.some((p) => p.id === msg.pageId) || this.state.currentPageId === msg.pageId) return;
        this.op(msg, clientId);
        return;
      case "selection.add":
        if (this.seen.has(`l:${msg.selection.id}`)) return;
        this.op(msg, clientId);
        this.change({ significant: true, lasso: true });
        return;
      case "transcript.edit": {
        const seg = this.state.segments.find((s) => s.id === msg.segmentId);
        // whitespace-only text empties the segment: kept, hidden, ignored by generation (v1.1)
        const text = msg.text.trim() === "" ? "" : msg.text;
        if (!seg || seg.text === text) return;
        const words = text === "" ? [] : alignEdit(segmentWords(seg), text, seg.t0);
        this.op({ v: 1, type: "transcript.edit", segmentId: msg.segmentId, text }, clientId);
        // the aligned word times go into the log as the segment's new final form
        const updated: Segment = { ...seg, text, words, edited: true };
        if (words.length) {
          updated.t0 = Math.min(seg.t0, words[0]!.t0);
          updated.t1 = Math.max(seg.t1, words[words.length - 1]!.t1);
        }
        this.record({ v: 1, type: "transcript.final", segment: updated });
        this.change({ significant: true });
        return;
      }
      case "transcript.add": {
        const words = msg.segment.text.split(/\s+/).filter(Boolean).length;
        if (words && this.addSegment(msg.segment)) this.change({ words, utteranceEnded: true });
        return;
      }
      case "note.add": {
        if (this.seen.has(`n:${msg.id}`) || this.state.segments.some((x) => x.id === msg.id)) return;
        this.seen.add(`n:${msg.id}`);
        const tokens = msg.text.split(/\s+/).filter(Boolean);
        if (tokens.length === 0) return;
        const seg: Segment = {
          id: msg.id,
          text: msg.text,
          words: tokens.map((w) => ({ w, t0: msg.t, t1: msg.t })),
          final: true,
          src: "typed",
          t0: msg.t,
          t1: msg.t,
        };
        this.record({ v: 1, type: "transcript.final", segment: seg });
        this.change({ words: tokens.length, utteranceEnded: true });
        return;
      }
      case "budget.extend":
        this.emit("budget.extend", msg.aud);
        return;
      case "option.pick": {
        const page = this.state.pages.find((p) => p.id === (msg.pageId ?? this.state.currentPageId));
        if (!page) return;
        const pageId = page.id;
        if (msg.optionId === null) {
          if (!page.underlay) return;
          this.op({ v: 1, type: "option.pick", optionId: null, pageId }, clientId);
          this.change({ significant: true });
          return;
        }
        // look the option up in the full round history (state.rounds on the server is untrimmed)
        const option = findOption(this.state, msg.optionId);
        if (!option) return;
        const opacity = msg.opacity ?? (page.underlay?.optionId === msg.optionId ? page.underlay.opacity : 1);
        const op: OpMessage = { v: 1, type: "option.pick", optionId: msg.optionId, opacity, pageId };
        if (option.image !== undefined) op.image = option.image;
        if (page.underlay?.optionId === msg.optionId) {
          // same option, new opacity: opacity only, the page is not dirty
          if (page.underlay.opacity === opacity) {
            // picked again while it is switched off: he wants to see it
            if (page.underlay.hidden) this.handle({ v: 1, type: "layer.show", pageId, ids: ["picture"], on: true }, clientId);
            return;
          }
          this.op(op, clientId);
          return;
        }
        const round = this.roundOf(msg.optionId);
        if (round) op.layer = layerForPick(this.state, pageId, round.id, round.t);
        this.op(op, clientId);
        this.dropSelections(clientId, pageId);
        this.change({ picked: true });
        return;
      }
      case "page.rename": {
        const page = this.state.pages.find((p) => p.id === msg.pageId);
        if (!page || (page.title ?? "") === msg.title) return;
        this.op({ v: 1, type: "page.rename", pageId: msg.pageId, title: msg.title }, clientId);
        return;
      }
      case "page.delete": {
        const i = this.state.pages.findIndex((p) => p.id === msg.pageId);
        if (i < 0) return;
        if (this.state.pages.length <= 1) {
          // round 5: deleting the only page leaves a blank one
          const blank = newId("pg");
          this.blankFor.set(msg.pageId, blank);
          this.op({ v: 1, type: "page.add", page: { id: blank, aspect: this.state.pages[0]!.aspect } }, clientId);
        }
        const wasCurrent = this.state.currentPageId === msg.pageId;
        this.op({ v: 1, type: "page.delete", pageId: msg.pageId }, clientId);
        if (wasCurrent) {
          // the reducer already moved to the nearest page; the op tells older clients and the live engine
          const next = nearestPage(this.state.pages, i);
          this.op({ v: 1, type: "page.select", pageId: next }, clientId);
        }
        return;
      }
      case "session.update": {
        const op: OpMessage = { v: 1, type: "session.update" };
        if (msg.title !== undefined && msg.title.trim() !== "" && msg.title !== this.state.title) op.title = msg.title;
        if (msg.project !== undefined && msg.project !== (this.state.project ?? "")) op.project = msg.project;
        if (msg.autoTitle !== undefined) op.autoTitle = msg.autoTitle;
        // handed back to the AI: the page's own name stands in until the next pictures
        const named = this.state.pages[0]?.title;
        if (msg.autoTitle && op.title === undefined && named && named !== this.state.title) op.title = named;
        if (op.title === undefined && op.project === undefined && op.autoTitle === undefined) return;
        this.op(op, clientId);
        return;
      }
      case "selection.remove":
        if (!this.state.selections.some((x) => x.id === msg.id)) return;
        this.op({ v: 1, type: "selection.remove", id: msg.id }, clientId);
        return;
      case "page.restore": {
        const content = this.deletedContent.get(msg.pageId);
        if (!content || this.state.pages.some((p) => p.id === msg.pageId)) return;
        this.op({ v: 1, type: "page.restore", pageId: msg.pageId, content }, clientId);
        const blank = this.blankFor.get(msg.pageId);
        this.blankFor.delete(msg.pageId);
        if (blank && this.state.pages.some((p) => p.id === blank) && !pageHasContent(this.state, blank)) this.handle({ v: 1, type: "page.delete", pageId: blank }, clientId);
        return;
      }
      case "page.move": {
        const from = this.state.pages.findIndex((p) => p.id === msg.pageId);
        const index = Math.min(msg.index, this.state.pages.length - 1);
        if (from < 0 || from === index) return;
        this.op({ v: 1, type: "page.move", pageId: msg.pageId, index }, clientId);
        return;
      }
      case "page.duplicate": {
        if (this.seen.has(`p:${msg.newId}`) || this.state.pages.some((p) => p.id === msg.newId)) return;
        const content = this.copyOfPage(msg.pageId, msg.newId);
        if (content) this.op({ v: 1, type: "page.duplicate", pageId: msg.pageId, newId: msg.newId, content }, clientId);
        return;
      }
      case "review.verdict": {
        const r = this.state.pages.find((p) => p.id === msg.pageId)?.review;
        if (!r || (r.verdictT ?? 0) > msg.t || (msg.verdict === null && r.verdict === undefined)) return;
        this.op(msg, clientId);
        return;
      }
      case "image.add": {
        const im = msg.image;
        if (this.seen.has(`i:${im.id}`) || !this.state.pages.some((p) => p.id === im.pageId)) return;
        if (!this.ownPicture(im.image)) return;
        this.undoable(clientId, [msg], [{ v: 1, type: "image.remove", id: im.id }]);
        this.change({ significant: true });
        return;
      }
      case "image.update": {
        const old = this.image(msg.id);
        if (!old) return;
        const back: ImageUpdateMsg = { v: 1, type: "image.update", id: msg.id };
        const next: ImageUpdateMsg = { v: 1, type: "image.update", id: msg.id };
        for (const k of ["x", "y", "w", "h", "rot", "z"] as const) {
          if (msg[k] === undefined || msg[k] === old[k]) continue;
          next[k] = msg[k];
          back[k] = old[k];
        }
        if (Object.keys(next).length === 3) return;
        this.undoable(clientId, [next], [back]);
        if (!old.hidden) this.change({ significant: true });
        return;
      }
      case "image.remove": {
        const old = this.image(msg.id);
        if (!old) return;
        this.undoable(clientId, [{ v: 1, type: "image.remove", id: msg.id }], [{ v: 1, type: "image.add", image: old }]);
        if (!old.hidden) this.change({ significant: true });
        return;
      }
      case "layer.show": {
        const { pageId, on } = msg;
        const page = this.state.pages.find((p) => p.id === pageId);
        if (!page) return;
        const layers = pageLayers(this.state, pageId);
        const ids = msg.ids.filter((id) => {
          const it = id === "picture" ? page.underlay : (layers.find((l) => l.id === id) ?? this.state.images?.find((i) => i.id === id && i.pageId === pageId));
          return !!it && !!it.hidden === on;
        });
        if (ids.length === 0) return;
        const key = aiPageKey(this.state, pageId);
        this.undoable(clientId, [{ v: 1, type: "layer.show", pageId, ids, on }], [{ v: 1, type: "layer.show", pageId, ids, on: !on }]);
        if (aiPageKey(this.state, pageId) !== key) this.change({ significant: true });
        return;
      }
      case "layer.merge": {
        const layers = pageLayers(this.state, msg.pageId);
        const layer = layers.find((l) => l.id === msg.id);
        if (!layer || layer === layers.at(-1) || !this.state.pages.some((p) => p.id === msg.pageId)) return;
        const ids = layerStrokes(this.state, msg.pageId, msg.id).map((x) => x.id);
        this.undoable(clientId, [{ v: 1, type: "layer.merge", pageId: msg.pageId, id: msg.id }], [{ v: 1, type: "layer.restore", layer, ids }]);
        this.change({ significant: true });
        return;
      }
      case "layer.delete": {
        const layers = pageLayers(this.state, msg.pageId);
        const layer = layers.find((l) => l.id === msg.id);
        if (!layer || !this.state.pages.some((p) => p.id === msg.pageId)) return;
        const strokes = layerStrokes(this.state, msg.pageId, msg.id);
        if (strokes.length === 0 && layer === layers.at(-1)) return;
        const key = aiPageKey(this.state, msg.pageId);
        this.step(clientId, { kind: "layer", layer, strokes });
        this.op({ v: 1, type: "layer.delete", pageId: msg.pageId, id: msg.id }, clientId);
        this.saveStacks();
        if (aiPageKey(this.state, msg.pageId) !== key) this.change({ significant: true });
        return;
      }
      case "layer.restore":
        return; // the server's own (undo)
      case "steer.set":
      case "steer.lock":
      case "steer.reset":
      case "steer.use":
      case "steer.remove":
      case "steer.custom": {
        if (!this.state.pages.some((p) => p.id === msg.pageId)) return;
        if (msg.type === "steer.custom" ? msg.text.trim() === "" : !steerAfter(steerOf(this.state, msg.pageId), msg)) return;
        this.op(msg, clientId);
        if (!this.syncing?.quiet) this.emit("steer", msg, clientId);
        return;
      }
      case "stroke.progress":
      case "presence":
        return; // relayed / emitted by the hub, never logged
      case "live.set":
        if (this.state.live === msg.on) return;
        this.op(msg, clientId);
        this.emit("live", msg.on);
        return;
      case "mic.state":
        this.op(msg, clientId);
        this.emit("mic", clientId, msg.on);
        return;
      case "option.refine":
        this.emit("refine", msg.optionId);
        return;
      case "option.more":
        this.emit("more");
        return;
      case "send":
        this.record({ v: 1, type: "claude", state: "sent", t: Date.now() });
        this.emit("send", msg.note);
        return;
    }
  }
}
