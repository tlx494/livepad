// Round 2 (P): session.import carries pages drawn before pairing; a server on a computer without the
// Apple sidecar starts with speech unavailable.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { ImportedSession, ServerMessage, SessionState } from "../../../shared/src/protocol.js";
import { createApp, stubProviders, type App } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import { makeStt } from "../../src/providers/stt-select.js";
import { SessionStore } from "../../src/session/store.js";
import { tempDir } from "../tmp.js";

const fixture = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "..", "shared", "fixtures", "c2s-session.import.json"), "utf8")) as {
  session: ImportedSession;
};

function server(platform?: NodeJS.Platform) {
  const dir = tempDir("livepad-import-");
  const env = { LIVEPAD_DATA_DIR: join(dir, "data"), LIVEPAD_CONFIG_DIR: join(dir, "config"), LIVEPAD_PORT: "0", LIVEPAD_HOST: "127.0.0.1", LIVEPAD_WEB_DIST: join(dir, "web"), LIVEPAD_STT_BIN: "/nonexistent/livepad-stt" };
  const cfg = defaultConfig(env, platform);
  cfg.scheduler = { minIntervalMs: 60000, penIdleMs: 60000, maxWaitMs: 600000, lassoWaitMs: 60000, speechHoldMs: 60000, trivialPoints: 2 };
  cfg.stubDelayMs = 20;
  const providers = platform ? { ...stubProviders(cfg), stt: makeStt(cfg, () => {}, platform) } : stubProviders(cfg);
  return { cfg, app: createApp(cfg, providers, () => {}) };
}

class WsClient {
  ws: WebSocket;
  msgs: ServerMessage[] = [];
  private opened: Promise<void>;
  constructor(port: number, token: string) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
    this.ws.on("message", (d) => this.msgs.push(JSON.parse(String(d)) as ServerMessage));
    this.opened = new Promise<void>((ok, fail) => {
      this.ws.once("open", () => ok());
      this.ws.once("error", fail);
    });
  }
  async send(o: object) {
    await this.opened;
    this.ws.send(JSON.stringify({ v: 1, ...o }));
  }
  async state(after = 0): Promise<SessionState> {
    const m = await this.waitFor((x) => x.type === "state", after);
    return (m as Extract<ServerMessage, { type: "state" }>).state;
  }
  async waitFor(pred: (m: ServerMessage) => boolean, after = 0, ms = 3000): Promise<ServerMessage> {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const m = this.msgs.slice(after).find(pred);
      if (m) return m;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("timeout; got " + this.msgs.map((m) => m.type).join(","));
  }
  close() {
    this.ws.close();
  }
}

