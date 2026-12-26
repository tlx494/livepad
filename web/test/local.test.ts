import { describe, expect, it } from "vitest";
import type { Stroke } from "../../shared/src/protocol.js";
import { parseClientMessage } from "../../shared/src/validate.js";
import { LOCAL_KEY, LocalSession } from "../src/logic/local.js";

class MemStore {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

const stroke = (id: string, pageId: string): Stroke => ({ id, pageId, tool: "pen", color: "#1C1C1E", width: 4, points: [{ x: 10, y: 10, p: 0.5, t: 1 }, { x: 50, y: 60, p: 0.5, t: 2 }] });

describe("web local mode (no computer paired)", () => {
  it("starts a session with one page, and keeps strokes and pages across a reload", () => {
    const store = new MemStore();
    const a = LocalSession.load(store);
    expect(a.state.pages).toHaveLength(1);
    expect(a.state.id).toMatch(/^ses_[a-z0-9]{6,32}$/);
    const pg = a.state.currentPageId;
    a.apply({ v: 1, type: "stroke.add", stroke: stroke("st_1", pg) });
    a.apply({ v: 1, type: "page.add", page: { id: "pg_two", aspect: 0.75 } });
    a.apply({ v: 1, type: "page.select", pageId: "pg_two" });
    const b = LocalSession.load(store);
    expect(b.state.id).toBe(a.state.id);
    expect(b.state.strokes.map((s) => s.id)).toEqual(["st_1"]);
    expect(b.state.currentPageId).toBe("pg_two");
    expect(JSON.parse(store.getItem(LOCAL_KEY)!).strokes).toHaveLength(1);
  });

  it("undo erases this browser's last stroke and redo puts it back", () => {
    const s = LocalSession.load(new MemStore());
    const pg = s.state.currentPageId;
    s.apply({ v: 1, type: "stroke.add", stroke: stroke("st_1", pg) });
    s.apply({ v: 1, type: "stroke.add", stroke: stroke("st_2", pg) });
    expect(s.apply({ v: 1, type: "undo", clientId: "c" })).toEqual([{ v: 1, type: "stroke.erase", ids: ["st_2"] }]);
    expect(s.state.strokes.map((x) => x.id)).toEqual(["st_1"]);
    s.apply({ v: 1, type: "redo", clientId: "c" });
    expect(s.state.strokes.map((x) => x.id)).toEqual(["st_1", "st_2"]);
  });

  it("deletes the only page into a blank one, and brings it back whole", () => {
    const s = LocalSession.load(new MemStore());
    const pg = s.state.currentPageId;
    s.apply({ v: 1, type: "stroke.add", stroke: stroke("st_1", pg) });
    s.apply({ v: 1, type: "page.delete", pageId: pg });
    expect(s.state.pages).toHaveLength(1);
    expect(s.state.pages[0]!.id).not.toBe(pg);
    expect(s.state.currentPageId).toBe(s.state.pages[0]!.id);
    expect(s.state.strokes).toEqual([]);
    s.apply({ v: 1, type: "page.restore", pageId: pg });
    expect(s.state.pages.map((p) => p.id)).toContain(pg);
    expect(s.state.strokes.map((x) => x.id)).toEqual(["st_1"]);
    expect(s.apply({ v: 1, type: "page.restore", pageId: pg })).toEqual([]);
  });

  it("copies a page with its own ink, right after the first", () => {
    const s = LocalSession.load(new MemStore());
    const pg = s.state.currentPageId;
    s.apply({ v: 1, type: "stroke.add", stroke: stroke("st_1", pg) });
    s.apply({ v: 1, type: "page.add", page: { id: "pg_last", aspect: 0.75 } });
    s.apply({ v: 1, type: "page.duplicate", pageId: pg, newId: "pg_copy" });
    expect(s.state.pages.map((p) => p.id)).toEqual([pg, "pg_copy", "pg_last"]);
    const copy = s.state.strokes.filter((x) => x.pageId === "pg_copy");
    expect(copy).toHaveLength(1);
    expect(copy[0]!.id).not.toBe("st_1");
    s.apply({ v: 1, type: "stroke.erase", ids: [copy[0]!.id] });
    expect(s.state.strokes.map((x) => x.id)).toEqual(["st_1"]);
  });

  it("answers what needs a computer with no ops", () => {
    const s = LocalSession.load(new MemStore());
    expect(s.apply({ v: 1, type: "send" })).toEqual([]);
    expect(s.needsComputer({ v: 1, type: "send" })).toBe(true);
    expect(s.needsComputer({ v: 1, type: "live.set", on: true })).toBe(true);
    expect(s.needsComputer({ v: 1, type: "stroke.add", stroke: stroke("st_1", s.state.currentPageId) })).toBe(false);
  });

  it("an empty session is not carried to the computer; one with ink becomes a valid session.import", () => {
    const store = new MemStore();
    const s = LocalSession.load(store);
    expect(LocalSession.pendingImport(store, "cl_web", 5)).toBeNull();
    s.apply({ v: 1, type: "stroke.add", stroke: stroke("st_1", s.state.currentPageId) });
    const msg = LocalSession.pendingImport(store, "cl_web", 5)!;
    expect(msg).toMatchObject({ type: "session.import", role: "web", clientId: "cl_web", session: { id: s.state.id, currentPageId: s.state.currentPageId } });
    expect(msg.session.strokes.map((x) => x.id)).toEqual(["st_1"]);
    const r = parseClientMessage(msg);
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
  });

  it("once the computer has the session, the local copy is cleared", () => {
    const store = new MemStore();
    const s = LocalSession.load(store);
    s.apply({ v: 1, type: "stroke.add", stroke: stroke("st_1", s.state.currentPageId) });
    LocalSession.imported(store, "ses_other");
    expect(store.getItem(LOCAL_KEY)).not.toBeNull();
    LocalSession.imported(store, s.state.id);
    expect(store.getItem(LOCAL_KEY)).toBeNull();
  });
});

describe("LocalConnection", () => {
  it("shows its state on start, applies a stroke as an op and keeps it, and calls for a computer on Send", async () => {
    const { LocalConnection } = await import("../src/net/local-connection.js");
    const store = new MemStore();
    const c = new LocalConnection(LocalSession.load(store), "web_l");
    const seen: string[] = [];
    let asked = 0;
    c.onState = (_s, m) => seen.push(m.type === "op" ? `op:${m.op.type}` : m.type);
    c.onNeedsComputer = () => asked++;
    c.start();
    expect(c.connected).toBe(true);
    c.send({ v: 1, type: "stroke.add", stroke: stroke("st_1", c.state!.currentPageId) });
    c.send({ v: 1, type: "send" });
    c.send({ v: 1, type: "undo", clientId: "web_l" });
    expect(seen).toEqual(["state", "op:stroke.add", "op:stroke.erase"]);
    expect(asked).toBe(1);
    expect(LocalSession.load(store).state.strokes).toEqual([]);
  });
});
