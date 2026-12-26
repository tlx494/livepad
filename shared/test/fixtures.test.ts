import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseClientMessage, parseServerMessage, parseSessionState, parseSyncPush } from "../src/validate.js";
import { decodeAudioFrame, encodeAudioFrame } from "../src/audio.js";
import type { ClientMessageType, ServerMessageType } from "../src/protocol.js";

const dir = join(import.meta.dirname, "..", "fixtures");
const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
const load = (f: string): unknown => JSON.parse(readFileSync(join(dir, f), "utf8"));

const CLIENT_TYPES: ClientMessageType[] = [
  "hello", "session.import", "ping", "stroke.add", "stroke.erase", "undo", "redo", "page.add", "page.select",
  "selection.add", "transcript.edit", "transcript.add", "note.add", "option.pick", "option.refine", "option.more", "send", "budget.extend", "live.set", "mic.state",
  "page.rename", "page.delete", "session.update", "selection.remove", "stroke.progress", "presence",
  "steer.set", "steer.lock", "steer.reset", "steer.use", "steer.remove", "steer.custom", "image.add", "image.update", "image.remove",
  "layer.show", "layer.merge", "layer.delete", "layer.restore", "page.restore", "page.move", "page.duplicate", "review.verdict",
];
const SERVER_TYPES: ServerMessageType[] = [
  "state", "clock", "pong", "op", "transcript.partial", "transcript.final", "round.started",
  "option.ready", "option.failed", "intents", "budget", "notice", "ref.pushed", "gpu", "claude", "stroke.progress", "settings",
  "steer", "session.closed", "session.follow", "mic.off", "token", "review", "review.open",
];

describe("fixtures", () => {
  it("every file has a known prefix", () => {
    for (const f of files) expect(f).toMatch(/^(c2s|s2c|state|audio|look|sync|trash)-/);
  });

  for (const f of files.filter((x) => x.startsWith("c2s-"))) {
    it(`${f} parses as a client message without losing fields`, () => {
      const raw = load(f);
      const r = parseClientMessage(raw);
      expect(r.ok, r.ok ? "" : r.error).toBe(true);
      if (r.ok) expect(r.value).toEqual(raw);
    });
  }
  for (const f of files.filter((x) => x.startsWith("s2c-"))) {
    it(`${f} parses as a server message without losing fields`, () => {
      const raw = load(f);
      const r = parseServerMessage(raw);
      expect(r.ok, r.ok ? "" : r.error).toBe(true);
      if (r.ok) expect(r.value).toEqual(raw);
    });
  }
  for (const f of files.filter((x) => x.startsWith("state-"))) {
    it(`${f} parses as SessionState`, () => {
      const raw = load(f);
      const r = parseSessionState(raw);
      expect(r.ok, r.ok ? "" : r.error).toBe(true);
      if (r.ok) expect(r.value).toEqual(raw);
    });
  }

  it("sync-push.json parses without losing fields", () => {
    const raw = load("sync-push.json");
    const r = parseSyncPush(raw);
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    if (r.ok) expect(r.value).toEqual(raw);
  });

  it("cover every client message type", () => {
    const seen = new Set(files.filter((f) => f.startsWith("c2s-")).map((f) => (load(f) as { type: string }).type));
    expect([...seen].sort()).toEqual([...CLIENT_TYPES].sort());
  });
  it("cover every server message type", () => {
    const seen = new Set(files.filter((f) => f.startsWith("s2c-")).map((f) => (load(f) as { type: string }).type));
    expect([...seen].sort()).toEqual([...SERVER_TYPES].sort());
  });

  it("audio-frame hex matches the codec both ways", () => {
    const a = load("audio-frame.json") as { t: number; seq: number; pcm: number[]; hex: string };
    const enc = encodeAudioFrame(a.t, a.seq, Int16Array.from(a.pcm));
    expect(Buffer.from(enc).toString("hex")).toBe(a.hex);
    const dec = decodeAudioFrame(new Uint8Array(Buffer.from(a.hex, "hex")));
    expect(dec).not.toBeNull();
    expect(dec!.t).toBe(a.t);
    expect(dec!.seq).toBe(a.seq);
    expect([...dec!.pcm]).toEqual(a.pcm);
  });
});

describe("validation rejects bad input", () => {
  it.each([
    [{ v: 2, type: "ping", clientMono: 1 }, "msg.v"],
    [{ v: 1, type: "nope" }, "unknown type"],
    [{ v: 1, type: "ping" }, "msg.clientMono"],
    [{ v: 1, type: "stroke.add", stroke: { id: "a", pageId: "p", tool: "pen", color: "red", width: 1, points: [] } }, "color"],
    [{ v: 1, type: "stroke.add", stroke: { id: "a", pageId: "p", tool: "brush", color: "#000000", width: 1, points: [] } }, "tool"],
    [{ v: 1, type: "page.add", page: { id: "p", aspect: 0 } }, "aspect"],
    ["just a string", "expected object"],
  ])("%j", (input, err) => {
    const r = parseClientMessage(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(err);
  });

  it("rejects an op whose inner type is not an op", () => {
    const r = parseServerMessage({ v: 1, type: "op", op: { v: 1, type: "undo", clientId: "c" }, rev: 1, by: "c" });
    expect(r.ok).toBe(false);
  });

  it("rejects a malformed audio frame", () => {
    expect(decodeAudioFrame(new Uint8Array(10))).toBeNull();
    const bad = encodeAudioFrame(1, 1, new Int16Array(2));
    bad[0] = 0x58;
    expect(decodeAudioFrame(bad)).toBeNull();
  });
});
