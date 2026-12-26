// WebSocket connection to the LivePad server, shared by the canvas and the
// panels: hello on every (re)connect, ops queued while offline and resent
// (ids make them idempotent), state kept with the shared reducer, clock
// offset from ping round trips.
import type { ClientMessage, OpMessage, Segment, ServerMessage, SessionState } from "../../../shared/src/protocol.js";
import { applyServerMessage } from "../../../shared/src/reduce.js";
import { isOpType, parseServerMessage } from "../../../shared/src/validate.js";
import { ClockSync } from "../logic/clock.js";
import { renewToken, tokenNow } from "../logic/token.js";
import { opsFor, UndoStack } from "../logic/undo.js";

export interface SocketLike {
  readyState: number;
  binaryType: string;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  send(d: string | ArrayBufferLike | Uint8Array): void;
  close(): void;
}

export interface ConnectionOptions {
  url: string;
  token: string;
  clientId: string;
  role: "web" | "phone";
  sessionId?: string;
  makeSocket?: (url: string) => SocketLike;
  /** sent instead of hello when it returns a message: `session.import` of a local session (round 3 F) */
  first?: () => ClientMessage | null;
  /** where changes waiting for the computer are kept, so a reload does not lose them (sessionStorage) */
  keep?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
}

const OUTBOX_KEY = "livepad.outbox";

const QUEUED: ReadonlySet<string> = new Set(["stroke.add", "stroke.erase", "page.add", "page.select", "selection.add", "transcript.edit", "note.add", "option.pick", "live.set", "page.rename", "page.delete", "session.update", "selection.remove", "undo", "redo",
  "steer.set", "steer.lock", "steer.reset", "steer.use", "steer.remove", "steer.custom", "image.add", "image.update", "image.remove",
  "layer.show", "layer.merge", "layer.delete", "page.restore", "page.move", "page.duplicate"]);

/** messages that start a new undo step, here and on the server */
const UNDO_STEPS: ReadonlySet<string> = new Set(["stroke.add", "stroke.erase", "image.add", "image.update", "image.remove", "layer.show", "layer.merge", "layer.delete"]);

export class Connection {
  state: SessionState | null = null;
  partial: Segment | null = null;
  connected = false;
  clock = new ClockSync();
  onState: (s: SessionState, msg: ServerMessage) => void = () => {};
  onConnection: (up: boolean) => void = () => {};
  private ws: SocketLike | null = null;
  private outbox: ClientMessage[] = [];
  private backoff = 500;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private sessionId: string | undefined;
  private stopped = false;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  protected listeners: ((up: boolean) => void)[] = [];
  /** performance.now() of the next reconnect attempt while offline */
  nextRetryAt = 0;
  private undo = new UndoStack();
  /** the session had ink when it was joined, which the server may still be able to take back */
  private inkBefore = false;
  private joined = "";
  /** undos of ink from before this page was loaded: only the server knows what they took back */
  private blind = 0;

  constructor(private opts: ConnectionOptions) {
    this.sessionId = opts.sessionId;
    try {
      const kept = JSON.parse(opts.keep?.getItem(OUTBOX_KEY) ?? "null") as { sessionId: string; items: ClientMessage[] } | null;
      if (kept && Array.isArray(kept.items) && kept.items.length) {
        this.outbox = kept.items;
        this.sessionId = kept.sessionId; // they belong to the session they were drawn in
      }
    } catch {
      /* nothing kept, or storage off */
    }
  }

  /** Whether the undo and redo buttons have anything to do. */
  get canUndo(): { undo: boolean; redo: boolean } {
    return { undo: this.undo.canUndo || this.inkBefore, redo: this.undo.canRedo || this.blind > 0 };
  }

  private keepOutbox(): void {
    try {
      if (this.outbox.length && this.sessionId) this.opts.keep?.setItem(OUTBOX_KEY, JSON.stringify({ sessionId: this.sessionId, items: this.outbox }));
      else this.opts.keep?.removeItem(OUTBOX_KEY);
    } catch {
      /* storage full or off: they still wait in memory */
    }
  }

