// Protocol v1.1 additions: validation edges and reducer behaviour.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyServerMessage, findOption } from "../src/reduce.js";
import { newSessionState, trimRounds, type ServerMessage, type SessionState, type Stroke } from "../src/protocol.js";
import { parseClientMessage, parseServerMessage, parseServerSettings, parseSessionSummaries } from "../src/validate.js";

const fixture = (f: string) => JSON.parse(readFileSync(join(import.meta.dirname, "..", "fixtures", f), "utf8"));
const op = (o: object, rev = 1): ServerMessage => ({ v: 1, type: "op", op: { v: 1, ...o } as never, rev, by: "c" });
const stroke = (id: string, pageId = "pg_1"): Stroke => ({ id, pageId, tool: "pen", color: "#000000", width: 2, points: [{ x: 1, y: 1, p: 0.5, t: 1 }] });

function threePages(): SessionState {
  let s = newSessionState("ses", "Test", { id: "pg_1", aspect: 0.75 });
  s = applyServerMessage(s, op({ type: "page.add", page: { id: "pg_2", aspect: 1 } }));
  s = applyServerMessage(s, op({ type: "page.add", page: { id: "pg_3", aspect: 1 } }));
  s = applyServerMessage(s, op({ type: "stroke.add", stroke: stroke("a", "pg_1") }));
  s = applyServerMessage(s, op({ type: "stroke.add", stroke: stroke("b", "pg_2") }));
  return s;
}

describe("decoders ignore what they do not know", () => {
  it("an invented field is dropped, the message still parses", () => {
    const raw = { ...fixture("c2s-presence.json"), futureField: { x: 1 } };
    const r = parseClientMessage(raw);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toEqual(fixture("c2s-presence.json"));
    const s = parseServerMessage({ ...fixture("s2c-settings.json"), extra: 1 });
    expect(s.ok).toBe(true);
  });
  it("an invented type is refused (the caller ignores and logs it)", () => {
    expect(parseServerMessage({ v: 1, type: "future.thing", x: 1 }).ok).toBe(false);
    expect(parseClientMessage({ v: 1, type: "future.thing", x: 1 }).ok).toBe(false);
  });
});

describe("v1.1 validation", () => {
  it("stroke.progress over 2000 points is rejected", () => {
    const base = fixture("c2s-stroke.progress.json");
    const many = Array.from({ length: 2001 }, (_, i) => ({ x: i, y: i, p: 0.5, t: i }));
    const r = parseClientMessage({ ...base, points: many });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("2000");
    expect(parseClientMessage({ ...base, points: many.slice(0, 2000) }).ok).toBe(true);
  });
  it("settings: options must be 2, 3 or 4", () => {
    const s = fixture("s2c-settings.json").settings;
    expect(parseServerSettings(s).ok).toBe(true);
    expect(parseServerSettings({ ...s, options: 5 }).ok).toBe(false);
  });
  it("settings: speechCleanup is an optional boolean (round 3 C)", () => {
    const s = fixture("s2c-settings.json").settings;
    expect(parseServerSettings(s).ok).toBe(true);
    const off = parseServerSettings({ ...s, speechCleanup: false });
    expect(off.ok && off.value.speechCleanup).toBe(false);
    expect(parseServerSettings({ ...s, speechCleanup: "no" }).ok).toBe(false);
  });
  it("session summaries parse", () => {
    const r = parseSessionSummaries([{ id: "ses_1", title: "A", changedAt: 2, createdAt: 1, pageCount: 2, thumb: "/api/sessions/ses_1/pages/pg_1/thumb.jpg" }]);
    expect(r.ok).toBe(true);
  });
  it("op carries the new op types; presence is not an op", () => {
    expect(parseServerMessage(fixture("s2c-op-page.delete.json")).ok).toBe(true);
    expect(parseServerMessage({ v: 1, type: "op", op: { v: 1, type: "presence", active: true }, rev: 1, by: "c" }).ok).toBe(false);
  });
});

