import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseClientMessage, parseSessionState } from "../src/validate.js";
import { IMPORT_SESSION_ID } from "../src/protocol.js";

const dir = join(import.meta.dirname, "..", "fixtures");
const load = (f: string): Record<string, unknown> => JSON.parse(readFileSync(join(dir, f), "utf8")) as Record<string, unknown>;

describe("session.import (round 2, P)", () => {
  const base = load("c2s-session.import.json");
  const withSession = (patch: Record<string, unknown>) => ({ ...base, session: { ...(base.session as object), ...patch } });

  it("the fixture parses and keeps every field", () => {
    const r = parseClientMessage(base);
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    if (r.ok) expect(r.value).toEqual(base);
  });

  it("client-made session ids look like ses_ plus 6 to 32 lowercase letters or digits", () => {
    expect(IMPORT_SESSION_ID.test("ses_ab12cd34ef56")).toBe(true);
    expect(IMPORT_SESSION_ID.test("ses_AB12")).toBe(false);
    expect(IMPORT_SESSION_ID.test("../etc")).toBe(false);
    const r = parseClientMessage(withSession({ id: "ses_../x" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("session.id");
  });

  it("needs at least one page", () => {
    const r = parseClientMessage(withSession({ pages: [], strokes: [] }));
    expect(r.ok).toBe(false);
  });

  it("currentPageId must be one of the pages", () => {
    const r = parseClientMessage(withSession({ currentPageId: "pg_nowhere" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("currentPageId");
  });

  it("a stroke on a page that is not imported is refused", () => {
    const s = base.session as { strokes: Record<string, unknown>[] };
    const r = parseClientMessage(withSession({ strokes: [{ ...s.strokes[0], pageId: "pg_other" }] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("pageId");
  });

  it("transcript lines are optional and only finished ones come in (round 4)", () => {
    const s = { ...(base.session as Record<string, unknown>) };
    const segments = s.segments as Record<string, unknown>[];
    delete s.segments;
    const without = parseClientMessage({ ...base, session: s });
    expect(without.ok && without.value.type === "session.import" && "segments" in without.value.session).toBe(false);
    const r = parseClientMessage(withSession({ segments: [{ ...segments[0], final: false }] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("segments[0].final");
    const add = load("c2s-transcript.add.json");
    const partial = parseClientMessage({ ...add, segment: { ...(add.segment as object), final: false } });
    expect(partial.ok).toBe(false);
  });

  it("state may say speech-to-text is unavailable on this computer", () => {
    const st = load("state-full.json");
    expect(st.speechAvailable).toBe(false);
    const r = parseSessionState(st);
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    if (r.ok) expect(r.value.speechAvailable).toBe(false);
  });

  it("state may say whether a Claude Code session is connected (round 8)", () => {
    const r = parseSessionState(load("state-full.json"));
    expect(r.ok && r.value.agentConnected).toBe(true);
    const old = parseSessionState(load("state-minimal.json"));
    expect(old.ok && "agentConnected" in old.value).toBe(false);
  });

  it("state may say whether the pictures come from a GPU of its own (round 8)", () => {
    const r = parseSessionState(load("state-full.json"));
    expect(r.ok && r.value.ownGpu).toBe(true);
    const old = parseSessionState(load("state-minimal.json"));
    expect(old.ok && "ownGpu" in old.value).toBe(false);
  });
});
