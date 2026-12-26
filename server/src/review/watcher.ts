// Round 7: his marks and words on pictures that were put up go out by themselves. A page he has left alone for
// a moment is written down as a packet (review/packet.ts), and one line is added to data/feedback/stream.jsonl,
// which another process follows with `tail -F`.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ServerMessage } from "../../../shared/src/protocol.js";
import type { FusionConfig } from "../config.js";
import type { Session } from "../session/session.js";
import type { SessionStore } from "../session/store.js";
import { feedbackKey, pictureDir, writeFeedback, type FeedbackPacket } from "./packet.js";
import type { ReviewSets } from "./sets.js";

/** Designs with a set this young are looked at again when the server starts. */
const RECENT_MS = 7 * 24 * 3600 * 1000;

interface Watched {
  key: string;
  timer?: ReturnType<typeof setTimeout>;
}

export class FeedbackWatcher {
  readonly streamPath: string;
  /** by session and page */
  private pages = new Map<string, Watched>();
  private attached = new WeakSet<Session>();
  /** one packet at a time for a page */
  private writing = new Map<string, Promise<void>>();
  private closed = false;

  constructor(
    private store: SessionStore,
    private sets: ReviewSets,
    private fusion: FusionConfig,
    private log: (m: string) => void,
    /** Nothing new on a page for this long means he has paused. Speech cleanup and slow words fit inside it. */
    private pauseMs: number,
  ) {
    this.streamPath = join(sets.root, "stream.jsonl");
    mkdirSync(sets.root, { recursive: true });
    appendFileSync(this.streamPath, ""); // so that a follower can start before the first line
    store.on("open", (s: Session) => this.attach(s));
  }

  /** After a restart: feedback he gave just before it, or on a phone that was away. */
  recheck(now = Date.now()): void {
    for (const set of this.sets.since(now - RECENT_MS)) this.store.get(set.sessionId);
  }

  private attach(s: Session): void {
    if (this.attached.has(s) || !s.state.pages.some((p) => p.review)) return;
    this.attached.add(s);
    s.on("broadcast", (m: ServerMessage) => {
      if (m.type === "transcript.partial") return this.hold(s, m.segment.pageId);
      if (m.type !== "op" && m.type !== "transcript.final" && m.type !== "ref.pushed") return;
      // after every client has the change itself
      setImmediate(() => {
        if (m.type === "ref.pushed") this.takeIn(s, m.page.id);
        if (m.type === "op" && m.op.type === "page.add") this.takeIn(s, m.op.page.id);
        if (m.type === "op" && m.op.type === "page.duplicate") this.takeIn(s, m.op.newId);
        this.look(s);
      });
    });
    setImmediate(() => this.look(s));
  }

  /** A page he adds among the pictures belongs to the set: it may be the drawing that says it best. */
  private takeIn(s: Session, pageId: string): void {
    const page = s.state.pages.find((p) => p.id === pageId);
    const last = s.state.pages.reduce((m, p) => Math.max(m, p.review?.n ?? 0), 0);
    const setId = s.state.pages.find((p) => p.review)?.review?.setId;
    if (page && !page.review && setId) s.record({ v: 1, type: "review", pageId, setId, n: last + 1 });
  }

  /** The pen is moving, or words are coming: not a pause. */
  hold(s: Session, pageId: string | undefined): void {
    const w = this.pages.get(`${s.id}|${pageId}`);
    if (w?.timer) this.wait(s, pageId!, w);
  }

  private wait(s: Session, pageId: string, w: Watched): void {
    clearTimeout(w.timer);
    w.timer = setTimeout(() => {
      delete w.timer;
      void this.write(s, pageId);
    }, this.pauseMs);
    w.timer.unref?.();
  }

  private look(s: Session): void {
    if (this.closed) return;
    for (const page of s.state.pages) {
      if (!page.review) continue;
      const at = `${s.id}|${page.id}`;
      const key = feedbackKey(s, page);
      let w = this.pages.get(at);
      if (!w) this.pages.set(at, (w = { key: this.savedKey(s, page.id) }));
      if (w.key === key) continue;
      w.key = key;
      if (!page.review.pending && key !== this.savedKey(s, page.id)) s.record({ v: 1, type: "review", pageId: page.id, pending: true });
      this.wait(s, page.id, w);
    }
  }

  /** The key of the newest packet of a page: "" when there is none. */
  private savedKey(s: Session, pageId: string): string {
    const page = s.state.pages.find((p) => p.id === pageId);
    const set = page?.review && this.sets.get(page.review.setId);
    if (!page?.review?.saved || !set) return "";
    try {
      const p = join(pictureDir(this.sets.root, set, page.review.n), `v${page.review.saved.version}`, "packet.json");
      return (JSON.parse(readFileSync(p, "utf8")) as FeedbackPacket).key;
    } catch {
      return feedbackKey(s, page); // the packets were deleted: what they said is old news
    }
  }

  private write(s: Session, pageId: string): Promise<void> {
    const at = `${s.id}|${pageId}`;
    const next = (this.writing.get(at) ?? Promise.resolve()).then(() => this.writeOne(s, pageId)).catch((e) => this.log(`feedback ${at}: ${(e as Error).stack ?? e}`));
    this.writing.set(at, next);
    void next.then(() => this.writing.get(at) === next && this.writing.delete(at));
    return next;
  }

  private async writeOne(s: Session, pageId: string): Promise<void> {
    const page = s.state.pages.find((p) => p.id === pageId);
    const set = page?.review && this.sets.get(page.review.setId);
    if (this.closed || !page?.review || !set) return;
    if (feedbackKey(s, page) === this.savedKey(s, pageId)) {
      // drawn and undone within the pause: what is there has been told already
      if (page.review.pending) s.record({ v: 1, type: "review", pageId, pending: false });
      return;
    }
    const t = Date.now();
    const version = (page.review.saved?.version ?? 0) + 1;
    const packet = await writeFeedback(s, page, set, this.sets.root, version, this.fusion, t);
    this.line(packet);
    // more may have come while the pictures were drawn; then another version follows
    const now = s.state.pages.find((p) => p.id === pageId);
    const more = !!now && feedbackKey(s, now) !== packet.key;
    s.record({ v: 1, type: "review", pageId, saved: { version, t }, pending: more });
    this.log(`feedback ${packet.id} v${version}: ${packet.withdrawn ? "withdrawn" : (packet.verdict ?? "words only")}, ${packet.marks.length} marks, ${packet.words.length} lines`);
  }

  /** One line for whoever follows the stream. Short enough to go out in one write. */
  private line(p: FeedbackPacket): void {
    const { words: _words, marks, key: _key, ...rest } = p;
    this.tell({ ...rest, marks: marks.length, packet: join(p.dir, "packet.json") });
  }

  tell(event: Record<string, unknown>): void {
    appendFileSync(this.streamPath, JSON.stringify(event) + "\n");
  }

  /** Write what is waiting now (the server stops). */
  async flush(): Promise<void> {
    const due: Promise<void>[] = [];
    for (const [at, w] of this.pages) {
      if (!w.timer) continue;
      clearTimeout(w.timer);
      delete w.timer;
      const [sid, pageId] = at.split("|") as [string, string];
      const s = this.store.get(sid);
      if (s) due.push(this.write(s, pageId));
    }
    await Promise.all([...due, ...this.writing.values()]);
    this.closed = true;
  }
}
