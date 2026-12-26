// MCP for Claude Code: tools over streamable HTTP at /mcp (loopback only).
// On Send the server writes a packet and emits notifications/claude/channel
// to the MCP sessions whose project matches the session's (all when none
// match). Claude Code registers channels only on stdio servers it spawned,
// so those sessions are normally the stdio bridge (./stdio.ts), which passes
// the event on. GET /api/claude/events carries the same events as SSE.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { namesFor } from "../names/store.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { Config } from "../config.js";
import { pushOption, pushReference } from "../live/actions.js";
import type { RoundRunner } from "../live/rounds.js";
import type { Session } from "../session/session.js";
import type { SessionStore } from "../session/store.js";
import { AGENT_GRACE_MS, AgentPresence } from "./presence.js";
import { lastPacket, nextPacketNumber, packetContent, writePacket, type Content, type PacketInfo } from "./packet.js";

export const MCP_INSTRUCTIONS = [
  "LivePad is a pen + voice sketch pad (phone or tablet, live on this computer).",
  'When the user taps "Send to Claude" a <channel source="livepad"> event arrives naming the session and the packet folder.',
  "On each event: first call livepad_say with a one-line receipt (what you understood, e.g. \"Got it: longer arm, toothy grin\"); that is the only way the user knows you heard them.",
  "Then call livepad_get for that session: packet.md (note, what was said with times, fused pen+speech intents; strokes give geometry, words give content) and the images markup.png (new strokes with numbered group boxes, cropped to the marks), clean.png (same region without strokes) and target.png (the picked option, if any).",
  "Do the work, then show the result: livepad_push_reference with an image file path and a title (a new page to draw over) or livepad_push_option. Finish with livepad_say done=true and one line on what changed.",
  "Without channel events (Codex, headless), call livepad_wait to block until the user taps Send.",
].join(" ");

/** One Send, as delivered on /api/claude/events. */
export interface SendEvent {
  sessionId: string;
  title: string;
  project?: string;
  note?: string;
  /** absolute path of data/<id>/packets/<n>/ (clean.png, markup.png, packet.md) */
  packetPath: string;
  t: number;
}

export class LivepadMcp {
  /** live MCP sessions and the project each was opened for (/mcp?project=...) */
  private servers = new Map<McpServer, string | undefined>();
  private transports = new Map<string, StreamableHTTPServerTransport>();
  /** round 8: which sessions are alive; the two maps above keep a killed one */
  readonly presence: AgentPresence;
  /** sends nobody has picked up with livepad_wait yet: sessionId -> note */
  private pending = new Map<string, string | undefined>();
  /** packets being written for a Send, by session id */
  private building = new Map<string, Promise<PacketInfo>>();

  constructor(
    private cfg: Config,
    private store: SessionStore,
    private runner: RoundRunner,
    graceMs = AGENT_GRACE_MS,
  ) {
    this.presence = new AgentPresence(graceMs);
    store.on("send", (s: Session, note?: string) => {
      this.onSend(s, note).catch((e) => console.error("send packet failed", e));
    });
  }

  private subscribers = new Set<{ project?: string; send: (e: SendEvent) => void }>();

  /** Subscribe to Send events. Routing: subscribers of the session's project, else all. */
  subscribe(project: string | undefined, send: (e: SendEvent) => void): () => void {
    const sub = project ? { project, send } : { send };
    this.subscribers.add(sub);
    return () => this.subscribers.delete(sub);
  }

  private async onSend(s: Session, note?: string): Promise<void> {
    this.pending.set(s.id, note);
    const prev = lastPacket(s)?.meta.t;
    const n = nextPacketNumber(s);
    const dir = join(s.dir, "packets", String(n));
    const building = writePacket(s, this.runner, {
      longSide: this.cfg.snapshotLongSide,
      n,
      dir,
      ...(note ? { note } : {}),
      ...(prev ? { since: prev } : {}),
    });
    this.building.set(s.id, building);
    let p: PacketInfo;
    try {
      p = await building;
    } finally {
      if (this.building.get(s.id) === building) this.building.delete(s.id);
    }
    const ev: SendEvent = { sessionId: s.id, title: s.state.title, packetPath: p.dir, t: p.meta.t };
    if (s.state.project) ev.project = s.state.project;
    if (note) ev.note = note;
    const matching = [...this.subscribers].filter((x) => x.project && x.project === s.state.project);
    for (const sub of matching.length ? matching : [...this.subscribers]) sub.send(ev);

    const content =
      `Send tapped in LivePad: session ${s.id} "${s.state.title}"` +
      (s.state.project ? `, project ${s.state.project}` : "") +
      `. ${note ? `Note: ${note}. ` : ""}Packet ${n}: ${join(p.dir, "packet.md")}. ` +
      `First call livepad_say with a one-line receipt, then livepad_get with sessionId ${s.id} for the packet and images.`;
    const meta: Record<string, string> = { session_id: s.id, packet: p.dir };
    if (s.state.project) meta.project = s.state.project;
    const servers = [...this.servers];
    const hits = servers.filter(([, proj]) => proj && proj === s.state.project);
    for (const [srv] of hits.length ? hits : servers) {
      srv.server.notification({ method: "notifications/claude/channel", params: { content, meta } }).catch(() => {});
    }
    this.lastEvents.push(ev);
    if (this.lastEvents.length > 20) this.lastEvents.shift();
  }

