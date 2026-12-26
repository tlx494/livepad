// WebSocket hub: /ws?token=..., hello joins a session, ops go to the
// session, broadcasts fan out to every client of that session, binary
// frames are mic audio.
//
// Session events the hub emits for other modules (protocol v1.1; listen with
// session.on(...), no compile coupling):
//   "client.join" (role: "phone" | "web")                      after a hello joined this session
//   "presence"    (clientId: string, role: string, active: boolean)  on a `presence` message;
//                 nothing else happens on the server (not logged, not relayed)
//
// Round 3 (S): `hooks` tell the local API (net/live-feed.ts, net/live-ink.ts) about client messages,
// joins and leaves; `applyAs` handles a message from the local API's ops route exactly as from a
// joined `web` socket client with that id; `roleCounts` gives the joined clients by role.
//
// Round 2 (P): `session.import` is a hello into a session the client made before it was paired: the hub
// creates it (or finds it by id), adds what it has not seen, then joins the client exactly like a hello.
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import {
  STROKE_PROGRESS_MAX_RATE,
  trimRounds,
  type ClientMessage,
  type Role,
  type ServerMessage,
  type ServerSettings,
} from "../../../shared/src/protocol.js";
import { parseClientMessage } from "../../../shared/src/validate.js";
import type { LiveEngine } from "../live/engine.js";
import type { Session } from "../session/session.js";
import { importedPage, type SessionStore } from "../session/store.js";
import { strings } from "../strings.js";
import { pageHasContent, pageLayers } from "../../../shared/src/layers.js";
import { ensureComputer, type Computer } from "./computer.js";
import { requestUrl } from "./http.js";
import type { PairKey } from "./pairing.js";
import { localKeyAccess } from "./routes-keys.js";

interface Client {
  ws: WebSocket;
  /** a page open on this computer itself */
  own?: boolean;
  clientId?: string;
  role?: string;
  session?: Session;
  unsub?: () => void;
  alive: boolean;
  /** send times of recent stroke.progress messages (rate limit) */
  progress: number[];
}

/** Round 3 (S): what the local API listens to. */
export interface HubHooks {
  /** a joined client (or the local API as one) sent a message; stroke.progress only when it passed the rate limit */
  message?(s: Session, clientId: string, msg: ClientMessage): void;
  /** a client joined or left the session */
  clients?(s: Session): void;
}

/** Sliding one-second window: true if another message may pass now. */
export function allowRate(times: number[], now: number, perSecond: number): boolean {
  while (times.length && now - times[0]! >= 1000) times.shift();
  if (times.length >= perSecond) return false;
  times.push(now);
  return true;
}

/** When something was last done in a design; one with nothing in it never leads. */
function worked(s: Session, at = s.updatedAt): number {
  return s.state.pages.some((p) => pageHasContent(s.state, p.id)) ? at : 0;
}

/** Round 5: how long a client whose session was deleted has to say hello to another one. */
export const CLOSED_GRACE_MS = 3000;

export class Hub {
  /** Round 7: a line is being drawn on this page right now. */
  drawing?: (s: Session, pageId: string) => void;
  private wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
  private clients = new Set<Client>();
  private heartbeat: ReturnType<typeof setInterval>;
  /** Round 2 (P): false on a computer without speech-to-text; `state` then carries speechAvailable: false. */
  speechAvailable: () => boolean = () => true;
  /** Round 5: false while this server has no image generator set up; `state` then carries picturesAvailable: false. */
  picturesAvailable: () => boolean = () => true;
  /** Round 8: whether a Claude Code session is connected; always in `state`. */
  agentConnected: () => boolean = () => false;
  /** Round 8: the pictures come from a GPU that warms up (SessionState.ownGpu). */
  ownGpu: () => boolean = () => false;
  /** Round 5: who this computer is (made once, kept in the data folder). */
  readonly computer: Computer;
  /** Round 3 (S): set by app.ts for the local API. */
  hooks: HubHooks = {};
  /** Round 7: a phone joined; `send` reaches that phone only. */
  phoneJoined?: (send: (msg: ServerMessage) => void) => void;
  /** Round 3 (S): local API senders, by session and clientId (their own undo stacks and rate limit). */
  private locals = new Map<string, Client>();

