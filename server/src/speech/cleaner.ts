// Runs speech cleanup on each final segment of a session (round 3 C).
//
// The raw final is already on every screen when clean() starts. The cleaner asks
// the model for the cleaned lines (with the one or two lines before it as context, so a
// correction across a pause still resolves), diffs and checks them (cleanup.ts), and records
// a new transcript.final for each line whose text changed: same id, cleaned text,
// the raw words untouched. Rules:
// - nothing blocks: a failure or no answer within timeoutMs leaves the raw final;
// - user edits win: a segment edited before the answer lands is left alone, and an
//   edited segment is never sent for cleanup or used as editable context;
// - typed notes are not cleaned;
// - one call at a time per session, so each call sees the previous line cleaned.
import type { Segment, ServerMessage, SessionState } from "../../../shared/src/protocol.js";
import type { CleanupModel } from "../providers/cleanup-haiku.js";
import { applyChanges, needsCleanup, type CleanupLine, type CleanupRequest } from "./cleanup.js";

export interface CleanerSession {
  readonly state: SessionState;
  record(msg: ServerMessage): unknown;
}

export interface CleanerOptions {
  /** give up and keep the raw final after this long (brief: 1.5 s) */
  timeoutMs: number;
  /** earlier lines that ended within this long before the new one are context */
  contextMs: number;
  /** at most this many earlier lines */
  maxContext: number;
  /** the settings switch (speechCleanup), read on every final */
  enabled(): boolean;
  /** the project's terms and names */
  context(project: string | undefined): { terms: string[]; names: { name: string; looks?: string }[] };
  /** spend of each call, for the budget */
  charge?(s: CleanerSession, aud: number): void;
  log?(m: string): void;
  /** skip the call for lines needsCleanup() finds nothing in (default on; the eval turns it off to test the model) */
  prefilter?: boolean;
}

export const CLEANER_DEFAULTS = { timeoutMs: 1500, contextMs: 10000, maxContext: 2 };

export type CleanStatus = "cleaned" | "unchanged" | "plain" | "off" | "skipped" | "timeout" | "failed";

export interface CleanOutcome {
  status: CleanStatus;
  /** ms from clean() to the cleaned text being recorded (or to giving up) */
  ms: number;
  costAud: number;
  /** ids of the segments whose text changed */
  changed: string[];
  /** segments the edits would have changed but the user had edited meanwhile */
  keptEdits: string[];
  error?: string;
}

const tokens = (text: string) => text.split(/\s+/).filter(Boolean);
const textOf = (state: SessionState, id: string) => state.segments.find((x) => x.id === id)?.text;

export class TranscriptCleaner {
  private queues = new WeakMap<object, Promise<unknown>>();

  constructor(
    private model: CleanupModel | undefined,
    private o: CleanerOptions,
  ) {}

  get active(): boolean {
    return !!this.model && this.o.enabled();
  }

  /** Clean one recorded final. Never rejects; resolves once the cleaned text is recorded or the cleaner gave up. */
  clean(s: CleanerSession, seg: Segment): Promise<CleanOutcome> {
    const t0 = Date.now();
    const prev = this.queues.get(s) ?? Promise.resolve();
    const run = prev.then(() => this.run(s, seg, t0));
    this.queues.set(
      s,
      run.catch(() => undefined),
    );
    return run;
  }

  private outcome(t0: number, status: CleanStatus, extra: Partial<CleanOutcome> = {}): CleanOutcome {
    return { status, ms: Date.now() - t0, costAud: 0, changed: [], keptEdits: [], ...extra };
  }

  /** The request for `seg`, or undefined when it is not to be cleaned. */
  request(state: SessionState, seg: Segment): CleanupRequest | undefined {
    if (!seg.final || seg.src === "typed" || seg.edited || !tokens(seg.text).length) return undefined;
    const i = state.segments.findIndex((x) => x.id === seg.id);
    const before = (i >= 0 ? state.segments.slice(0, i) : state.segments.filter((x) => x.id !== seg.id))
      .filter((x) => x.final && x.src !== "typed" && !x.edited && tokens(x.text).length && x.t1 >= seg.t0 - this.o.contextMs && x.t0 <= seg.t0)
      .slice(-this.o.maxContext);
    // earlier lines go as said (raw words), so a correction whose cue an earlier cleanup already
    // dropped can still finish; the new line is raw anyway
    const line = (x: Segment): CleanupLine => ({ segmentId: x.id, words: x.words.length ? x.words.map((w) => w.w) : tokens(x.text) });
    const { terms, names } = this.o.context(state.project);
    return { context: before.map(line), line: line(seg), terms, names, ...(state.project ? { project: state.project } : {}) };
  }

  private async run(s: CleanerSession, seg: Segment, t0: number): Promise<CleanOutcome> {
    if (!this.model || !this.o.enabled()) return this.outcome(t0, "off");
    const current = s.state.segments.find((x) => x.id === seg.id) ?? seg;
    const req = this.request(s.state, current);
    if (!req) return this.outcome(t0, "skipped");
    // a line with no cue, filler, repeat or near-miss of a project term stays as said, with no call
    if (this.o.prefilter !== false && !needsCleanup(req)) return this.outcome(t0, "plain");
    // each line's text when the request went out: a line that changed since (an edit) is left alone
    const sent = new Map([...req.context, req.line].map((l) => [l.segmentId, textOf(s.state, l.segmentId)]));
    const ac = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ac.abort();
    }, this.o.timeoutMs);
    let reply;
    try {
      reply = await Promise.race([
        this.model.clean(req, ac.signal),
        new Promise<never>((_, reject) => ac.signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true })),
      ]);
    } catch (e) {
      const costAud = Number((e as { costAud?: unknown }).costAud) || 0;
      if (costAud) this.o.charge?.(s, costAud);
      const error = (e as Error).message;
      if (!timedOut) this.o.log?.(`speech cleanup failed: ${error}`);
      return this.outcome(t0, timedOut ? "timeout" : "failed", { costAud, error });
    } finally {
      clearTimeout(timer);
    }
    if (reply.costAud) this.o.charge?.(s, reply.costAud);
    const { changed, rejected } = applyChanges(req, reply.changes);
    if (rejected) this.o.log?.(`speech cleanup answer dropped: ${rejected}`);
    const done: string[] = [];
    const keptEdits: string[] = [];
    for (const [id, words] of changed) {
      const now = s.state.segments.find((x) => x.id === id);
      // the user edited it (or it changed some other way) while the model was answering: theirs wins
      if (!now || now.edited || now.text !== sent.get(id)) {
        keptEdits.push(id);
        continue;
      }
      const text = words.join(" ");
      // a line that was only filler goes out of use, as an emptied edit does (protocol v1.1)
      const next: Segment = text ? { ...now, text } : { ...now, text: "", edited: true };
      s.record({ v: 1, type: "transcript.final", segment: next });
      done.push(id);
    }
    return this.outcome(t0, done.length ? "cleaned" : "unchanged", { costAud: reply.costAud, changed: done, keptEdits, ...(rejected ? { error: rejected } : {}) });
  }
}