  start(): void {
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.pingTimer);
    this.ws?.close();
  }

  /** Extra connection listeners (the shell owns onConnection). */
  addConnectionListener(fn: (up: boolean) => void): void {
    this.listeners.push(fn);
  }

  /** Changes waiting to be sent. */
  get pending(): number {
    return this.outbox.length;
  }

  /** Reconnect at once (a tab that wakes up should not wait out its backoff). */
  reconnectNow(): void {
    if (this.stopped || this.connected) return;
    if (this.ws && this.ws.readyState === 0) return; // already connecting
    clearTimeout(this.retryTimer);
    this.backoff = 500;
    this.open();
  }

  private open(): void {
    clearTimeout(this.retryTimer);
    const url = `${this.opts.url}?token=${encodeURIComponent(tokenNow(this.opts.token))}`;
    const ws = this.opts.makeSocket ? this.opts.makeSocket(url) : (new WebSocket(url) as unknown as SocketLike);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this.backoff = 500;
      const first = this.opts.first?.();
      if (first) this.raw(first);
      else this.raw({ v: 1, type: "hello", role: this.opts.role, clientId: this.opts.clientId, clientMono: performance.now(), ...(this.sessionId ? { sessionId: this.sessionId } : {}) });
      const queued = this.outbox;
      this.outbox = [];
      for (const m of queued) this.raw(m);
      this.keepOutbox();
      this.ping();
      clearInterval(this.pingTimer);
      let n = 0;
      // a burst of pings first so the lowest-RTT sample comes early, then every 20 s
      this.pingTimer = setInterval(() => {
        if (++n < 5 || n % 10 === 0) this.ping();
      }, 2000);
      this.onConnection(true);
      for (const f of this.listeners) f(true);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return; // a socket replaced by reconnectNow
      this.connected = false;
      clearInterval(this.pingTimer);
      if (!this.stopped) {
        this.nextRetryAt = performance.now() + this.backoff;
        this.retryTimer = setTimeout(() => this.open(), this.backoff);
        this.backoff = Math.min(this.backoff * 2, 5000);
      }
      this.onConnection(false);
      for (const f of this.listeners) f(false);
    };
    ws.onerror = () => {};
    ws.onmessage = (e) => {
      if (typeof e.data !== "string") return;
      let json: unknown;
      try {
        json = JSON.parse(e.data);
      } catch {
        return;
      }
      const r = parseServerMessage(json);
      if (!r.ok) {
        console.warn("livepad: ignored", r.error);
        return;
      }
      this.receive(r.value);
    };
  }

  private receive(msg: ServerMessage): void {
    if (msg.type === "pong") {
      this.clock.sample(msg.clientMono, performance.now(), msg.serverT);
      return;
    }
    if (msg.type === "clock") {
      this.clock.rough(performance.now(), msg.serverT);
      return;
    }
    // all devices were unpaired; this page is on the computer itself and goes on
    if (msg.type === "token") return renewToken(msg.token);
    if (msg.type === "session.closed") {
      // round 5: the open design was deleted; a client that says nothing for 3 s is sent away
      this.join(msg.nextId);
      return;
    }
    if (msg.type === "session.follow") {
      // round 6: he opened another design on his other screen
      if (msg.sessionId !== this.sessionId) this.join(msg.sessionId);
      return;
    }
    if (msg.type === "transcript.partial") this.partial = msg.segment;
    if (msg.type === "transcript.final" && this.partial?.id === msg.segment.id) this.partial = null;
    if (msg.type === "state") {
      if (msg.state.id !== this.joined) {
        this.joined = msg.state.id;
        this.undo.clear();
        this.blind = 0;
        this.inkBefore = msg.state.strokes.length > 0;
      }
      this.sessionId = msg.state.id;
      this.partial = null;
      this.state = applyServerMessage(this.state ?? msg.state, msg);
    } else if (this.state) {
      this.state = applyServerMessage(this.state, msg);
    }
    if (this.state) this.onState(this.state, msg);
  }

  private ping(): void {
    this.raw({ v: 1, type: "ping", clientMono: performance.now() });
  }

  private raw(m: ClientMessage): void {
    this.ws?.send(JSON.stringify(m));
  }

  /**
   * Send a message. A change to the page shows here at once (the server's broadcast is idempotent by id) and
   * waits its turn while the computer is away. False when the message went nowhere (Send while offline).
   */
  send(m: ClientMessage): boolean {
    this.echo(m);
    if (this.connected && this.ws?.readyState === 1) {
      this.raw(m);
      return true;
    }
    if (!QUEUED.has(m.type)) return false;
    this.outbox.push(m);
    this.keepOutbox();
    return true;
  }

  private echo(m: ClientMessage): void {
    if (!this.state || m.type === "mic.state" || !(isOpType(m.type) || m.type === "undo" || m.type === "redo")) return;
    if (m.type === "undo" && !this.undo.canUndo) return void (this.blind += this.inkBefore ? 1 : 0);
    if (m.type === "redo" && this.blind > 0) return void this.blind--;
    if (UNDO_STEPS.has(m.type)) this.blind = 0;
    for (const op of opsFor(m as OpMessage, this.state, this.undo)) this.local({ v: 1, type: "op", op, rev: 0, by: "local" });
  }

  sendBinary(b: Uint8Array): void {
    if (this.connected && this.ws?.readyState === 1) this.ws.send(b);
  }

  /** Switch to another session (new hello). */
  join(sessionId: string): void {
    this.sessionId = sessionId;
    this.state = null;
    if (this.connected) this.raw({ v: 1, type: "hello", role: this.opts.role, clientId: this.opts.clientId, clientMono: performance.now(), sessionId });
  }

  private local(m: ServerMessage): void {
    if (this.state) {
      this.state = applyServerMessage(this.state, m);
      this.onState(this.state, m);
    }
  }
}
