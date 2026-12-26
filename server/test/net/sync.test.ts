// Round 5 over a real server: who this computer is, placed picture uploads, sync of changes made while
// apart, trash, copies, and deleting a design that is open.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { ClientMessage, ImportedSession, ServerMessage, SessionState, SessionSummary, SyncList, SyncOp, SyncPushResult, SyncSession, TrashItem } from "../../../shared/src/protocol.js";
import { strokesForAi } from "../../../shared/src/layers.js";
import { parseSessionState } from "../../../shared/src/validate.js";
import { createApp, type App } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import { ensureComputer } from "../../src/net/computer.js";
import type { Session } from "../../src/session/session.js";
import { SessionStore } from "../../src/session/store.js";
import { line } from "../helpers.js";
import { tempDir } from "../tmp.js";

let app: App;
let port: number;
let dataDir: string;
let home: string;
const url = (path: string) => `http://127.0.0.1:${port}${path}${path.includes("?") ? "&" : "?"}token=${app.token}`;
const call = async <T>(path: string, method = "GET", body?: unknown) => {
  const r = await fetch(url(path), { method, ...(body === undefined ? {} : { body: body instanceof Uint8Array ? Buffer.from(body) as unknown as BodyInit : JSON.stringify(body) }) });
  return { status: r.status, body: (r.headers.get("content-type")?.includes("json") ? await r.json() : await r.text()) as T };
};
let n = 0;
const op = (t: number, o: object): SyncOp => ({ id: `so_${++n}`, t, op: { v: 1, ...o } as ClientMessage });
const push = (id: string, ops: SyncOp[], more: object = {}) => call<SyncPushResult>(`/api/sync/sessions/${id}`, "POST", { clientId: "phone", computerId: home, baseRev: 0, ops, ...more });
const ink = (id: string, pageId: string, t: number) => ({ type: "stroke.add", stroke: line(0, 0, 90, 90, t - 5, t, { id, pageId }) });
const here = (s: Session, m: object) => s.handle({ v: 1, ...m } as ClientMessage, "web");
const ids = (xs: { id: string }[]) => xs.map((x) => x.id).sort();
const fresh = (title = "Boat") => {
  const s = app.store.create({ title });
  return { s, p: s.state.pages[0]!.id };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  const dir = tempDir("livepad-sync-");
  dataDir = join(dir, "data");
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: dataDir, LIVEPAD_CONFIG_DIR: join(dir, "config"), LIVEPAD_PORT: "0", LIVEPAD_HOST: "127.0.0.1", LIVEPAD_WEB_DIST: join(dir, "web"), LIVEPAD_CAFFEINATE: "0", LIVEPAD_IMAGEGEN: "stub", LIVEPAD_DIRECTOR: "stub" });
  cfg.scheduler = { minIntervalMs: 60000, penIdleMs: 60000, maxWaitMs: 600000, lassoWaitMs: 60000, speechHoldMs: 60000, trivialPoints: 2 };
  app = createApp(cfg, undefined, () => {});
  port = await app.listen();
  home = ((await (await fetch(`http://127.0.0.1:${port}/healthz`)).json()) as { computerId: string }).computerId;
});
afterAll(async () => app.close());

