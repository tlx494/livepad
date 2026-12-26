// Protocol v1.1 over a real server: gallery, rename, delete/trash, rounds history,
// thumbs, export layers, settings, stroke.progress relay, presence, unknown-session hello.
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { Round, ServerMessage, SessionSummary } from "../../../shared/src/protocol.js";
import { createApp, stubProviders, type App } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import { allowRate } from "../../src/net/hub.js";
import { SessionStore } from "../../src/session/store.js";
import { line } from "../helpers.js";
import { tempDir } from "../tmp.js";

let app: App;
let port: number;
let dataDir: string;
const base = () => `http://127.0.0.1:${port}`;
const q = () => `token=${app.token}`;

beforeAll(async () => {
  const dir = tempDir("livepad-v11-");
  dataDir = join(dir, "data");
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: dataDir, LIVEPAD_CONFIG_DIR: join(dir, "config"), LIVEPAD_PORT: "0", LIVEPAD_HOST: "127.0.0.1", LIVEPAD_WEB_DIST: join(dir, "web"), LIVEPAD_CAFFEINATE: "0" });
  cfg.scheduler = { minIntervalMs: 60000, penIdleMs: 60000, maxWaitMs: 600000, lassoWaitMs: 60000, speechHoldMs: 60000, trivialPoints: 2 };
  cfg.stubDelayMs = 20;
  app = createApp(cfg, stubProviders(cfg), () => {});
  port = await app.listen();
});
afterAll(async () => app.close());