  /** Recent sends (for tests and debugging). */
  lastEvents: SendEvent[] = [];

  /** Claude picked up a Send: flip the clients' status to "received". */
  private received(s: Session): void {
    if (s.state.claude?.state === "sent") s.record({ v: 1, type: "claude", state: "received", t: Date.now() });
  }

  /** A pushed page or option answers the open Send. */
  private answered(s: Session): void {
    const c = s.state.claude;
    if (c && (c.state === "sent" || c.state === "received")) {
      s.record({ v: 1, type: "claude", state: "done", t: Date.now(), ...(c.text !== undefined ? { text: c.text } : {}) });
    }
  }

  /** livepad_say: Claude's line on the phone and the computer; also the receipt. */
  private say(s: Session, text: string, done?: boolean): void {
    const c = s.state.claude;
    const state = done ? "done" : c?.state === "done" ? "done" : "received";
    s.record({ v: 1, type: "claude", state, text, t: Date.now() });
  }

  /** Session with an open Send (sent/received), this project's first, newest first. */
  private openSend(project?: string): Session | undefined {
    const open = this.store
      .list()
      .map((x) => this.store.get(x.id))
      .filter((x): x is Session => !!x && (x.state.claude?.state === "sent" || x.state.claude?.state === "received"));
    return open.find((x) => project && x.state.project === project) ?? open[0];
  }

  /** By id; else the newest session of the project; else the newest session. */
  private session(id?: string, project?: string): Session {
    const list = this.store.list();
    const pick = id ?? (project ? list.find((x) => x.project === project)?.id : undefined) ?? list[0]?.id ?? "";
    const s = this.store.get(pick);
    if (!s) throw new Error(id ? `No session ${id}` : "No sessions yet");
    return s;
  }

  /** The packet of the session's open Send, or (fresh, or no open Send) a new look written to current/. */
  private async packet(s: Session, fresh = false): Promise<{ content: Content[] }> {
    const open = s.state.claude?.state === "sent" || s.state.claude?.state === "received";
    let p = !fresh && open ? ((await this.building.get(s.id)?.catch(() => undefined)) ?? lastPacket(s)) : undefined;
    if (!p) {
      const prev = lastPacket(s)?.meta.t;
      p = await writePacket(s, this.runner, { longSide: this.cfg.snapshotLongSide, n: null, dir: join(s.dir, "current"), ...(prev ? { since: prev } : {}) });
    }
    return { content: packetContent(p, this.cfg.mcp.maxImages) };
  }

  /** The packet a Send produced (waits for it to be written). */
  private async sentPacket(s: Session): Promise<{ content: Content[] }> {
    const p = (await this.building.get(s.id)?.catch(() => undefined)) ?? lastPacket(s);
    return p ? { content: packetContent(p, this.cfg.mcp.maxImages) } : this.packet(s, true);
  }

  /** Images come in by absolute file path only, never as base64 (that would cost Claude context tokens). */
  private readImage(path: string): Buffer {
    if (!isAbsolute(path)) throw new Error("path must be absolute");
    if (!existsSync(path)) throw new Error(`No file at ${path}`);
    return readFileSync(path);
  }

