// Change feed for the local API (round 3): GET /api/local/live?project=<name> streams `focus`,
// `frame` and `status` for the focus session (docs/protocol.md, "Round 3: local API").
//
// Focus session: the project's session with the latest client activity, else the latest of any
// project. Activity is what the hub reports (a client joined, sent a message, drew); a session no
// client has touched since the server started ranks below every touched one, by its last change on disk. This is the same
// project matching the Send event uses (mcp/server.ts subscribe: the project's own first, else all).
//
// `frame` says the focus page's pixels changed: rev is the session rev; live: true when only ink in
// progress changed. At most 30 a second per subscriber (FRAME_MIN_INTERVAL_MS); a burst ends with one
// trailing frame so the last change is never lost.
import type { ClaudeStatus, ServerMessage, SessionState } from "../../../shared/src/protocol.js";
import type { Session } from "../session/session.js";
import type { LiveInk } from "./live-ink.js";

export const FRAME_MAX_PER_SECOND = 30;
export const FRAME_MIN_INTERVAL_MS = Math.ceil(1000 / FRAME_MAX_PER_SECOND);

export interface FocusEvent {
  sessionId: string | null;
  title?: string;
  project?: string;
  pageId?: string;
  pageIndex?: number;
  pageCount?: number;
  /** the session's page ids in order (Previous and Next in the terminal pane) */
  pageIds?: string[];
  aspect?: number;
}

export interface FrameEvent {
  sessionId: string;
  pageId: string;
  rev: number;
  live: boolean;
}

export interface StatusOption {
  slot: number;
  id: string;
  image?: string;
  state: "pending" | "ready" | "failed";
  picked: boolean;
}

export interface StatusEvent {
  gpu: SessionState["gpu"];
  gpuEtaMs?: number;
  budget: SessionState["budget"];
  transcript: { text: string; final: boolean };
  options: StatusOption[];
  clients: { phone: number; web: number };
  speechAvailable: boolean;
  /** the last Send and Claude's last line (SessionState.claude), when there has been one */
  sent?: ClaudeStatus;
}

export type FeedSend = ((event: "focus", data: FocusEvent) => void) &
  ((event: "frame", data: FrameEvent) => void) &
  ((event: "status", data: StatusEvent) => void);

export interface FeedDeps {
  /** sessions newest first (SessionStore.list) and by id (SessionStore.get) */
  store: { list(): { id: string; project?: string; updatedAt: number }[]; get(id: string): Session | undefined };
  ink: LiveInk;
  /** joined clients of a session by role (Hub.roleCounts) */
  clients?: (sessionId: string) => { phone: number; web: number };
  speechAvailable?: () => boolean;
  now?: () => number;
}

/** Messages after which the status may have changed. */
const STATUS_TYPES = new Set<ServerMessage["type"]>(["gpu", "budget", "transcript.partial", "transcript.final", "round.started", "option.ready", "option.failed", "claude", "op"]);

interface Sub {
  project?: string;
  send: (event: string, data: unknown) => void;
  session?: Session;
  unbind?: () => void;
  focusJson?: string;
  statusJson?: string;
  pageKey?: string;
  lastFrameAt: number;
  pending?: { live: boolean };
  timer?: ReturnType<typeof setTimeout>;
}

/** The focus page's visible state apart from ink in progress: changes mean a new frame. */
function pageKey(s: Session): string {
  const pageId = s.state.currentPageId;
  const sel = s.state.selections.filter((x) => x.pageId === pageId).slice(-1)[0];
  return `${pageId}|${s.pageRev(pageId)}|${sel?.id ?? ""}`;
}

export function focusOf(s: Session | undefined): FocusEvent {
  if (!s) return { sessionId: null };
  const st = s.state;
  const pageIndex = Math.max(0, st.pages.findIndex((p) => p.id === st.currentPageId));
  const page = st.pages[pageIndex];
  const out: FocusEvent = { sessionId: s.id, title: st.title, pageId: st.currentPageId, pageIndex, pageCount: st.pages.length, pageIds: st.pages.map((p) => p.id), aspect: page?.aspect ?? 0.75 };
  if (st.project) out.project = st.project;
  return out;
}

export function statusOf(st: SessionState, partial: { text: string; final: boolean } | undefined, clients: { phone: number; web: number }, speech: boolean): StatusEvent {
  const page = st.pages.find((p) => p.id === st.currentPageId);
  const round = st.rounds.filter((r) => r.pageId === st.currentPageId).slice(-1)[0];
  const options: StatusOption[] = (round?.options ?? []).map((o) => {
    const x: StatusOption = { slot: o.slot, id: o.id, state: o.status, picked: page?.underlay?.optionId === o.id };
    if (o.image) x.image = o.image;
    return x;
  });
  options.sort((a, b) => a.slot - b.slot);
  const lastFinal = [...st.segments].reverse().find((x) => x.final && x.text.trim() !== "");
  const out: StatusEvent = {
    gpu: st.gpu,
    budget: st.budget,
    transcript: partial ?? { text: lastFinal?.text ?? "", final: true },
    options,
    clients,
    speechAvailable: speech && st.speechAvailable !== false,
  };
  if (st.gpu === "warming" && st.gpuEtaMs !== undefined) out.gpuEtaMs = st.gpuEtaMs;
  if (st.claude) out.sent = st.claude;
  return out;
}

