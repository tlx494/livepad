import { describe, expect, it } from "vitest";
import type { ClientMessage, Segment, ServerMessage } from "../../../shared/src/protocol.js";
import type { CleanupModel, CleanupReply } from "../../src/providers/cleanup-haiku.js";
import { CLEANER_DEFAULTS, TranscriptCleaner, type CleanerOptions } from "../../src/speech/cleaner.js";
import type { CleanupRequest, LineChange } from "../../src/speech/cleanup.js";
import { SessionStore } from "../../src/session/store.js";
import { said } from "../helpers.js";
import { tempDir } from "../tmp.js";

function open() {
  const store = new SessionStore(tempDir("livepad-clean-"));
  const s = store.create({ title: "Test", project: "market-day" });
  const out: ServerMessage[] = [];
  s.on("broadcast", (msg: ServerMessage) => out.push(msg));
  return { s, out };
}

/** A stub model: answers with `edits(req)` after `delayMs`. */
function stub(changes: (req: CleanupRequest) => LineChange[], delayMs = 5, fail = false): CleanupModel & { calls: CleanupRequest[] } {
  const calls: CleanupRequest[] = [];
  return {
    name: "stub",
    calls,
    clean: (req, signal) =>
      new Promise<CleanupReply>((resolve, reject) => {
        calls.push(req);
        const t = setTimeout(() => (fail ? reject(new Error("boom")) : resolve({ changes: changes(req), costAud: 0.001, usage: { inputTokens: 1, outputTokens: 1 } })), delayMs);
        signal.addEventListener("abort", () => clearTimeout(t));
      }),
  };
}

const opts = (over: Partial<CleanerOptions> = {}): CleanerOptions => ({
  ...CLEANER_DEFAULTS,
  enabled: () => true,
  context: () => ({ terms: ["Reedmen"], names: [] }),
  prefilter: false,
  ...over,
});

/** Record a raw final the way the engine does, then clean it. */
function final(s: ReturnType<typeof open>["s"], seg: Segment) {
  s.record({ v: 1, type: "transcript.final", segment: seg });
  return seg;
}