class Client {
  ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${app.token}`);
  msgs: ServerMessage[] = [];
  closed = false;
  constructor(private id: string) {
    this.ws.on("message", (d) => this.msgs.push(JSON.parse(String(d)) as ServerMessage));
    this.ws.on("close", () => (this.closed = true));
  }
  async hello(sessionId: string, role = "web") {
    if (this.ws.readyState !== WebSocket.OPEN) await new Promise((ok) => this.ws.once("open", ok));
    this.msgs.length = 0;
    this.ws.send(JSON.stringify({ v: 1, type: "hello", role, clientId: this.id, clientMono: 1, sessionId }));
    return (await this.wait("state")) as Extract<ServerMessage, { type: "state" }>;
  }
  async wait(type: string) {
    for (let i = 0; i < 300; i++) {
      const m = this.msgs.find((x) => x.type === type);
      if (m) return m;
      await sleep(10);
    }
    throw new Error(`no ${type}; got ${this.msgs.map((m) => m.type).join()}`);
  }
}

describe("which computer", () => {
  it("the id is made once and is in healthz, the state message and the pairing code's data", async () => {
    expect(home).toMatch(/^cmp_[a-f0-9]{16}$/);
    expect(ensureComputer(dataDir).id).toBe(home);
    const c = new Client("w0");
    const st = await c.hello(fresh().s.id);
    expect(st.computerId).toBe(home);
    expect(st.computerName).toBeTruthy();
    expect(st.state.layers).toHaveLength(1);
    c.ws.close();
  });
  it("a damaged file is an error, not a new home", () => {
    const d = tempDir("lp-cmp-");
    writeFileSync(join(d, "computer.json"), "{}");
    expect(() => ensureComputer(d)).toThrow(/no computer id/);
  });
});

describe("sync", () => {
  it("both sides drew while apart: both lines stay, in the newest layer", async () => {
    const { s, p } = fresh();
    here(s, ink("mac", p, 1000));
    const r = await push(s.id, [op(1100, ink("phone", p, 1100))]);
    expect(r.status).toBe(200);
    expect(ids(r.body.state.strokes)).toEqual(["mac", "phone"]);
    expect(r.body.rev).toBe(s.state.rev);
    expect(parseSessionState(r.body.state).ok).toBe(true);
  });

  it("erased on one side stays gone, either way round", async () => {
    const { s, p } = fresh();
    for (const x of ["a", "b", "c"]) here(s, ink(x, p, 1000));
    here(s, { type: "stroke.erase", ids: ["a"] });
    // the phone still has a and b, sends a again, and erased b
    const r = await push(s.id, [op(1, ink("a", p, 1000)), op(2, { type: "stroke.erase", ids: ["b", "a"] })]);
    expect(ids(r.body.state.strokes)).toEqual(["c"]);
  });

  it("renamed on both: the newer name wins, whichever side it came from", async () => {
    const { s, p } = fresh();
    const t = Date.now();
    here(s, { type: "session.update", title: "Mac name" });
    here(s, { type: "page.rename", pageId: p, title: "Mac page" });
    let r = await push(s.id, [op(t - 60000, { type: "session.update", title: "Older phone name", project: "boats" }), op(t - 60000, { type: "page.rename", pageId: p, title: "older" })]);
    expect([r.body.state.title, r.body.state.project, r.body.state.pages[0]!.title]).toEqual(["Mac name", "boats", "Mac page"]);
    r = await push(s.id, [op(t + 60000, { type: "session.update", title: "Newer phone name" })]);
    expect(r.body.state.title).toBe("Newer phone name");
    // the time is in the log: still so after a restart
    const again = new SessionStore(dataDir).get(s.id)!;
    again.applySync([op(t + 50000, { type: "session.update", title: "late" })], "phone", false);
    expect(again.state.title).toBe("Newer phone name");
  });

  it("a name the AI gave does not beat one he typed earlier", async () => {
    const { s } = fresh("Untitled");
    s.record({ v: 1, type: "op", op: { v: 1, type: "session.update", title: "AI name" }, rev: 0, by: "server" });
    const r = await push(s.id, [op(Date.now() - 60000, { type: "session.update", title: "His name" })]);
    expect(r.body.state.title).toBe("His name");
  });

  it("the same ops sent twice are taken once, also after a restart", async () => {
    const { s, p } = fresh();
    here(s, ink("x", p, 1000));
    const ops = [op(1, { type: "stroke.erase", ids: ["x"] }), op(2, ink("y", p, 1200)), op(3, { type: "page.duplicate", pageId: p, newId: "pg_dup" })];
    const a = await push(s.id, ops);
    // he undid the erase on the computer: the retry must not erase it again
    here(s, ink("z", p, 1300));
    const x = a.body.state.strokes;
    expect(ids(x.filter((q) => q.pageId === p))).toEqual(["y"]);
    s.record({ v: 1, type: "op", op: { v: 1, type: "stroke.add", stroke: line(0, 0, 1, 1, 1, 2, { id: "x", pageId: p }) }, rev: 0, by: "web" });
    const rev = s.state.rev;
    const b = await push(s.id, ops);
    expect(b.body.rev).toBe(rev);
    expect(ids(b.body.state.strokes.filter((q) => q.pageId === p))).toEqual(["x", "y", "z"]);
    expect(new SessionStore(dataDir).get(s.id)!.applySync(ops, "phone", false)).toBe(0);
  });

  it("a half-finished upload repeated: create, picture, ops, all twice, one of each", async () => {
    const create: ImportedSession = { id: "ses_phone00001", title: "On the bus", pages: [{ id: "pg_t1", aspect: 1 }, { id: "pg_t2", aspect: 1 }], currentPageId: "pg_t2", strokes: [line(0, 0, 9, 9, 1, 2, { id: "t1", pageId: "pg_t1" }), line(0, 0, 9, 9, 1, 2, { id: "t2", pageId: "pg_t2" })] };
    // the first try got half of it across
    app.store.importTarget(create).importContent([create.pages[0]!], [create.strokes[0]!], "pg_t1", "phone");
    const c = createCanvas(4000, 1000);
    c.getContext("2d").fillRect(0, 0, 4000, 1000);
    const photo = await c.encode("jpeg", 90);
    const ops = [op(5, ink("t3", "pg_t2", 5))];
    let path = "";
    let img: SyncOp | undefined;
    for (let i = 0; i < 2; i++) {
      const r = await push(create.id, ops, { create });
      expect(r.status).toBe(200);
      const up = await call<{ image: string; width: number; height: number }>(`/api/sessions/${create.id}/images`, "POST", new Uint8Array(photo));
      expect([up.body.width, up.body.height]).toEqual([2048, 512]);
      if (path) expect(up.body.image).toBe(path);
      path = up.body.image;
      img ??= op(6, { type: "image.add", image: { id: "im_t", pageId: "pg_t1", image: path, x: 1, y: 1, w: 10, h: 10, rot: 0, z: 1, t: 6 } });
      await push(create.id, [img]);
    }
    const { body } = await call<SyncSession>(`/api/sync/sessions/${create.id}`);
    expect([body.state.title, body.state.currentPageId, ids(body.state.pages), ids(body.state.strokes), ids(body.state.images!)]).toEqual(["On the bus", "pg_t2", ["pg_t1", "pg_t2"], ["t1", "t2", "t3"], ["im_t"]]);
    expect(body.files).toEqual([{ path, bytes: readFileSync(join(dataDir, create.id, path)).length }]);
    const file = await fetch(url(`/img/${create.id}/${path}`));
    expect((await loadImage(Buffer.from(await file.arrayBuffer()))).width).toBe(2048);
  });

  it("another computer's design is refused and nothing changes", async () => {
    const { s, p } = fresh();
    const rev = s.state.rev;
    const r = await push(s.id, [op(1, ink("no", p, 1))], { computerId: "cmp_0000000000000000" });
    expect([r.status, r.body]).toEqual([409, { computerId: home }]);
    const made = await push("ses_elsewhere1", [], { computerId: "cmp_0000000000000000", create: { id: "ses_elsewhere1", pages: [{ id: "pg_1", aspect: 1 }], currentPageId: "pg_1", strokes: [] } });
    expect(made.status).toBe(409);
    expect((await call(`/api/sessions/${s.id}?computerId=cmp_0000000000000000`, "DELETE")).status).toBe(409);
    expect([s.state.rev, existsSync(join(dataDir, "ses_elsewhere1"))]).toEqual([rev, false]);
    expect((await push("ses_unknown001", [])).status).toBe(404);
    expect((await call(`/api/sync/sessions/${s.id}`, "POST", { ops: 1 })).status).toBe(400);
  });

  it("deleted here, changed later there: it comes back. Changed there before the delete: it stays, with the change kept", async () => {
    const { s, p } = fresh();
    here(s, ink("a", p, 1000));
    await call(`/api/sessions/${s.id}`, "DELETE");
    const gone = (await call<SyncList>("/api/sync/sessions")).body.deleted.find((x) => x.id === s.id)!;
    const early = await push(s.id, [op(gone.t - 5000, ink("early", p, gone.t - 5000))]);
    expect([early.status, early.body]).toEqual([410, gone]);
    expect(app.store.get(s.id)).toBeUndefined();
    const late = await push(s.id, [op(gone.t + 5000, ink("late", p, gone.t + 5000))]);
    expect([late.status, ids(late.body.state.strokes)]).toEqual([200, ["a", "early", "late"]]);
    expect((await call<SyncList>("/api/sync/sessions")).body.deleted.some((x) => x.id === s.id)).toBe(false);
  });

  it("deleted there, changed here since: the delete is refused; the AI's own work does not count as a change", async () => {
    const { s, p } = fresh();
    here(s, ink("a", p, 1000));
    const rev = s.state.rev;
    s.record({ v: 1, type: "budget", budget: s.state.budget });
    here(s, ink("b", p, 1100));
    expect((await call(`/api/sessions/${s.id}?baseRev=${rev}&computerId=${home}`, "DELETE")).status).toBe(412);
    const now = s.state.rev;
    s.record({ v: 1, type: "budget", budget: s.state.budget });
    expect((await call(`/api/sessions/${s.id}?baseRev=${now}&computerId=${home}`, "DELETE")).status).toBe(200);
  });

  it("a page deleted here but drawn on there comes back; one drawn on here since stays", async () => {
    const { s, p } = fresh();
    here(s, { type: "page.add", page: { id: "pg_b", aspect: 1 } });
    here(s, ink("b1", "pg_b", 1000));
    here(s, { type: "page.delete", pageId: "pg_b" });
    let r = await push(s.id, [op(2000, ink("b2", "pg_b", 2000))]);
    expect([ids(r.body.state.pages), ids(r.body.state.strokes)]).toEqual([[p, "pg_b"].sort(), ["b1", "b2"]]);
    r = await push(s.id, [op(1500, { type: "page.delete", pageId: "pg_b" })]);
    expect(ids(r.body.state.pages)).toEqual([p, "pg_b"].sort());
    r = await push(s.id, [op(2500, { type: "page.delete", pageId: "pg_b" })]);
    expect(ids(r.body.state.pages)).toEqual([p]);
  });

  it("with the design open here, its page stays put and what comes in is seen at once; a pick goes to its own page", async () => {
    const { s, p } = fresh();
    here(s, { type: "page.add", page: { id: "pg_o", aspect: 1 } });
    s.record({ v: 1, type: "round.started", round: { id: "rd_o", pageId: "pg_o", mode: "live", t: 500, options: [{ id: "op_o", roundId: "rd_o", slot: 0, status: "ready", image: "gens/x.png", source: "gen" }, { id: "op_not", roundId: "rd_o", slot: 1, status: "ready", image: "gens/y.png", source: "gen" }] } });
    const c = new Client("w1");
    await c.hello(s.id);
    const later = Date.now() + 1000;
    const r = await push(s.id, [op(later, { type: "page.select", pageId: "pg_o" }), op(later, { type: "option.pick", optionId: "op_o" }), op(later, ink("o1", "pg_o", later))]);
    expect(r.body.state.currentPageId).toBe(p);
    expect(r.body.state.pages.map((x) => x.underlay?.optionId)).toEqual([undefined, "op_o"]);
    expect(r.body.state.rounds.map((x) => ids(x.options))).toEqual([["op_o"]]);
    expect(ids(strokesForAi(r.body.state, "pg_o"))).toEqual(["o1"]);
    await c.wait("op");
    c.ws.close();
    await sleep(30);
    const alone = await push(s.id, [op(later + 1, { type: "page.select", pageId: "pg_o" })]);
    expect(alone.body.state.currentPageId).toBe("pg_o");
  });

  it("undo here does not take back what came by sync", async () => {
    const { s, p } = fresh();
    await push(s.id, [op(1, ink("p1", p, 1))]);
    s.handle({ v: 1, type: "undo", clientId: "phone" }, "phone");
    expect(ids(s.state.strokes)).toEqual(["p1"]);
  });

  it("200 sessions are listed in under 200 ms by a server that has just started", () => {
    const dir = tempDir("lp-200-");
    const store = new SessionStore(dir);
    for (let i = 0; i < 200; i++) {
      const s = store.create({ title: `D${i}` });
      for (let k = 0; k < 20; k++) here(s, ink(`s${k}`, s.state.pages[0]!.id, k + 1));
    }
    const first = store.summaries();
    const t0 = performance.now();
    const list = new SessionStore(dir).summaries();
    const ms = performance.now() - t0;
    console.log(`200 sessions listed in ${ms.toFixed(0)} ms`);
    expect(list).toEqual(first);
    expect(list[0]).toMatchObject({ rev: 20, pageCount: 1 });
    expect(ms).toBeLessThan(200);
  });
});

describe("trash, copies, deleting the open design", () => {
  it("trash lists it with a picture; restore brings it back; delete for good takes it away but remembers it", async () => {
    const { s, p } = fresh("Kite");
    here(s, ink("k", p, 1000));
    await call(`/api/sessions/${s.id}`, "DELETE");
    const item = (await call<TrashItem[]>("/api/trash")).body.find((x) => x.id === s.id)!;
    expect(item).toMatchObject({ title: "Kite", pageCount: 1 });
    expect(Math.round((item.until - item.t) / 86400000)).toBe(30);
    const pic = await fetch(url(`/api/trash/${s.id}/thumb.jpg`));
    expect([pic.status, pic.headers.get("content-type")]).toEqual([200, "image/jpeg"]);
    const back = await call<SessionSummary>(`/api/sessions/${s.id}/restore`, "POST");
    expect([back.status, back.body.title]).toEqual([200, "Kite"]);
    // the same object, so whoever listened to it still does
    expect(app.store.get(s.id)).toBe(s);
    here(s, ink("k2", p, 2000));
    expect(new SessionStore(dataDir).get(s.id)!.state.strokes).toHaveLength(2);
    expect((await call(`/api/sessions/${s.id}/restore`, "POST")).status).toBe(404);
    await call(`/api/sessions/${s.id}`, "DELETE");
    expect((await call(`/api/trash/${s.id}`, "DELETE")).status).toBe(200);
    expect((await call(`/api/trash/${s.id}`, "DELETE")).status).toBe(404);
    expect((await call<TrashItem[]>("/api/trash")).body.some((x) => x.id === s.id)).toBe(false);
    expect((await call<SyncList>("/api/sync/sessions")).body.deleted.some((x) => x.id === s.id)).toBe(true);
    expect((await fetch(`http://127.0.0.1:${port}/api/trash`)).status).toBe(401);
  });

  it("a copy has everything but the spend, and is its own", async () => {
    const { s, p } = fresh("Lamp");
    here(s, ink("l", p, 1000));
    mkdirSync(join(s.dir, "refs"), { recursive: true });
    writeFileSync(join(s.dir, "refs", "im_l.png"), "x");
    here(s, { type: "image.add", image: { id: "im_l", pageId: p, image: "refs/im_l.png", x: 1, y: 1, w: 1, h: 1, rot: 0, z: 1, t: 1 } });
    s.record({ v: 1, type: "budget", budget: { sessionAud: 2, capSessionAud: 3, dayAud: 2, capDayAud: 8, paused: false } });
    const r = await call<SessionSummary>(`/api/sessions/${s.id}/duplicate`, "POST");
    expect(r.body).toMatchObject({ title: "Lamp copy", pageCount: 1 });
    const copy = app.store.get(r.body.id)!;
    expect(copy.state.strokes).toEqual(s.state.strokes);
    expect(copy.state.budget.sessionAud).toBe(0);
    expect(existsSync(join(copy.dir, "refs", "im_l.png"))).toBe(true);
    here(copy, { type: "stroke.erase", ids: ["l"] });
    expect(s.state.strokes).toHaveLength(1);
    expect(new SessionStore(dataDir).get(copy.id)!.state.title).toBe("Lamp copy");
  });

  it("round 6: opening a design on one screen takes the others along; a browser that comes in goes to the phone's", async () => {
    const { s } = fresh("One");
    const { s: two, p: page } = fresh("Two");
    here(two, ink("i6", page, 1000)); // the one with something in it leads
    const web = new Client("w6");
    await web.hello(s.id);
    const ph = new Client("p6");
    await ph.hello(two.id, "phone");
    expect(await web.wait("session.follow")).toMatchObject({ sessionId: two.id });
    await web.hello(two.id);
    await web.hello(s.id); // he opens another one on the computer
    expect(await ph.wait("session.follow")).toMatchObject({ sessionId: s.id });
    const late = new Client("w7");
    await late.hello(s.id);
    expect(await late.wait("session.follow")).toMatchObject({ sessionId: two.id });
    for (const c of [web, ph, late]) c.ws.close();
  });

  it("DELETE while open: clients hear where to go; one that says nothing is let go", async () => {
    const { s } = fresh("Open");
    const a = new Client("wa");
    const b = new Client("wb");
    await a.hello(s.id);
    await b.hello(s.id);
    const r = await call<{ nextId: string }>(`/api/sessions/${s.id}`, "DELETE");
    const m = await a.wait("session.closed");
    expect(m).toMatchObject({ sessionId: s.id, nextId: r.body.nextId });
    expect((await a.hello(r.body.nextId)).state.id).toBe(r.body.nextId);
    expect(existsSync(join(dataDir, ".trash", s.id))).toBe(true);
    await sleep(3200);
    expect([a.closed, b.closed]).toEqual([false, true]);
    a.ws.close();
  }, 10000);
});

it("deleting the last design while it is open makes a new blank one", async () => {
  for (const s of app.store.list().slice(1)) app.store.trash(s.id);
  const last = app.store.list()[0]!.id;
  const c = new Client("wz");
  await c.hello(last);
  const r = await call<{ nextId: string }>(`/api/sessions/${last}`, "DELETE");
  const state: SessionState = (await c.hello(r.body.nextId)).state;
  expect([state.id === last, state.strokes]).toEqual([false, []]);
  c.ws.close();
});