export class LiveFeed {
  private subs = new Set<Sub>();
  private activityAt = new Map<string, number>();
  private lastStamp = 0;
  /** the newest partial transcript per session; cleared by the next final */
  private partials = new Map<string, { text: string; final: boolean }>();
  private now: () => number;
  private onInk = (sessionId: string, pageId: string) => {
    for (const sub of this.subs) if (sub.session?.id === sessionId && sub.session.state.currentPageId === pageId) this.frame(sub, true);
  };

  constructor(private deps: FeedDeps) {
    this.now = deps.now ?? Date.now;
    deps.ink.on("change", this.onInk);
  }

  /** The focus session for a project (or for none). */
  focusFor(project: string | undefined): Session | undefined {
    const rows = this.deps.store.list();
    // a session with client activity since the server started outranks one without; then newest first
    const later = (r: { id: string; updatedAt: number }, best: { id: string; updatedAt: number }) => {
      const a = this.activityAt.get(r.id);
      const b = this.activityAt.get(best.id);
      if (a !== undefined || b !== undefined) return (a ?? -Infinity) > (b ?? -Infinity);
      return r.updatedAt > best.updatedAt;
    };
    const pick = (list: typeof rows) => list.reduce<(typeof rows)[number] | undefined>((best, r) => (!best || later(r, best) ? r : best), undefined);
    const own = project ? rows.filter((r) => r.project === project) : [];
    const row = pick(own.length ? own : rows);
    return row ? this.deps.store.get(row.id) : undefined;
  }

  /** A client joined, drew or sent something in this session (hub hook). */
  activity(sessionId: string): void {
    // strictly increasing, so two sessions active in the same millisecond still have an order
    this.lastStamp = Math.max(this.now(), this.lastStamp + 0.001);
    this.activityAt.set(sessionId, this.lastStamp);
    let refocus = false;
    for (const sub of this.subs) if (sub.session?.id !== sessionId) refocus = true;
    if (refocus) for (const sub of this.subs) this.refocus(sub);
  }

  /** Joined clients of this session changed (hub hook): re-send status if it differs. */
  clientsChanged(sessionId: string): void {
    for (const sub of this.subs) if (sub.session?.id === sessionId) this.status(sub);
  }

  subscribe(project: string | undefined, send: FeedSend | ((event: string, data: unknown) => void)): () => void {
    const sub: Sub = { send: send as (e: string, d: unknown) => void, lastFrameAt: Number.NEGATIVE_INFINITY };
    if (project) sub.project = project;
    this.subs.add(sub);
    this.refocus(sub);
    return () => this.drop(sub);
  }

  get subscriberCount(): number {
    return this.subs.size;
  }

  private drop(sub: Sub): void {
    sub.unbind?.();
    if (sub.timer) clearTimeout(sub.timer);
    this.subs.delete(sub);
  }

  private refocus(sub: Sub): void {
    const s = this.focusFor(sub.project);
    if (s !== sub.session) {
      sub.unbind?.();
      delete sub.unbind;
      sub.session = s;
      if (s) {
        const fn = (m: ServerMessage) => this.onMessage(sub, s, m);
        s.on("broadcast", fn);
        sub.unbind = () => s.off("broadcast", fn);
      }
    }
    this.focus(sub);
  }

  private onMessage(sub: Sub, s: Session, m: ServerMessage): void {
    if (m.type === "transcript.partial") this.partials.set(s.id, { text: m.segment.text, final: false });
    if (m.type === "transcript.final") this.partials.delete(s.id);
    if (m.type === "op" || m.type === "ref.pushed") this.focus(sub);
    if (STATUS_TYPES.has(m.type)) this.status(sub);
  }

  /** Send focus if it changed; a changed page also sends status and a frame. */
  private focus(sub: Sub): void {
    const f = focusOf(sub.session);
    const json = JSON.stringify(f);
    if (json !== sub.focusJson) {
      sub.focusJson = json;
      sub.send("focus", f);
    }
    this.status(sub);
    if (sub.session) {
      const key = `${sub.session.id}|${pageKey(sub.session)}`;
      if (key !== sub.pageKey) {
        sub.pageKey = key;
        this.frame(sub, false);
      }
    }
  }

  private status(sub: Sub): void {
    const s = sub.session;
    if (!s) return;
    const st = statusOf(s.state, this.partials.get(s.id), this.deps.clients?.(s.id) ?? { phone: 0, web: 0 }, this.deps.speechAvailable?.() ?? true);
    const json = JSON.stringify(st);
    if (json === sub.statusJson) return;
    sub.statusJson = json;
    sub.send("status", st);
  }

  /** A frame event, at most one per FRAME_MIN_INTERVAL_MS; a non-live change wins over a live one. */
  private frame(sub: Sub, live: boolean): void {
    sub.pending = { live: (sub.pending?.live ?? true) && live };
    if (sub.timer) return;
    const wait = sub.lastFrameAt + FRAME_MIN_INTERVAL_MS - this.now();
    if (wait <= 0) this.flush(sub);
    else sub.timer = setTimeout(() => this.flush(sub), wait);
  }

  private flush(sub: Sub): void {
    delete sub.timer;
    const p = sub.pending;
    const s = sub.session;
    delete sub.pending;
    if (!p || !s || !this.subs.has(sub)) return;
    sub.lastFrameAt = this.now();
    sub.send("frame", { sessionId: s.id, pageId: s.state.currentPageId, rev: s.state.rev, live: p.live } satisfies FrameEvent);
  }

  close(): void {
    this.deps.ink.off("change", this.onInk);
    for (const sub of [...this.subs]) this.drop(sub);
  }
}