describe("session.import", () => {
  let app: App;
  let port: number;
  beforeAll(async () => {
    app = server().app;
    port = await app.listen();
  });
  afterAll(async () => app.close());

  const strokeKey = (s: SessionState) =>
    s.strokes.map((x) => `${x.id}@${x.pageId}:${x.points.map((p) => `${p.x},${p.y}`).join(" ")}`).sort();

  it("creates a session with exactly the imported pages and strokes, then joins it", async () => {
    const c = new WsClient(port, app.token);
    await c.send({ type: "session.import", role: "phone", clientId: "ph1", clientMono: 1, session: fixture.session });
    const st = await c.state();
    expect(st.id).toBe(fixture.session.id);
    expect(st.title).toBe("Kitchen shelf");
    expect(st.pages.map((p) => [p.id, p.aspect, p.title ?? null])).toEqual([
      ["pg_l1", 0.75, null],
      ["pg_l2", 0.75, "Side view"],
    ]);
    expect(st.currentPageId).toBe("pg_l2");
    expect(strokeKey(st)).toEqual(strokeKey({ strokes: fixture.session.strokes } as SessionState));
    expect(st.strokes.find((x) => x.id === "st_l2")).toEqual({ ...fixture.session.strokes[1]!, layerId: "ly_l2_1" });
    // round 7: each with the page that was open
    expect(st.segments).toEqual(fixture.session.segments!.map((x) => ({ ...x, pageId: "pg_l1" })));
    c.close();

    // on disk: a fresh store replays the same state
    const again = new SessionStore(app.store.dataDir).get(fixture.session.id)!;
    expect(strokeKey(again.state)).toEqual(strokeKey(st));
    expect(again.state.pages.map((p) => p.id)).toEqual(["pg_l1", "pg_l2"]);
    expect(again.meta.title).toBe("Kitchen shelf");
  });

  it("is idempotent: a retry adds nothing; new strokes and pages are added, nothing is erased", async () => {
    const before = app.store.get(fixture.session.id)!;
    // the imported words start a live round at once: let it finish, or its options move rev below
    const settled = () => before.state.rounds.length > 0 && before.state.rounds.every((r) => r.options.every((o) => o.status !== "pending"));
    for (let i = 0; i < 1000 && !settled(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(settled()).toBe(true);
    const rev = before.state.rev;
    const c = new WsClient(port, app.token);
    await c.send({ type: "session.import", role: "phone", clientId: "ph1", clientMono: 1, session: fixture.session });
    const st = await c.state();
    expect(st.rev).toBe(rev);
    expect(st.strokes).toHaveLength(2);
    expect(st.segments).toHaveLength(2);

    const more: ImportedSession = {
      ...fixture.session,
      pages: [...fixture.session.pages, { id: "pg_l3", aspect: 1 }],
      currentPageId: "pg_l3",
      // st_l1 was erased on the phone: the import does not erase it on the computer
      strokes: [fixture.session.strokes[1]!, { ...fixture.session.strokes[0]!, id: "st_l3", pageId: "pg_l3" }],
    };
    const n = c.msgs.length;
    await c.send({ type: "session.import", role: "phone", clientId: "ph1", clientMono: 1, session: more });
    const st2 = await c.state(n);
    expect(st2.pages.map((p) => p.id)).toEqual(["pg_l1", "pg_l2", "pg_l3"]);
    expect(st2.strokes.map((s) => s.id).sort()).toEqual(["st_l1", "st_l2", "st_l3"]);
    expect(st2.currentPageId).toBe("pg_l3");
    c.close();
  });

  it("another client joined to the session sees the import as ops", async () => {
    const web = new WsClient(port, app.token);
    await web.send({ type: "hello", role: "web", clientId: "w1", clientMono: 1, sessionId: fixture.session.id });
    await web.state();
    const ph = new WsClient(port, app.token);
    const next: ImportedSession = { ...fixture.session, strokes: [...fixture.session.strokes, { ...fixture.session.strokes[0]!, id: "st_l4" }] };
    await ph.send({ type: "session.import", role: "phone", clientId: "ph1", clientMono: 1, session: next });
    const op = await web.waitFor((m) => m.type === "op" && m.op.type === "stroke.add" && m.op.stroke.id === "st_l4");
    expect(op.type === "op" && op.by).toBe("ph1");
    web.close();
    ph.close();
  });

  it("a line the phone made itself reaches the other clients as transcript.final", async () => {
    const web = new WsClient(port, app.token);
    await web.send({ type: "hello", role: "web", clientId: "w1", clientMono: 1, sessionId: fixture.session.id });
    await web.state();
    const ph = new WsClient(port, app.token);
    await ph.send({ type: "hello", role: "phone", clientId: "ph1", clientMono: 1, sessionId: fixture.session.id });
    await ph.state();
    const segment = { ...fixture.session.segments![0]!, id: "segp_l9" };
    await ph.send({ type: "transcript.add", segment });
    const line = await web.waitFor((m) => m.type === "transcript.final");
    expect(line.type === "transcript.final" && line.segment).toMatchObject(segment);
    web.close();
    ph.close();
  });

  it("the same phone on a new socket ends the old one, also while that still looks alive", async () => {
    const hello = { type: "hello", role: "phone", clientId: "ph_again", clientMono: 1, sessionId: fixture.session.id };
    const old = new WsClient(port, app.token);
    await old.send(hello);
    await old.state();
    const closed = new Promise<void>((ok) => old.ws.once("close", () => ok()));
    const fresh = new WsClient(port, app.token);
    await fresh.send(hello);
    await fresh.state();
    await closed;
    expect(fresh.ws.readyState).toBe(WebSocket.OPEN);
    fresh.close();
  });

  it("an invalid import is ignored and the client is not joined", async () => {
    const c = new WsClient(port, app.token);
    await c.send({ type: "session.import", role: "phone", clientId: "ph2", clientMono: 1, session: { ...fixture.session, id: "../../etc" } });
    await c.send({ type: "ping", clientMono: 5 });
    await c.waitFor((m) => m.type === "pong");
    expect(c.msgs.some((m) => m.type === "state")).toBe(false);
    c.close();
  });

  it("PUT a picture for an imported page sets its refImage", async () => {
    const c = new WsClient(port, app.token);
    await c.send({ type: "hello", role: "web", clientId: "w2", clientMono: 1, sessionId: fixture.session.id });
    await c.state();
    const img = createCanvas(400, 300);
    img.getContext("2d").fillRect(0, 0, 400, 300);
    const body = new Uint8Array(await img.encode("jpeg"));
    const r = await fetch(`http://127.0.0.1:${port}/api/sessions/${fixture.session.id}/pages/pg_l1/ref?token=${app.token}`, { method: "PUT", body });
    expect(r.status).toBe(200);
    const { page } = (await r.json()) as { page: { id: string; refImage: string; aspect: number } };
    expect(page.id).toBe("pg_l1");
    expect(page.refImage).toMatch(/^refs\/ref_[a-z0-9]+\.png$/);
    expect(page.aspect).toBe(0.75); // the page keeps its own shape
    const pushed = await c.waitFor((m) => m.type === "ref.pushed");
    expect(pushed.type === "ref.pushed" && pushed.page.refImage).toBe(page.refImage);
    expect(app.store.get(fixture.session.id)!.state.pages.find((p) => p.id === "pg_l1")!.refImage).toBe(page.refImage);
    // the overlay's own picture carries its kind in the name, so the next Send may replace it
    const cap = await fetch(`http://127.0.0.1:${port}/api/sessions/${fixture.session.id}/pages/pg_l1/ref?kind=capture&token=${app.token}`, { method: "PUT", body });
    expect(((await cap.json()) as { page: { refImage: string } }).page.refImage).toMatch(/^refs\/cap_[a-z0-9]+\.png$/);
    expect((await fetch(`http://127.0.0.1:${port}/api/sessions/${fixture.session.id}/pages/pg_none/ref?token=${app.token}`, { method: "PUT", body })).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${port}/api/sessions/${fixture.session.id}/pages/pg_l1/ref`, { method: "PUT", body })).status).toBe(401);
    c.close();
  });
});

describe("any computer", () => {
  it("on Linux without the Apple sidecar the server starts with speech unavailable", async () => {
    const { cfg, app } = server("linux");
    expect(cfg.caffeinate).toBe(false);
    expect(cfg.audioAac).toBe(false);
    const port = await app.listen();
    try {
      const health = (await (await fetch(`http://127.0.0.1:${port}/healthz`)).json()) as { ok: boolean; speech: boolean };
      expect(health.ok).toBe(true);
      expect(health.speech).toBe(false);
      const c = new WsClient(port, app.token);
      await c.send({ type: "hello", role: "phone", clientId: "p", clientMono: 1 });
      const st = await c.state();
      expect(st.speechAvailable).toBe(false);
      // drawing still works
      await c.send({ type: "stroke.add", stroke: { id: "st_x", pageId: st.currentPageId, tool: "pen", color: "#111111", width: 3, points: [{ x: 1, y: 1, p: 1, t: 1 }] } });
      await c.waitFor((m) => m.type === "op" && m.op.type === "stroke.add");
      c.close();
    } finally {
      await app.close();
    }
  });

  it("on Windows too", () => {
    const cfg = defaultConfig({ LIVEPAD_STT_BIN: process.execPath, LIVEPAD_CONFIG_DIR: tempDir("livepad-w-") }, "win32");
    const logs: string[] = [];
    const stt = makeStt(cfg, (m) => logs.push(m), "win32");
    expect(stt.name).toBe("none");
    expect(logs.join("\n")).toMatch(/not available on win32/);
    expect(cfg.caffeinate).toBe(false);
  });

  it("a Mac server with the sidecar says speech is available (field left out)", async () => {
    const { app } = server();
    const port = await app.listen();
    try {
      const health = (await (await fetch(`http://127.0.0.1:${port}/healthz`)).json()) as { speech: boolean };
      expect(health.speech).toBe(true);
      const c = new WsClient(port, app.token);
      await c.send({ type: "hello", role: "phone", clientId: "p", clientMono: 1 });
      expect((await c.state()).speechAvailable).toBeUndefined();
      c.close();
    } finally {
      await app.close();
    }
  });
});