class WsClient {
  ws: WebSocket;
  msgs: ServerMessage[] = [];
  private opened: Promise<void>;
  constructor() {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?${q()}`);
    this.ws.on("message", (d) => this.msgs.push(JSON.parse(String(d))));
    this.opened = new Promise<void>((ok, fail) => {
      this.ws.once("open", () => ok());
      this.ws.once("error", fail);
    });
  }
  open() {
    return this.opened;
  }
  send(o: object) {
    this.ws.send(JSON.stringify({ v: 1, ...o }));
  }
  async hello(clientId: string, sessionId?: string) {
    await this.open();
    this.send({ type: "hello", role: "web", clientId, clientMono: 1, ...(sessionId ? { sessionId } : {}) });
    return this.waitFor((m) => m.type === "state");
  }
  async waitFor(pred: (m: ServerMessage) => boolean, ms = 3000): Promise<ServerMessage> {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const m = this.msgs.find(pred);
      if (m) return m;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("timeout; got " + this.msgs.map((m) => m.type).join(","));
  }
  close() {
    return new Promise<void>((ok) => {
      this.ws.once("close", () => ok());
      this.ws.close();
    });
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const getJson = async <T>(path: string, init?: RequestInit) => {
  const r = await fetch(`${base()}${path}${path.includes("?") ? "&" : "?"}${q()}`, init);
  return { status: r.status, body: (r.headers.get("content-type")?.includes("json") ? await r.json() : await r.text()) as T };
};
async function pixels(buf: Buffer) {
  const img = await loadImage(buf);
  const c = createCanvas(img.width, img.height);
  const x = c.getContext("2d");
  x.drawImage(img, 0, 0);
  return { w: img.width, h: img.height, at: (px: number, py: number) => Array.from(x.getImageData(px, py, 1, 1).data) };
}

/** A session with two pages, a red stroke on page 1 and a picked blue stub option under it. */
async function richSession() {
  const { body } = await getJson<{ id: string }>("/api/sessions", { method: "POST", body: JSON.stringify({ title: "Rich" }) });
  const s = app.store.get(body.id)!;
  const p1 = s.state.pages[0]!.id;
  s.handle({ v: 1, type: "page.add", page: { id: "pg_two", aspect: 1 } }, "seed");
  s.handle({ v: 1, type: "stroke.add", stroke: line(100, 600, 900, 600, 1500, 1502, { id: "red", pageId: p1, color: "#FF0000", width: 20 }) }, "seed");
  s.handle({ v: 1, type: "stroke.add", stroke: line(100, 100, 900, 900, 1, 2, { id: "blk", pageId: "pg_two" }) }, "seed");
  const png = createCanvas(300, 400);
  const g = png.getContext("2d");
  g.fillStyle = "#3366CC";
  g.fillRect(0, 0, 300, 400);
  mkdirSync(join(s.dir, "gens", "rd_a"), { recursive: true });
  writeFileSync(join(s.dir, "gens", "rd_a", "op_a.png"), await png.encode("png"));
  const rounds: Round[] = [
    { id: "rd_a", pageId: p1, mode: "live", t: 1000, options: [{ id: "op_a", roundId: "rd_a", slot: 0, status: "ready", image: "gens/rd_a/op_a.png", source: "gen" }, { id: "op_p", roundId: "rd_a", slot: 1, status: "pending", source: "gen" }] },
    { id: "rd_b", pageId: p1, mode: "refine", t: 3000, options: [{ id: "op_b", roundId: "rd_b", slot: 0, status: "ready", image: "gens/rd_a/op_a.png", source: "gen" }] },
    { id: "rd_c", pageId: p1, mode: "live", t: 2000, options: [{ id: "op_c", roundId: "rd_c", slot: 0, status: "failed", source: "gen" }] },
    { id: "rd_d", pageId: "pg_two", mode: "live", t: 4000, options: [{ id: "op_d", roundId: "rd_d", slot: 0, status: "ready", image: "gens/rd_a/op_a.png", source: "gen" }] },
  ];
  for (const round of rounds) s.record({ v: 1, type: "round.started", round });
  s.handle({ v: 1, type: "option.pick", optionId: "op_a", opacity: 0.5 }, "seed");
  return { s, p1 };
}

describe("gallery, history and export over HTTP", () => {
  it("list shows pageCount and a thumb that fetches as a 320 px JPEG", async () => {
    const { s } = await richSession();
    const { body } = await getJson<SessionSummary[]>("/api/sessions");
    const row = body.find((x) => x.id === s.id)!;
    expect(row).toMatchObject({ title: "Rich", pageCount: 2 });
    expect(row.createdAt).toBeGreaterThan(0);
    expect(row.thumb).toMatch(/^thumbs\/pg_[a-z0-9_]+-\d+\.jpg$/);
    const r = await fetch(`${base()}/img/${s.id}/${row.thumb}?${q()}`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/jpeg");
    const buf = Buffer.from(await r.arrayBuffer());
    expect(buf.subarray(0, 2).toString("hex")).toBe("ffd8");
    const px = await pixels(buf);
    expect(Math.max(px.w, px.h)).toBe(320);
    // the page route serves the same picture
    const again = await fetch(`${base()}/api/sessions/${s.id}/pages/${s.state.currentPageId}/thumb.jpg?${q()}`);
    expect(Buffer.from(await again.arrayBuffer()).equals(buf)).toBe(true);
    // an old rev is not rendered
    expect((await fetch(`${base()}/img/${s.id}/thumbs/${s.state.currentPageId}-99999.jpg?${q()}`)).status).toBe(404);
  });

  it("export.png at long=2048 for each layering", async () => {
    const { s, p1 } = await richSession();
    const out: Record<string, Awaited<ReturnType<typeof pixels>>> = {};
    for (const layers of ["all", "ink", "image"]) {
      const r = await fetch(`${base()}/api/sessions/${s.id}/pages/${p1}/export.png?layers=${layers}&long=2048&${q()}`);
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toBe("image/png");
      out[layers] = await pixels(Buffer.from(await r.arrayBuffer()));
      expect(Math.max(out[layers]!.w, out[layers]!.h)).toBe(2048);
    }
    // page 0.75 aspect: 1536 x 2048; the red stroke is at page y=600 -> 600 * 1.536 = 921.6 px, x 500 -> 768 px
    const sx = 768;
    const sy = 922;
    expect(out.ink!.at(5, 5)[3]).toBe(0);
    expect(out.ink!.at(sx, sy)).toEqual([255, 0, 0, 255]);
    const im = out.image!.at(sx, sy);
    expect(im[0]).toBeLessThan(120); // blue underlay, no red ink
    expect(im[2]).toBeGreaterThan(150);
    const all = out.all!.at(sx, sy);
    expect(all[0]).toBeGreaterThan(200);
    expect(all[1]).toBeLessThan(60);
    expect((await fetch(`${base()}/api/sessions/${s.id}/pages/${p1}/export.png?layers=bogus&${q()}`)).status).toBe(400);
    expect((await fetch(`${base()}/api/sessions/${s.id}/pages/pg_nope/export.png?${q()}`)).status).toBe(404);
  });

  it("rounds: every round of the page, newest first, ready options only", async () => {
    const { s, p1 } = await richSession();
    const { body } = await getJson<{ rounds: Round[] }>(`/api/sessions/${s.id}/rounds?pageId=${p1}`);
    expect(body.rounds.map((r) => r.id)).toEqual(["rd_b", "rd_a"]);
    expect(body.rounds[1]!.options.map((o) => o.id)).toEqual(["op_a"]);
    const older = await getJson<{ rounds: Round[] }>(`/api/sessions/${s.id}/rounds?pageId=${p1}&before=3000&limit=1`);
    expect(older.body.rounds.map((r) => r.id)).toEqual(["rd_a"]);
  });

  it("PATCH renames and a joined client receives the op", async () => {
    const { s } = await richSession();
    const c = new WsClient();
    await c.hello("cl_patch", s.id);
    const r = await getJson<SessionSummary>(`/api/sessions/${s.id}`, { method: "PATCH", body: JSON.stringify({ title: "Renamed", project: "website" }) });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: s.id, title: "Renamed", project: "website" });
    const op = await c.waitFor((m) => m.type === "op" && m.op.type === "session.update");
    expect(op).toMatchObject({ op: { title: "Renamed", project: "website" }, by: "http" });
    await c.close();
  });

  it("DELETE moves the folder to .trash (while joined: sync.test.ts)", async () => {
    const { s } = await richSession();
    const r = await getJson<{ ok: boolean }>(`/api/sessions/${s.id}`, { method: "DELETE" });
    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(existsSync(join(dataDir, s.id))).toBe(false);
    expect(existsSync(join(dataDir, ".trash", s.id, "events.jsonl"))).toBe(true);
    const { body } = await getJson<SessionSummary[]>("/api/sessions");
    expect(body.some((x) => x.id === s.id)).toBe(false);
    expect((await getJson(`/api/sessions/${s.id}`, { method: "DELETE" })).status).toBe(404);
  });

  it("settings: PUT clamps, answers the settings, and joined clients receive them", async () => {
    const { s } = await richSession();
    const c = new WsClient();
    const st = await c.hello("cl_set", s.id);
    expect(st.type === "state" && st.state.settings?.options).toBe(3);
    const r = await getJson<Record<string, unknown>>("/api/settings", { method: "PUT", body: JSON.stringify({ options: 4, capDayAud: 99 }) });
    expect(r.body).toMatchObject({ options: 4, capDayAud: 20 });
    const m = await c.waitFor((x) => x.type === "settings");
    expect(m).toMatchObject({ settings: { options: 4, capDayAud: 20 } });
    // caps reach the budget at once
    const b = await c.waitFor((x) => x.type === "budget" && x.budget.capDayAud === 20);
    expect(b).toBeTruthy();
    expect((await getJson<Record<string, unknown>>("/api/settings")).body).toMatchObject({ options: 4 });
    expect(JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")).options).toBe(4);
    await c.close();
  });

  it("unauthenticated calls are refused", async () => {
    expect((await fetch(`${base()}/api/settings`)).status).toBe(401);
    // how fast the speech credit goes: nothing used yet, and not for strangers on the network
    expect((await getJson<Record<string, unknown>>("/api/usage/speech")).body).toMatchObject({ since: null, totalHours: 0, daysLeft: null, creditLeftAud: 304 });
    expect((await fetch(`${base()}/api/usage/speech`)).status).toBe(401);
    expect((await fetch(`${base()}/api/sessions`)).status).toBe(401);
  });
});

describe("WebSocket v1.1", () => {
  it("stroke.progress: 50 in one second reach the other client as at most 21, none logged, stroke.add logged once", async () => {
    const { s, p1 } = await richSession();
    const a = new WsClient();
    const b = new WsClient();
    await a.hello("cl_a", s.id);
    await b.hello("cl_b", s.id);
    const t0 = Date.now();
    for (let i = 0; i < 50; i++) {
      a.send({ type: "stroke.progress", id: "st_live", pageId: p1, tool: "pen", color: "#112233", width: 3, points: [{ x: i, y: i, p: 0.5, t: Date.now() }] });
      await sleep(Math.max(0, t0 + ((i + 1) * 1000) / 50 - Date.now()));
    }
    const stroke = line(0, 0, 50, 50, Date.now() - 1000, Date.now(), { id: "st_live", pageId: p1 });
    a.send({ type: "stroke.add", stroke });
    await b.waitFor((m) => m.type === "op" && m.op.type === "stroke.add" && m.op.stroke.id === "st_live");
    const got = b.msgs.filter((m) => m.type === "stroke.progress");
    expect(got.length).toBeGreaterThanOrEqual(15);
    expect(got.length).toBeLessThanOrEqual(21);
    expect(got[0]).toMatchObject({ by: "cl_a", id: "st_live" });
    expect(a.msgs.some((m) => m.type === "stroke.progress")).toBe(false);
    const log = readFileSync(join(s.dir, "events.jsonl"), "utf8");
    expect(log).not.toContain("stroke.progress");
    expect(log.split("\n").filter((l) => l.includes('"st_live"')).length).toBe(1);
    console.log(`stroke.progress relayed: ${got.length} of 50`);
    await a.close();
    await b.close();
  });

  it("presence emits the session event and nothing else", async () => {
    const { s } = await richSession();
    const seen: unknown[][] = [];
    const joins: string[] = [];
    s.on("presence", (...args: unknown[]) => seen.push(args));
    s.on("client.join", (role: string) => joins.push(role));
    const a = new WsClient();
    const b = new WsClient();
    await a.hello("cl_pa", s.id);
    await b.hello("cl_pb", s.id);
    const rev = s.state.rev;
    const n = b.msgs.length;
    a.send({ type: "presence", active: true });
    await sleep(100);
    expect(seen).toEqual([["cl_pa", "web", true]]);
    expect(joins).toEqual(["web", "web"]);
    expect(s.state.rev).toBe(rev);
    expect(b.msgs.length).toBe(n);
    await a.close();
    await b.close();
  });

  it("hello with an unknown session id joins the latest session and gets a notice", async () => {
    const latest = app.store.list()[0]!.id;
    const before = app.store.list().length;
    const c = new WsClient();
    const st = await c.hello("cl_lost", "ses_doesnotexist");
    expect(st.type === "state" && st.state.id).toBe(latest);
    const n = await c.waitFor((m) => m.type === "notice");
    expect(n).toMatchObject({ level: "info" });
    expect(app.store.list().length).toBe(before);
    await c.close();
  });
});

describe("rate limit and trash purge (units)", () => {
  it("allowRate passes 20 in any second", () => {
    const times: number[] = [];
    let passed = 0;
    for (let i = 0; i < 50; i++) if (allowRate(times, i * 20, 20)) passed++;
    expect(passed).toBe(20);
    expect(allowRate(times, 2000, 20)).toBe(true);
  });

  // 2026-12-11: a session was deleted while its GPU meter still ran; the next charge could not open
  // events.jsonl and took the whole server down
  it("a late message for a deleted session goes to the trash folder instead of throwing", () => {
    const store = new SessionStore(tempDir("lp-trash-late-"));
    const s = store.create({});
    store.trash(s.id);
    expect(() => s.record({ v: 1, type: "budget", budget: { sessionAud: 0.5, capSessionAud: 3, dayAud: 0.5, capDayAud: 8, paused: false } })).not.toThrow();
    expect(readFileSync(join(store.trashDir, s.id, "events.jsonl"), "utf8")).toContain('"sessionAud":0.5');
    expect(existsSync(join(store.dataDir, s.id))).toBe(false);
  });

  it("purge removes a 31-day-old trashed session and keeps a 29-day-old one", () => {
    const store = new SessionStore(tempDir("lp-trash-"));
    const day = 24 * 3600 * 1000;
    const now = 1_800_000_000_000;
    const old = store.create({ title: "old" });
    const young = store.create({ title: "young" });
    store.trash(old.id, now - 31 * day);
    store.trash(young.id, now - 29 * day);
    // a folder with no marker falls back to its mtime
    const bare = join(store.trashDir, "ses_bare");
    mkdirSync(bare);
    utimesSync(bare, (now - 32 * day) / 1000, (now - 32 * day) / 1000);
    expect(store.purgeTrash(now).sort()).toEqual([old.id, "ses_bare"].sort());
    expect(existsSync(join(store.trashDir, old.id))).toBe(false);
    expect(existsSync(join(store.trashDir, young.id))).toBe(true);
    expect(store.list().map((x) => x.id)).toEqual([]);
  });
});
