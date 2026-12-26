import { describe, expect, it, vi } from "vitest";
import { Connection, type SocketLike } from "../src/net/connection.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";

class FakeSocket implements SocketLike {
  static all: FakeSocket[] = [];
  sent: string[] = [];
  readyState = 0;
  binaryType = "arraybuffer";
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  send(d: string | ArrayBufferLike | Uint8Array) {
    this.sent.push(typeof d === "string" ? d : "<binary>");
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  recv(o: object) {
    this.onmessage?.({ data: JSON.stringify(o) });
  }
  msgs() {
    return this.sent.map((s) => JSON.parse(s));
  }
}

const state = JSON.parse(readFileSync(join(import.meta.dirname, "../../shared/fixtures/state-minimal.json"), "utf8"));

describe("Connection", () => {
  it("sends the first message the app gives (session.import) instead of hello, then hello once it has none", async () => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    let pending: object | null = { v: 1, type: "session.import", role: "web", clientId: "web1", clientMono: 1, session: { id: "ses_local1", pages: [{ id: "pg_1", aspect: 0.75 }], currentPageId: "pg_1", strokes: [] } };
    const c = new Connection({ url: "ws://h/ws", token: "tok", clientId: "web1", role: "web", makeSocket: (u) => new FakeSocket(u), first: () => pending as never });
    c.start();
    const s1 = FakeSocket.all[0]!;
    s1.open();
    expect(s1.msgs().map((m) => m.type)[0]).toBe("session.import");
    expect(s1.msgs().some((m) => m.type === "hello")).toBe(false);
    pending = null;
    s1.close();
    await vi.advanceTimersByTimeAsync(5000);
    const s2 = FakeSocket.all[1]!;
    s2.open();
    expect(s2.msgs()[0]).toMatchObject({ type: "hello" });
    c.stop();
    vi.useRealTimers();
  });

  it("says hello on open, applies state, queues ops while down and resends them on reconnect", async () => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    const c = new Connection({ url: "ws://h/ws", token: "tok", clientId: "web1", role: "web", makeSocket: (u) => new FakeSocket(u) });
    const changes: number[] = [];
    c.onState = (s) => changes.push(s.rev);
    c.start();
    const s1 = FakeSocket.all[0]!;
    expect(s1.url).toBe("ws://h/ws?token=tok");
    s1.open();
    expect(s1.msgs()[0]).toMatchObject({ v: 1, type: "hello", role: "web", clientId: "web1" });
    s1.recv({ v: 1, type: "state", state });
    expect(c.state?.id).toBe("ses_2");
    s1.close();
    c.send({ v: 1, type: "live.set", on: true });
    await vi.advanceTimersByTimeAsync(5000);
    const s2 = FakeSocket.all[1]!;
    s2.open();
    const m = s2.msgs();
    expect(m[0]).toMatchObject({ type: "hello", sessionId: "ses_2" });
    expect(m.some((x) => x.type === "live.set")).toBe(true);
    vi.useRealTimers();
  });

  it("applies ops with the shared reducer and samples the clock from pongs", () => {
    FakeSocket.all = [];
    const c = new Connection({ url: "ws://h/ws", token: "t", clientId: "w", role: "web", makeSocket: (u) => new FakeSocket(u) });
    c.start();
    const s = FakeSocket.all[0]!;
    s.open();
    s.recv({ v: 1, type: "state", state });
    s.recv({ v: 1, type: "op", rev: 1, by: "phone", op: { v: 1, type: "live.set", on: true } });
    expect(c.state?.live).toBe(true);
    const ping = s.msgs().find((x) => x.type === "ping");
    expect(ping).toBeDefined();
    s.recv({ v: 1, type: "pong", clientMono: ping.clientMono, serverT: 1e12 });
    expect(Math.abs(c.clock.toSession(ping.clientMono) - 1e12)).toBeLessThan(1000);
  });

  it("drops a pending partial when its final arrives", () => {
    FakeSocket.all = [];
    const c = new Connection({ url: "ws://h/ws", token: "t", clientId: "w", role: "web", makeSocket: (u) => new FakeSocket(u) });
    c.start();
    const s = FakeSocket.all[0]!;
    s.open();
    s.recv({ v: 1, type: "state", state });
    const seg = { id: "x", text: "make the", words: [], final: false, t0: 0, t1: 1 };
    s.recv({ v: 1, type: "transcript.partial", segment: seg });
    expect(c.partial?.text).toBe("make the");
    s.recv({ v: 1, type: "transcript.final", segment: { ...seg, text: "make the arm longer", final: true } });
    expect(c.partial).toBeNull();
  });

  it("counts waiting changes, reports to extra listeners and reconnects at once when asked", () => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    const c = new Connection({ url: "ws://h/ws", token: "t", clientId: "w", role: "web", makeSocket: (u) => new FakeSocket(u) });
    const seen: boolean[] = [];
    c.addConnectionListener((up) => seen.push(up));
    c.start();
    FakeSocket.all[0]!.open();
    FakeSocket.all[0]!.close();
    expect(seen).toEqual([true, false]);
    c.send({ v: 1, type: "live.set", on: true });
    c.send({ v: 1, type: "page.rename", pageId: "p", title: "x" });
    c.send({ v: 1, type: "stroke.progress", id: "s", pageId: "p", tool: "pen", color: "#000000", width: 2, points: [] });
    c.send({ v: 1, type: "presence", active: true });
    expect(c.pending).toBe(2); // progress and presence are never queued
    expect(c.nextRetryAt).toBeGreaterThan(0);
    // a tab waking up: reconnect now, without waiting out the backoff
    c.reconnectNow();
    expect(FakeSocket.all.length).toBe(2);
    c.reconnectNow(); // still connecting: no second socket
    expect(FakeSocket.all.length).toBe(2);
    FakeSocket.all[1]!.open();
    expect(c.pending).toBe(0);
    vi.advanceTimersByTime(10_000); // the old backoff timer must not open a third socket
    expect(FakeSocket.all.length).toBe(2);
    vi.useRealTimers();
  });
});