  /** A fresh McpServer with every LivePad tool; one per MCP connection. */
  build(project?: string): McpServer {
    const srv = new McpServer(
      { name: "livepad", version: "0.1.0" },
      { capabilities: { experimental: { "claude/channel": {} } }, instructions: MCP_INSTRUCTIONS },
    );
    const sid = { sessionId: z.string().optional().describe("LivePad session id; default: the most recently changed session") };
    const target = {
      ...sid,
      project: z.string().optional().describe("use the newest session of this project when sessionId is not given"),
    };

    srv.registerTool(
      "livepad_sessions",
      { description: "List LivePad sessions (id, title, project, last change), newest first.", inputSchema: {} },
      async () => ({
        content: [
          {
            type: "text",
            text: JSON.stringify(
              this.store.list().map((x) => ({ ...x, updatedAt: new Date(x.updatedAt).toISOString() })),
              null,
              2,
            ),
          },
        ],
      }),
    );

    srv.registerTool(
      "livepad_get",
      {
        description:
          "Get the markup packet of the last Send: packet.md (note, what was said with times, fused pen+speech intents, file paths) plus markup.png (new strokes, numbered boxes, cropped to the marks), clean.png and target.png (picked option). With fresh=true, or when no Send is open, renders the page as it is now.",
        inputSchema: {
          ...sid,
          fresh: z.boolean().optional().describe("render the page as it is now instead of returning the last Send's packet"),
        },
      },
      async ({ sessionId, fresh }) => {
        const s = sessionId ? this.session(sessionId) : (this.openSend(project) ?? this.session(undefined, project));
        this.received(s);
        return this.packet(s, fresh ?? false);
      },
    );

    srv.registerTool(
      "livepad_wait",
      {
        description:
          'Block until the user taps "Send to Claude" (or, with until=change, until the session changes); returns the markup packet. Sends progress every 30 s; capped at 20 minutes.',
        inputSchema: {
          ...sid,
          until: z.enum(["send", "change"]).optional().describe("default send"),
          timeoutS: z.number().int().positive().optional().describe("default 600, max 1200"),
        },
      },
      async ({ sessionId, until, timeoutS }, extra) => {
        const timeout = Math.min((timeoutS ?? this.cfg.mcp.waitDefaultMs / 1000) * 1000, this.cfg.mcp.waitCapMs);
        const want = until ?? "send";
        const pendingFor = (id: string) => this.pending.has(id);
        if (want === "send") {
          const ready = sessionId ? (pendingFor(sessionId) ? sessionId : undefined) : [...this.pending.keys()][0];
          if (ready) {
            this.pending.delete(ready);
            const s = this.session(ready);
            this.received(s);
            return this.sentPacket(s);
          }
        }
        const target = sessionId ? this.session(sessionId) : undefined;
        const started = Date.now();
        const token = extra._meta?.progressToken;
        const result = await new Promise<{ s: Session; note?: string } | null>((resolve) => {
          const cleanups: (() => void)[] = [];
          const done = (v: { s: Session; note?: string } | null) => {
            cleanups.forEach((f) => f());
            resolve(v);
          };
          if (want === "send") {
            const onSend = (s: Session, note?: string) => {
              if (target && s.id !== target.id) return;
              this.pending.delete(s.id);
              done(note === undefined ? { s } : { s, note });
            };
            this.store.on("send", onSend);
            cleanups.push(() => this.store.off("send", onSend));
          } else {
            const s = target ?? this.session();
            const rev = s.state.rev;
            const onChange = () => {
              if (s.state.rev !== rev) done({ s });
            };
            s.on("broadcast", onChange);
            cleanups.push(() => s.off("broadcast", onChange));
          }
          const t = setTimeout(() => done(null), timeout);
          cleanups.push(() => clearTimeout(t));
          if (token !== undefined) {
            const iv = setInterval(() => {
              const secs = Math.round((Date.now() - started) / 1000);
              extra
                .sendNotification({
                  method: "notifications/progress",
                  params: { progressToken: token, progress: secs, total: timeout / 1000, message: `waiting for Send (${secs}s)` },
                })
                .catch(() => {});
            }, this.cfg.mcp.waitProgressMs);
            cleanups.push(() => clearInterval(iv));
          }
          const onAbort = () => done(null);
          extra.signal.addEventListener("abort", onAbort);
          cleanups.push(() => extra.signal.removeEventListener("abort", onAbort));
        });
        if (!result) return { content: [{ type: "text", text: `No ${want} within ${Math.round(timeout / 1000)} s.` }] };
        if (want === "send") {
          this.received(result.s);
          return this.sentPacket(result.s);
        }
        return this.packet(result.s, true);
      },
    );

    srv.registerTool(
      "livepad_push_reference",
      {
        description:
          "Put an image file (a model render, a page screenshot) on a new page as the background to draw over. The phone and web view move to it once the pen is idle.",
        inputSchema: {
          path: z.string().describe("absolute path of a PNG/JPEG/WebP on this computer"),
          title: z.string().optional().describe("page title, e.g. 'Paper Queen, front, v2'"),
          ...target,
        },
      },
      async ({ path, title, sessionId, project }) => {
        const s =
          !sessionId && project && !this.store.list().some((x) => x.project === project)
            ? this.store.create({ title: title ?? project, project })
            : this.session(sessionId, project);
        const page = await pushReference(s, this.readImage(path), title);
        this.answered(s);
        return {
          content: [{ type: "text", text: `Pushed as page ${s.state.pages.length} (${page.id}) in session ${s.id}: ${join(s.dir, page.refImage!)}` }],
        };
      },
    );

    srv.registerTool(
      "livepad_push_option",
      {
        description: "Add an image file you made (e.g. a re-render after a model change) to the options strip of the current page.",
        inputSchema: {
          path: z.string().describe("absolute path of a PNG/JPEG/WebP on this computer"),
          note: z.string().optional().describe("short caption"),
          ...target,
        },
      },
      async ({ path, note, sessionId, project }) => {
        const s = this.session(sessionId, project);
        const opt = await pushOption(s, this.readImage(path), note);
        this.answered(s);
        return { content: [{ type: "text", text: `Added option ${opt.id} (slot ${opt.slot}) to round ${opt.roundId} in session ${s.id}: ${join(s.dir, opt.image!)}` }] };
      },
    );

    srv.registerTool(
      "livepad_say",
      {
        description:
          "Show one short line on the phone and the computer's view, next to Send. Call it first on every Send as the receipt (\"Got it: ...\"), and with done=true when the result is pushed.",
        inputSchema: {
          ...sid,
          text: z.string().min(1).max(300).describe("one line, plain words"),
          done: z.boolean().optional().describe("true when the work for this Send is finished"),
        },
      },
      async ({ sessionId, text, done }) => {
        const s = sessionId ? this.session(sessionId) : (this.openSend(project) ?? this.session(undefined, project));
        this.say(s, text, done);
        return { content: [{ type: "text", text: `Shown in session ${s.id} (${s.state.claude!.state}).` }] };
      },
    );

    srv.registerTool(
      "livepad_set_name",
      {
        description:
          "Teach LivePad one of the project's names (a character, a place, a product). The image model has never heard of it, so give what it looks like in one line; after you render it, pass the render's file path so it becomes the name's reference picture. Live generation then draws the name with that look.",
        inputSchema: {
          project: z.string().optional().describe("project, e.g. night-garden; default: the bridge's project or the newest session's"),
          name: z.string().min(1).max(60).describe("the name as he says it, e.g. 'Reedmen'"),
          looks: z.string().max(300).optional().describe("one line on what it looks like, in plain visual words; empty string clears it"),
          imagePath: z.string().optional().describe("absolute path of a PNG/JPEG/WebP on this computer to use as the name's reference picture"),
        },
      },
      async ({ project: p, name, looks, imagePath }) => {
        const proj = p ?? project ?? this.store.list()[0]?.project;
        if (!proj) throw new Error("No project: pass project");
        const names = namesFor(this.cfg);
        let e = names.set(proj, name, looks);
        if (imagePath) e = await names.setImage(proj, e.name, this.readImage(imagePath));
        return { content: [{ type: "text", text: `Name "${e.name}" in ${proj}: ${e.looks ? `looks: ${e.looks}` : "no look"}${e.image ? `; picture ${join(names.dir(proj), e.image)}` : ""}.` }] };
      },
    );

    srv.registerTool(
      "livepad_new_session",
      {
        description: "Start a new LivePad session for a project (e.g. night-garden, website).",
        inputSchema: {
          title: z.string().describe("short title, e.g. 'Paper Queen face'"),
          project: z.string().optional(),
          aspect: z.number().positive().optional().describe("page width / height; default 0.75 (portrait)"),
        },
      },
      async ({ title, project, aspect }) => {
        const opts: { title: string; project?: string; aspect?: number } = { title };
        if (project) opts.project = project;
        if (aspect) opts.aspect = aspect;
        const s = this.store.create(opts);
        return { content: [{ type: "text", text: `Created session ${s.id} "${title}".` }] };
      },
    );

    this.servers.set(srv, project);
    srv.server.onclose = () => this.servers.delete(srv);
    return srv;
  }

  /** Streamable HTTP endpoint (stateful sessions). Caller has already checked loopback/Host/Origin. */
  async handleHttp(req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void> {
    const sid = req.headers["mcp-session-id"];
    const existing = typeof sid === "string" ? this.transports.get(sid) : undefined;
    if (existing) {
      res.once("close", this.presence.enter(sid as string));
      return existing.handleRequest(req, res, body);
    }
    if (req.method === "POST" && !sid && isInitializeRequest(body)) {
      const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          this.transports.set(id, transport);
          res.once("close", this.presence.enter(id));
        },
      });
      transport.onclose = () => {
        if (!transport.sessionId) return;
        this.transports.delete(transport.sessionId);
        this.presence.end(transport.sessionId);
      };
      const project = new URL(req.url ?? "/", "http://x").searchParams.get("project") || undefined;
      await this.build(project).connect(transport);
      return transport.handleRequest(req, res, body);
    }
    res.writeHead(sid ? 404 : 400, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: sid ? "Unknown MCP session" : "Bad request" }, id: null }));
  }

  async close(): Promise<void> {
    this.presence.close();
    for (const t of this.transports.values()) await t.close().catch(() => {});
    for (const s of this.servers.keys()) await s.close().catch(() => {});
  }
}