  constructor(
    private key: PairKey,
    private store: SessionStore,
    private engine: LiveEngine,
    private log: (msg: string) => void = () => {},
    private onCount: (n: number) => void = () => {},
    private settings: () => ServerSettings | undefined = () => undefined,
    private now: () => number = Date.now,
  ) {
    this.computer = ensureComputer(store.dataDir);
    this.heartbeat = setInterval(() => {
      for (const c of this.clients) {
        if (!c.alive) {
          c.ws.terminate();
          continue;
        }
        c.alive = false;
        c.ws.ping();
      }
    }, 30000);
  }

  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = requestUrl(req);
    if (url?.pathname !== "/ws" || !this.key.matches(url.searchParams.get("token"))) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.connect(ws, localKeyAccess(req)));
  }

  private send(c: Client, msg: ServerMessage): void {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(msg));
  }

  private connect(ws: WebSocket, own: boolean): void {
    const c: Client = { ws, own, alive: true, progress: [] };
    this.clients.add(c);
    this.onCount(this.clients.size);
    ws.on("pong", () => (c.alive = true));
    // a broken frame or a message over maxPayload: ws closes the socket itself, and an error nobody hears ends the server
    ws.on("error", (e) => this.log(`socket error: ${e.message}`));
    ws.on("message", (data, isBinary) => {
      try {
        if (isBinary) {
          if (c.session && c.clientId) {
            const buf = Buffer.isBuffer(data) ? data : Buffer.concat(data as Buffer[]);
            if (!this.engine.micFrame(c.session, c.clientId, new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), c.role)) {
              this.log("bad audio frame");
            }
          }
          return;
        }
        let json: unknown;
        try {
          json = JSON.parse(String(data));
        } catch {
          this.log("bad json");
          return;
        }
        const r = parseClientMessage(json);
        if (!r.ok) {
          this.log(`ignored message: ${r.error}`);
          return;
        }
        this.onMessage(c, r.value);
      } catch (e) {
        this.log(`message error: ${(e as Error).stack ?? e}`);
      }
    });
    ws.on("close", () => {
      this.leave(c);
      this.clients.delete(c);
      this.onCount(this.clients.size);
    });
  }

  private leave(c: Client): void {
    c.unsub?.();
    const was = c.session;
    if (c.session && c.clientId) void this.engine.micEnd(c.session, c.clientId);
    delete c.unsub;
    delete c.session;
    if (was) this.hooks.clients?.(was);
  }

  private onMessage(c: Client, msg: ClientMessage): void {
    if (msg.type === "hello") {
      const known = msg.sessionId ? this.store.get(msg.sessionId) : undefined;
      // v1.1: an unknown id joins the latest session (it used to create one) and says so
      const s = known ?? this.store.latestOrNew();
      this.join(c, s, msg.role, msg.clientId, !!msg.sessionId && !known);
      return;
    }
    if (msg.type === "session.import") {
      let s: Session;
      try {
        s = this.store.importTarget(msg.session);
      } catch (e) {
        this.log(`import refused: ${(e as Error).message}`);
        return;
      }
      this.engine.attach(s);
      const n = s.importContent(msg.session.pages.map(importedPage), msg.session.strokes, msg.session.currentPageId, msg.clientId, msg.session.segments);
      this.log(`${msg.role} ${msg.clientId} imported ${s.id}: ${n} ops (${msg.session.pages.length} pages, ${msg.session.strokes.length} strokes, ${msg.session.segments?.length ?? 0} lines)`);
      this.join(c, s, msg.role, msg.clientId, false);
      return;
    }
    this.onJoinedMessage(c, msg);
  }

  /** Join the client to a session: state (with settings and speech), clock, and an optional notice. */
  private join(c: Client, s: Session, role: Role, clientId: string, unknownId: boolean): void {
    const moved = !!c.session && c.session !== s;
    const before = s.updatedAt;
    this.leave(c);
    // the same phone on a new socket: the old one is dead and only not noticed yet. Its mic run ends now, so the
    // line it was in is finished before the phone's next words arrive (round 4 U). Not for browsers: a
    // duplicated tab has the same client id.
    if (role === "phone") {
      for (const o of [...this.clients]) {
        if (o === c || o.clientId !== clientId || o.role !== role) continue;
        this.leave(o);
        o.ws.terminate();
      }
    }
    c.clientId = clientId;
    c.role = role;
    this.engine.attach(s);
    c.session = s;
    const fwd = (m: ServerMessage) => this.send(c, m);
    const direct = (id: string, m: ServerMessage) => id === c.clientId && this.send(c, m);
    s.on("broadcast", fwd);
    s.on("direct", direct);
    c.unsub = () => {
      s.off("broadcast", fwd);
      s.off("direct", direct);
    };
    this.sendState(c, s);
    this.send(c, { v: 1, type: "clock", serverT: Date.now() });
    if (unknownId) this.send(c, { v: 1, type: "notice", level: "info", text: strings.sessionNotFound });
    this.log(`${role} ${clientId} joined ${s.id}`);
    s.emit("client.join", role);
    this.hooks.clients?.(s);
    this.follow(c, s, moved, before);
    if (role === "phone") this.phoneJoined?.((m) => this.send(c, m));
  }

  /**
   * Round 6: the phone and the computer show the same design. Opening another one on either takes the rest
   * along. One that comes in joins the rest, unless it brings the design that was worked on last.
   */
  private follow(c: Client, s: Session, moved: boolean, before: number): void {
    const screen = (o: Client) => o.role === "phone" || o.role === "web";
    if (!screen(c)) return;
    const others = [...this.clients].filter((o) => o !== c && o.session && o.session !== s && screen(o));
    if (!others.length) return;
    const there = others.map((o) => o.session!).sort((a, b) => worked(b) - worked(a))[0]!;
    if (moved || worked(s, before) > worked(there)) for (const o of others) this.send(o, { v: 1, type: "session.follow", sessionId: s.id });
    else this.send(c, { v: 1, type: "session.follow", sessionId: there.id });
  }

  private sendState(c: Client, s: Session): void {
    const state = { ...s.state, rounds: trimRounds(s.state), layers: s.state.pages.flatMap((p) => pageLayers(s.state, p.id)) };
    const settings = this.settings();
    if (settings) state.settings = settings;
    if (!this.speechAvailable()) state.speechAvailable = false;
    if (!this.picturesAvailable()) state.picturesAvailable = false;
    state.agentConnected = this.agentConnected();
    state.ownGpu = this.ownGpu();
    this.send(c, { v: 1, type: "state", state, computerId: this.computer.id, computerName: this.computer.name });
  }

  /** Round 5 (G): something in `state` that no op carries changed (speech came or went): everyone gets a fresh one. */
  refreshState(): void {
    for (const c of this.clients) if (c.session) this.sendState(c, c.session);
  }

  private onJoinedMessage(c: Client, msg: ClientMessage): void {
    if (msg.type === "ping") {
      this.send(c, { v: 1, type: "pong", clientMono: msg.clientMono, serverT: Date.now() });
      return;
    }
    if (!c.session || !c.clientId) return; // must hello first
    if (msg.type === "presence") {
      c.session.emit("presence", c.clientId, c.role ?? "", msg.active);
      return;
    }
    if (msg.type !== "mic.state") this.engine.touched(c.session);
    if (msg.type === "stroke.progress") {
      // relayed to the session's other clients, never logged, at most 20 a second per client
      if (!allowRate(c.progress, this.now(), STROKE_PROGRESS_MAX_RATE)) return;
      this.hooks.message?.(c.session, c.clientId, msg);
      this.drawing?.(c.session, msg.pageId);
      const out: ServerMessage = { ...msg, by: c.clientId };
      for (const o of this.clients) if (o !== c && o.session === c.session) this.send(o, out);
      return;
    }
    this.hooks.message?.(c.session, c.clientId, msg);
    c.session.handle(msg, c.clientId);
  }

  /**
   * Round 3 (S): a message from the local API, handled exactly as if a joined `web` socket client with
   * this clientId had sent it (undo stack, relaying, the live loop). Socket-only messages are ignored.
   */
  applyAs(s: Session, clientId: string, msg: ClientMessage): void {
    if (msg.type === "hello" || msg.type === "session.import" || msg.type === "ping") return;
    const key = `${s.id}|${clientId}`;
    let c = this.locals.get(key);
    if (!c) {
      // a sender with no socket: send() to it is a no-op (never OPEN)
      c = { ws: { readyState: 3, OPEN: 1 } as unknown as WebSocket, clientId, role: "web", session: s, alive: true, progress: [] };
      this.locals.set(key, c);
      if (this.locals.size > 200) this.locals.delete(this.locals.keys().next().value!);
    }
    this.engine.attach(s);
    this.onJoinedMessage(c, msg);
  }

  /** Round 3 (S): joined socket clients of a session by role. */
  roleCounts(sessionId: string): { phone: number; web: number } {
    const n = { phone: 0, web: 0 };
    for (const c of this.clients) if (c.session?.id === sessionId && (c.role === "phone" || c.role === "web")) n[c.role]++;
    return n;
  }

  /** Round 8: all devices were unpaired. Their sockets end now; the computer's own pages go on with the new key. */
  unpaired(): void {
    for (const c of [...this.clients]) {
      if (c.own && c.role !== "phone") this.send(c, { v: 1, type: "token", token: this.key.value });
      else c.ws.terminate();
    }
  }

  /** Round 7: phones with an open socket, whatever design they are in. */
  phones(): number {
    return [...this.clients].filter((c) => c.session && c.role === "phone").length;
  }

  /** Round 7: to every phone. */
  toPhones(msg: ServerMessage): void {
    for (const c of this.clients) if (c.session && c.role === "phone") this.send(c, msg);
  }

  count(): number {
    return this.clients.size;
  }

  /** True while at least one client is joined to the session. */
  joined(sessionId: string): boolean {
    for (const c of this.clients) if (c.session?.id === sessionId) return true;
    return false;
  }

  /**
   * Round 5: the session is about to be deleted. Its clients are told where to go and leave it. One that says
   * nothing within 3 s does not know the message: its socket ends, and it comes back to the latest session.
   */
  closeSession(sessionId: string, nextId: string): void {
    for (const c of [...this.clients]) {
      if (c.session?.id !== sessionId) continue;
      this.leave(c);
      this.send(c, { v: 1, type: "session.closed", sessionId, nextId });
      const t = setTimeout(() => {
        if (!c.session) c.ws.close();
      }, CLOSED_GRACE_MS);
      t.unref();
    }
    for (const key of [...this.locals.keys()]) if (key.startsWith(`${sessionId}|`)) this.locals.delete(key);
  }

  /** Sessions that have at least one client joined. */
  joinedSessions(): Session[] {
    const out = new Set<Session>();
    for (const c of this.clients) if (c.session) out.add(c.session);
    return [...out];
  }

  /** Send to every connected client that has joined a session (e.g. `settings`). */
  broadcastAll(msg: ServerMessage): void {
    for (const c of this.clients) if (c.session) this.send(c, msg);
  }

  close(): void {
    clearInterval(this.heartbeat);
    for (const c of this.clients) c.ws.terminate();
    this.wss.close();
  }
}