describe("v1.1 reducer", () => {
  it("page.rename sets and clears the title", () => {
    let s = threePages();
    s = applyServerMessage(s, op({ type: "page.rename", pageId: "pg_2", title: "Front" }));
    expect(s.pages[1]!.title).toBe("Front");
    s = applyServerMessage(s, op({ type: "page.rename", pageId: "pg_2", title: "" }));
    expect(s.pages[1]!.title).toBeUndefined();
  });

  it("page.delete of a middle page drops its strokes; current page stays", () => {
    let s = threePages();
    s = applyServerMessage(s, op({ type: "page.delete", pageId: "pg_2" }));
    expect(s.pages.map((p) => p.id)).toEqual(["pg_1", "pg_3"]);
    expect(s.strokes.map((x) => x.id)).toEqual(["a"]);
    expect(s.currentPageId).toBe("pg_1");
  });

  it("page.delete of the current page moves to the nearest page", () => {
    let s = threePages();
    s = applyServerMessage(s, op({ type: "page.select", pageId: "pg_3" }));
    s = applyServerMessage(s, op({ type: "page.delete", pageId: "pg_3" }));
    expect(s.currentPageId).toBe("pg_2");
    s = applyServerMessage(s, op({ type: "page.select", pageId: "pg_1" }));
    s = applyServerMessage(s, op({ type: "page.delete", pageId: "pg_1" }));
    expect(s.currentPageId).toBe("pg_2");
  });

  it("page.delete never removes the last page", () => {
    let s = newSessionState("ses", "Test", { id: "pg_1", aspect: 0.75 });
    s = applyServerMessage(s, op({ type: "page.delete", pageId: "pg_1" }));
    expect(s.pages).toHaveLength(1);
  });

  it("rounds of a deleted page are kept in state but not sent", () => {
    let s = threePages();
    s = applyServerMessage(s, { v: 1, type: "round.started", round: { id: "r1", pageId: "pg_2", mode: "live", t: 1, options: [] } });
    s = applyServerMessage(s, op({ type: "page.delete", pageId: "pg_2" }));
    expect(s.rounds).toHaveLength(1);
    expect(trimRounds(s)).toHaveLength(0);
  });

  it("session.update renames, moves and clears the project; empty title ignored", () => {
    let s = threePages();
    s = applyServerMessage(s, op({ type: "session.update", title: "Arm", project: "website" }));
    expect([s.title, s.project]).toEqual(["Arm", "website"]);
    s = applyServerMessage(s, op({ type: "session.update", title: "  ", project: "" }));
    expect(s.title).toBe("Arm");
    expect(s.project).toBeUndefined();
  });

  it("selection.remove drops a selection", () => {
    let s = threePages();
    s = applyServerMessage(s, op({ type: "selection.add", selection: { id: "l1", pageId: "pg_1", polygon: [], t0: 1, t1: 2 } }));
    s = applyServerMessage(s, op({ type: "selection.remove", id: "l1" }));
    expect(s.selections).toEqual([]);
  });

  it("empty transcript.edit empties the segment", () => {
    let s = threePages();
    s = applyServerMessage(s, { v: 1, type: "transcript.final", segment: { id: "g", text: "hi there", words: [{ w: "hi", t0: 1, t1: 2 }], final: true, t0: 1, t1: 2 } });
    s = applyServerMessage(s, op({ type: "transcript.edit", segmentId: "g", text: "" }));
    expect(s.segments[0]).toMatchObject({ text: "", words: [], edited: true });
  });

  it("option.pick fills underlay.image; same option with new opacity changes opacity only", () => {
    let s = threePages();
    s = applyServerMessage(s, { v: 1, type: "round.started", round: { id: "r1", pageId: "pg_1", mode: "live", t: 1, options: [{ id: "o1", roundId: "r1", slot: 0, status: "ready", image: "gens/r1/o1.png", source: "gen" }] } });
    s = applyServerMessage(s, op({ type: "option.pick", optionId: "o1" }));
    expect(s.pages[0]!.underlay).toEqual({ optionId: "o1", opacity: 1, image: "gens/r1/o1.png" });
    s = applyServerMessage(s, op({ type: "option.pick", optionId: "o1", opacity: 0.8 }));
    expect(s.pages[0]!.underlay).toEqual({ optionId: "o1", opacity: 0.8, image: "gens/r1/o1.png" });
    // a pick from history the client does not hold: image comes from the op
    s = applyServerMessage(s, op({ type: "option.pick", optionId: "old", image: "gens/r0/old.png" }));
    expect(s.pages[0]!.underlay).toEqual({ optionId: "old", opacity: 1, image: "gens/r0/old.png" });
    expect(findOption(s, "o1")?.image).toBe("gens/r1/o1.png");
  });

  it("gpu etaMs and settings land in state; stroke.progress changes nothing", () => {
    let s = threePages();
    s = applyServerMessage(s, fixture("s2c-gpu-eta.json"));
    expect(s.gpuEtaMs).toBe(32000);
    s = applyServerMessage(s, { v: 1, type: "gpu", state: "ready" });
    expect(s.gpuEtaMs).toBeUndefined();
    s = applyServerMessage(s, fixture("s2c-settings.json"));
    expect(s.settings?.options).toBe(4);
    const before = JSON.stringify(s);
    s = applyServerMessage(s, fixture("s2c-stroke.progress.json"));
    expect(JSON.stringify(s)).toBe(before);
  });
});
