import { describe, expect, it } from "vitest";
import type { ClientMessage, Page } from "../../../shared/src/protocol.js";
import type { Session } from "../../src/session/session.js";
import { SessionStore } from "../../src/session/store.js";
import { said } from "../helpers.js";
import { tempDir } from "../tmp.js";

const page = (id: string, n: number): Page => ({ id, aspect: 1, review: { setId: "set_1", n } });

function design(): { store: SessionStore; s: Session; dir: string } {
  const dir = tempDir("livepad-r7-");
  const store = new SessionStore(dir);
  const s = store.create({ title: "Kitchen", firstPage: page("pg_a", 1) });
  s.record({ v: 1, type: "ref.pushed", page: page("pg_b", 2) });
  return { store, s, dir };
}
const send = (s: Session, m: Record<string, unknown>) => s.handle({ v: 1, ...m } as ClientMessage, "phone");
const at = (s: Session, id: string) => s.state.pages.find((p) => p.id === id)!;
const line = (s: Session, id: string) => s.state.segments.find((x) => x.id === id)!;

describe("words belong to the page he was on", () => {
  it("puts a line on the page most of it was said on, also when it arrives after he moved on", () => {
    const { s, store, dir } = design();
    const now = Date.now();
    s.record({ v: 1, type: "transcript.final", segment: said("one", "make this lower please", now - 5000) });
    send(s, { type: "page.select", pageId: "pg_b" });
    s.record({ v: 1, type: "transcript.final", segment: said("late", "and a bit darker", now - 3000) });
    s.record({ v: 1, type: "transcript.final", segment: said("two", "this one is fine", Date.now() + 50) });
    expect([line(s, "one").pageId, line(s, "late").pageId, line(s, "two").pageId]).toEqual(["pg_a", "pg_a", "pg_b"]);
    // corrected later, from the other page: it stays
    send(s, { type: "transcript.edit", segmentId: "one", text: "make this higher please" });
    expect(line(s, "one")).toMatchObject({ pageId: "pg_a", text: "make this higher please" });
    // and the log says the same after a restart
    const again = new SessionStore(dir).get(s.id)!;
    expect(again.state.segments.map((x) => x.pageId)).toEqual(s.state.segments.map((x) => x.pageId));
    void store;
  });

  it("knows the page of a typed note, and of one typed while apart", () => {
    const { s } = design();
    send(s, { type: "page.select", pageId: "pg_b" });
    send(s, { type: "note.add", id: "n1", text: "warmer", t: Date.now() + 5 });
    expect(line(s, "n1").pageId).toBe("pg_b");
    s.applySync([{ id: "x1", t: 10, op: { v: 1, type: "page.select", pageId: "pg_a" } }, { id: "x2", t: 11, op: { v: 1, type: "note.add", id: "n2", text: "cooler", t: 11 } }], "phone", true);
    expect(line(s, "n2").pageId).toBe("pg_a");
  });
});

describe("his answer to a picture", () => {
  it("is kept, newest tap first, and survives a restart", () => {
    const { s, dir } = design();
    send(s, { type: "review.verdict", pageId: "pg_b", verdict: "good", t: 100 });
    send(s, { type: "review.verdict", pageId: "pg_b", verdict: "change", t: 90 }); // older: from a phone that was away
    expect(at(s, "pg_b").review).toMatchObject({ verdict: "good", verdictT: 100 });
    s.record({ v: 1, type: "review", pageId: "pg_b", saved: { version: 1, t: 120 } });
    const again = new SessionStore(dir).get(s.id)!;
    expect(at(again, "pg_b").review).toEqual({ setId: "set_1", n: 2, verdict: "good", verdictT: 100, saved: { version: 1, t: 120 } });
  });

  it("is not something a client can bring with a page, and a copy starts without it", () => {
    const { s } = design();
    send(s, { type: "review.verdict", pageId: "pg_a", verdict: "good", t: 100 });
    send(s, { type: "page.duplicate", pageId: "pg_a", newId: "pg_copy" });
    send(s, { type: "page.add", page: page("pg_mine", 7) });
    expect(at(s, "pg_copy").review).toBeUndefined();
    expect(at(s, "pg_mine").review).toBeUndefined();
  });
});
