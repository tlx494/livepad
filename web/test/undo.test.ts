import { describe, expect, it, vi } from "vitest";
import type { Stroke } from "../../shared/src/protocol.js";
import { newSessionState } from "../../shared/src/protocol.js";
import { LocalSession } from "../src/logic/local.js";
import { UndoStack } from "../src/logic/undo.js";
import { Connection, type SocketLike } from "../src/net/connection.js";

const stroke = (id: string, pageId = "pg_1"): Stroke => ({ id, pageId, tool: "pen", color: "#1C1C1E", width: 4, points: [{ x: 10, y: 10, p: 0.5, t: 1 }] });
const ids = (s: { strokes: Stroke[] }) => s.strokes.map((x) => x.id);

class Store {
  m = new Map<string, string>();
  getItem = (k: string) => this.m.get(k) ?? null;
  setItem = (k: string, v: string) => void this.m.set(k, v);
  removeItem = (k: string) => void this.m.delete(k);
}

class Sock implements SocketLike {
  sent: { type: string; [k: string]: unknown }[] = [];
  readyState = 0;
  binaryType = "";
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  send(d: string | ArrayBufferLike | Uint8Array) {
    this.sent.push(JSON.parse(String(d)));
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open(state: object) {
    this.readyState = 1;
    this.onopen?.();
    this.onmessage?.({ data: JSON.stringify({ v: 1, type: "state", state }) });
  }
}

describe("UndoStack", () => {
  it("takes back adds and erases, newest first, and a new action ends redo", () => {
    const u = new UndoStack();
    expect([u.canUndo, u.canRedo]).toEqual([false, false]);
    const add = { kind: "add" as const, strokes: [stroke("a")] };
    const erase = { kind: "erase" as const, strokes: [stroke("a")] };
    u.record(add);
    u.record(erase);
    expect(u.undo()).toBe(erase);
    expect(u.undo()).toBe(add);
    expect(u.undo()).toBeNull();
    expect(u.redo()).toBe(add);
    u.record({ kind: "add", strokes: [stroke("b")] });
    expect(u.canRedo).toBe(false);
  });
});

describe("undo with no computer paired", () => {
  it("brings back what the eraser took", () => {
    const s = LocalSession.load(new Store());
    const pg = s.state.currentPageId;
    s.apply({ v: 1, type: "stroke.add", stroke: stroke("a", pg) });
    s.apply({ v: 1, type: "stroke.add", stroke: stroke("b", pg) });
    s.apply({ v: 1, type: "stroke.erase", ids: ["a", "b"] });
    s.apply({ v: 1, type: "undo", clientId: "c" });
    expect(ids(s.state).sort()).toEqual(["a", "b"]);
    s.apply({ v: 1, type: "redo", clientId: "c" });
    expect(ids(s.state)).toEqual([]);
  });
});

describe("Connection while the computer is away", () => {
  const make = (store?: Store) => {
    const socks: Sock[] = [];
    const c = new Connection({ url: "ws://h/ws", token: "t", clientId: "w", role: "web", sessionId: "ses_1", makeSocket: () => (socks.push(new Sock()), socks.at(-1)!), ...(store ? { keep: store } : {}) });
    c.start();
    return { c, socks };
  };
  const state = () => newSessionState("ses_1", "T", { id: "pg_1", aspect: 0.75 });

  it("shows a switch, a new page and undo at once, and sends them in order when it is back", () => {
    vi.useFakeTimers();
    const { c, socks } = make();
    socks[0]!.open(state());
    socks[0]!.close();
    c.send({ v: 1, type: "live.set", on: false });
    expect(c.state!.live).toBe(false);
    c.send({ v: 1, type: "page.add", page: { id: "pg_2", aspect: 0.75 } });
    c.send({ v: 1, type: "page.select", pageId: "pg_2" });
    expect(c.state!.currentPageId).toBe("pg_2");
    c.send({ v: 1, type: "stroke.add", stroke: stroke("a", "pg_2") });
    c.send({ v: 1, type: "undo", clientId: "w" });
    expect(ids(c.state!)).toEqual([]);
    expect(c.pending).toBe(5);
    c.reconnectNow();
    socks[1]!.open(state());
    expect(socks[1]!.sent.map((m) => m.type).slice(0, 6)).toEqual(["hello", "live.set", "page.add", "page.select", "stroke.add", "undo"]);
    expect(c.pending).toBe(0);
    c.stop();
    vi.useRealTimers();
  });

  it("after a reload, undo and redo of older ink are the server's to answer, in its order", () => {
    const { c, socks } = make();
    socks[0]!.open({ ...state(), strokes: [stroke("old")] });
    expect(c.canUndo).toEqual({ undo: true, redo: false });
    c.send({ v: 1, type: "stroke.add", stroke: stroke("new") });
    c.send({ v: 1, type: "undo", clientId: "w" });
    c.send({ v: 1, type: "undo", clientId: "w" });
    expect(ids(c.state!)).toEqual(["old"]); // the server says what the second one took
    c.send({ v: 1, type: "redo", clientId: "w" });
    expect(ids(c.state!)).toEqual(["old"]); // the old one first
    c.send({ v: 1, type: "redo", clientId: "w" });
    expect(ids(c.state!)).toEqual(["old", "new"]);
    expect(c.canUndo.redo).toBe(false);
    c.stop();
  });

  it("answers a design deleted elsewhere by joining the next one", () => {
    const { c, socks } = make();
    socks[0]!.open(state());
    socks[0]!.onmessage!({ data: JSON.stringify({ v: 1, type: "session.closed", sessionId: "ses_1", reason: "deleted", nextId: "ses_2" }) });
    expect(socks[0]!.sent.at(-1)).toMatchObject({ type: "hello", sessionId: "ses_2" });
    c.stop();
  });

  it("takes back a picture moved, then the page cleared with its pictures, as the server does", () => {
    const { c, socks } = make();
    const image = { id: "im_1", pageId: "pg_1", image: "refs/a.png", x: 100, y: 100, w: 50, h: 50, rot: 0, z: 0, t: 1 };
    socks[0]!.open(state());
    c.send({ v: 1, type: "stroke.add", stroke: stroke("a") });
    c.send({ v: 1, type: "image.add", image });
    c.send({ v: 1, type: "image.update", id: "im_1", x: 300 });
    c.send({ v: 1, type: "stroke.erase", ids: ["a"], images: ["im_1"] });
    expect([ids(c.state!), c.state!.images]).toEqual([[], []]);
    const undo = () => c.send({ v: 1, type: "undo", clientId: "w" });
    undo();
    expect([ids(c.state!), c.state!.images![0]!.x]).toEqual([["a"], 300]);
    undo();
    expect(c.state!.images![0]!.x).toBe(100);
    undo();
    expect(c.state!.images).toEqual([]);
    c.stop();
  });

  it("takes back hiding old ink, and shows it again", () => {
    const { c, socks } = make();
    const layers = [{ id: "l1", pageId: "pg_1", n: 1, t0: 0 }, { id: "l2", pageId: "pg_1", n: 2, t0: 100 }];
    socks[0]!.open({ ...state(), layers, strokes: [{ ...stroke("a"), layerId: "l1" }] });
    c.send({ v: 1, type: "layer.show", pageId: "pg_1", ids: ["l1"], on: false });
    expect(c.state!.layers![0]!.hidden).toBe(true);
    c.send({ v: 1, type: "undo", clientId: "w" });
    expect(!!c.state!.layers![0]!.hidden).toBe(false);
    c.stop();
  });

  it("does not claim a Send it could not make", () => {
    const { c, socks } = make();
    expect(c.send({ v: 1, type: "send" })).toBe(false);
    socks[0]!.open(state());
    expect(c.send({ v: 1, type: "send" })).toBe(true);
    c.stop();
  });

  it("keeps waiting changes over a reload, and gives them to the session they were drawn in", () => {
    const store = new Store();
    const a = make(store);
    a.socks[0]!.open(state());
    a.socks[0]!.close();
    a.c.send({ v: 1, type: "stroke.add", stroke: stroke("a") });
    a.c.stop();
    const b = new Connection({ url: "ws://h/ws", token: "t", clientId: "w", role: "web", sessionId: "ses_other", makeSocket: () => (a.socks.push(new Sock()), a.socks.at(-1)!), keep: store });
    expect(b.pending).toBe(1);
    b.start();
    a.socks.at(-1)!.open(state());
    expect(a.socks.at(-1)!.sent[0]).toMatchObject({ type: "hello", sessionId: "ses_1" });
    expect(a.socks.at(-1)!.sent[1]).toMatchObject({ type: "stroke.add" });
    expect(store.m.size).toBe(0);
    b.stop();
  });
});