describe("TranscriptCleaner", () => {
  it("replaces the raw final with the cleaned text, raw words kept underneath", async () => {
    const { s, out } = open();
    const model = stub(() => [{ line: "L1", text: "Ableton Link" }]);
    const c = new TranscriptCleaner(model, opts());
    const seg = final(s, said("seg1", "Ableton Live, sorry, Ableton Link", 1000));
    const r = await c.clean(s, seg);
    expect(r.status).toBe("cleaned");
    const now = s.state.segments.find((x) => x.id === "seg1")!;
    expect(now.text).toBe("Ableton Link");
    expect(now.words.map((w) => w.w)).toEqual(["Ableton", "Live,", "sorry,", "Ableton", "Link"]);
    expect(now.edited).toBeUndefined();
    // two finals on the wire for the same id: raw first, then cleaned
    const finals = out.filter((m) => m.type === "transcript.final").map((m) => (m as { segment: Segment }).segment.text);
    expect(finals).toEqual(["Ableton Live, sorry, Ableton Link", "Ableton Link"]);
  });

  it("sends the project terms and the earlier line as context, and revises the earlier line", async () => {
    const { s } = open();
    const model = stub((req) => (req.context.length ? [{ line: "L1", text: "" }, { line: "L2", text: "Ableton Link" }] : []));
    const c = new TranscriptCleaner(model, opts());
    await c.clean(s, final(s, said("a", "Ableton Live,", 1000)));
    await c.clean(s, final(s, said("b", "sorry, Ableton Link", 2200)));
    expect(model.calls[1]!.context.map((l) => l.words.join(" "))).toEqual(["Ableton Live,"]);
    expect(model.calls[1]!.terms).toEqual(["Reedmen"]);
    expect(model.calls[1]!.project).toBe("market-day");
    const a = s.state.segments.find((x) => x.id === "a")!;
    expect(a.text).toBe("");
    expect(a.edited).toBe(true); // out of use, hidden by every client
    expect(s.state.segments.find((x) => x.id === "b")!.text).toBe("Ableton Link");
  });

  it("sends an earlier line as said, even after it was cleaned", async () => {
    const { s } = open();
    const model = stub((req) => (req.context.length ? [] : [{ line: "L1", text: "Could the Gardener?" }]));
    const c = new TranscriptCleaner(model, opts());
    await c.clean(s, final(s, said("a", "Could the Gardener, no wait?", 1000)));
    expect(s.state.segments[0]!.text).toBe("Could the Gardener?");
    await c.clean(s, final(s, said("b", "The Juggling Woman on the bench.", 2600)));
    expect(model.calls[1]!.context[0]!.words.join(" ")).toBe("Could the Gardener, no wait?");
  });

  it("leaves old lines out of the context", async () => {
    const { s } = open();
    const model = stub(() => []);
    const c = new TranscriptCleaner(model, opts());
    await c.clean(s, final(s, said("a", "draw a dog", 1000)));
    await c.clean(s, final(s, said("b", "make it blue", 30000)));
    expect(model.calls[1]!.context).toEqual([]);
  });

  it("keeps the raw final when the model takes longer than the timeout", async () => {
    const { s } = open();
    const c = new TranscriptCleaner(stub(() => [{ line: "L1", text: "make it red" }], 200), opts({ timeoutMs: 50 }));
    const seg = final(s, said("seg1", "um make it red", 1000));
    const r = await c.clean(s, seg);
    expect(r.status).toBe("timeout");
    expect(r.ms).toBeLessThan(150);
    expect(s.state.segments[0]!.text).toBe("um make it red");
  });

  it("keeps the raw final when the model fails", async () => {
    const { s } = open();
    const logs: string[] = [];
    const c = new TranscriptCleaner(stub(() => [], 5, true), opts({ log: (m) => logs.push(m) }));
    const r = await c.clean(s, final(s, said("seg1", "um make it red", 1000)));
    expect(r.status).toBe("failed");
    expect(s.state.segments[0]!.text).toBe("um make it red");
    expect(logs[0]).toMatch(/boom/);
  });

  it("an edit made before cleanup lands wins", async () => {
    const { s } = open();
    const c = new TranscriptCleaner(stub(() => [{ line: "L1", text: "make it red" }], 40), opts());
    const seg = final(s, said("seg1", "um make it red", 1000));
    const p = c.clean(s, seg);
    await new Promise((r) => setTimeout(r, 10)); // the model is answering
    s.handle({ v: 1, type: "transcript.edit", segmentId: "seg1", text: "um make it green" } as ClientMessage, "phone");
    const r = await p;
    expect(r.status).toBe("unchanged");
    expect(r.keptEdits).toEqual(["seg1"]);
    expect(s.state.segments[0]!.text).toBe("um make it green");
  });

  it("an edit made before the call starts also wins", async () => {
    const { s } = open();
    const model = stub(() => [{ line: "L1", text: "make it red" }]);
    const c = new TranscriptCleaner(model, opts());
    const p = c.clean(s, final(s, said("seg1", "um make it red", 1000)));
    s.handle({ v: 1, type: "transcript.edit", segmentId: "seg1", text: "um make it green" } as ClientMessage, "phone");
    expect((await p).status).toBe("skipped");
    expect(model.calls).toHaveLength(0);
    expect(s.state.segments[0]!.text).toBe("um make it green");
  });

  it("never cleans an edited segment, a typed note, or with the setting off", async () => {
    const { s } = open();
    const model = stub(() => [{ line: "L1", text: "make it red" }]);
    const c = new TranscriptCleaner(model, opts());
    const edited = final(s, { ...said("e", "um red", 1000), edited: true });
    expect((await c.clean(s, edited)).status).toBe("skipped");
    const typed = final(s, { ...said("t", "um blue", 2000), src: "typed" });
    expect((await c.clean(s, typed)).status).toBe("skipped");
    const off = new TranscriptCleaner(model, opts({ enabled: () => false }));
    expect((await off.clean(s, final(s, said("o", "um green", 3000)))).status).toBe("off");
    expect(model.calls).toHaveLength(0);
  });

  it("an edited earlier line is not editable context", async () => {
    const { s } = open();
    const model = stub(() => []);
    const c = new TranscriptCleaner(model, opts());
    final(s, said("a", "Ableton Live,", 1000));
    s.handle({ v: 1, type: "transcript.edit", segmentId: "a", text: "Ableton Live" } as ClientMessage, "phone");
    await c.clean(s, final(s, said("b", "sorry, Ableton Link", 2200)));
    expect(model.calls[0]!.context).toEqual([]);
  });

  it("an edit of a cleaned line aligns to the cleaned words", async () => {
    const { s } = open();
    const c = new TranscriptCleaner(stub(() => [{ line: "L1", text: "Ableton Link" }]), opts());
    const seg = final(s, said("seg1", "Ableton Live, sorry, Ableton Link", 1000));
    await c.clean(s, seg);
    s.handle({ v: 1, type: "transcript.edit", segmentId: "seg1", text: "Ableton Link two" } as ClientMessage, "phone");
    const now = s.state.segments[0]!;
    expect(now.words.map((w) => w.w)).toEqual(["Ableton", "Link", "two"]);
    expect(now.words[0]!.t0).toBe(seg.words[3]!.t0); // the kept "Ableton", not the taken-back one
  });

  it("runs one call at a time per session", async () => {
    const { s } = open();
    let inFlight = 0;
    let most = 0;
    const model: CleanupModel = {
      name: "count",
      clean: async () => {
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((r) => setTimeout(r, 20));
        inFlight--;
        return { changes: [], costAud: 0, usage: { inputTokens: 0, outputTokens: 0 } };
      },
    };
    const c = new TranscriptCleaner(model, opts());
    await Promise.all([c.clean(s, final(s, said("a", "one", 1000))), c.clean(s, final(s, said("b", "two", 1500)))]);
    expect(most).toBe(1);
  });

  it("with the prefilter on, a plain line needs no call", async () => {
    const { s } = open();
    const model = stub(() => []);
    const c = new TranscriptCleaner(model, opts({ prefilter: true }));
    expect((await c.clean(s, final(s, said("a", "make the whole thing darker", 1000)))).status).toBe("plain");
    expect((await c.clean(s, final(s, said("b", "um make it red", 3000)))).status).toBe("unchanged");
    expect(model.calls).toHaveLength(1);
  });

  it("charges each call's cost", async () => {
    const { s } = open();
    let total = 0;
    const c = new TranscriptCleaner(stub(() => []), opts({ charge: (_s, aud) => (total += aud) }));
    await c.clean(s, final(s, said("a", "make it red", 1000)));
    expect(total).toBeCloseTo(0.001);
  });
});
