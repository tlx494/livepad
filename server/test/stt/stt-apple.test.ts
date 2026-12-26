import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { AppleStt, parseSidecarLine } from "../../src/providers/stt-apple.js";
import type { SttSegment } from "../../src/providers/types.js";

const here = dirname(fileURLToPath(import.meta.url));
const fake = join(here, "fake-sidecar.mjs");
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "livepad-d-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function collect() {
  const partials: SttSegment[] = [];
  const finals: SttSegment[] = [];
  const errors: unknown[] = [];
  let readyCount = 0;
  return {
    partials,
    finals,
    errors,
    get ready() {
      return readyCount;
    },
    cb: {
      onPartial: (s: SttSegment) => partials.push(s),
      onFinal: (s: SttSegment) => finals.push(s),
      onError: (e: unknown) => errors.push(e),
      onReady: () => readyCount++,
    },
  };
}

const ms100 = () => new Int16Array(1600);

function make(env: Record<string, string>, extra: Partial<ConstructorParameters<typeof AppleStt>[0]> = {}) {
  return new AppleStt({ command: [process.execPath, fake], env: { ...process.env, ...env }, log: () => {}, ...extra });
}

describe("parseSidecarLine", () => {
  it("parses each line type", () => {
    expect(parseSidecarLine('{"type":"ready"}')).toEqual({ type: "ready" });
    expect(parseSidecarLine('{"type":"partial","text":"a b"}')).toEqual({ type: "partial", text: "a b" });
    expect(parseSidecarLine('{"type":"final","text":"a","words":[{"w":"a","t0":1,"t1":2}]}')).toEqual({
      type: "final",
      text: "a",
      words: [{ w: "a", t0: 1, t1: 2 }],
    });
    expect(parseSidecarLine('{"type":"error","text":"x"}')).toEqual({ type: "error", text: "x" });
  });
  it("rejects junk and malformed words", () => {
    expect(parseSidecarLine("")).toBeNull();
    expect(parseSidecarLine("not json")).toBeNull();
    expect(parseSidecarLine('{"type":"final","text":"a","words":[{"w":"a"}]}')).toBeNull();
    expect(parseSidecarLine('{"type":"wat"}')).toBeNull();
  });
});

describe("AppleStt with a fake sidecar", () => {
  it("passes locale, module, endpoint and hints as arguments", async () => {
    const f = join(tmp(), "args.json");
    const stt = make({ FAKE_ARGS_FILE: f }, { locale: "en-AU", module: "dictation", endpointMs: 600 });
    const c = collect();
    const s = stt.start(c.cb, { hints: ["Reedmen", "Meg Berry"] });
    await s.end();
    expect(JSON.parse(readFileSync(f, "utf8"))).toEqual([
      "--locale", "en-AU", "--module", "dictation", "--endpoint-ms", "600", "--pad-ms", "300", "--hints", "Reedmen,Meg Berry",
    ]);
  });

  it("reports ready, partials with one id, then a final with that id and word times", async () => {
    const stt = make({});
    const c = collect();
    const s = stt.start(c.cb);
    expect(s.ready).toBe(false);
    s.write(ms100());
    s.write(ms100());
    await new Promise((r) => setTimeout(r, 300));
    expect(c.ready).toBe(1);
    expect(s.ready).toBe(true);
    await s.end();
    expect(c.partials.map((p) => p.text)).toEqual(["make the", "make the reedmen"]);
    expect(new Set(c.partials.map((p) => p.id)).size).toBe(1);
    expect(c.partials.every((p) => !p.final && p.words.length === 0)).toBe(true);
    expect(c.finals).toHaveLength(1);
    expect(c.finals[0]!.id).toBe(c.partials[0]!.id);
    expect(c.finals[0]!.final).toBe(true);
    expect(c.finals[0]!.words[2]).toEqual({ w: "Reedmen", t0: 260, t1: 600 });
    expect(c.errors).toEqual([]);
  });

  it("applies the glossary to partials and finals when hints are given", async () => {
    const c = collect();
    const s = make({}).start(c.cb, { hints: ["Reedmen"] });
    s.write(ms100());
    s.write(ms100());
    await s.end();
    expect(c.partials.at(-1)!.text).toBe("make the Reedmen");
  });

  it("buffers audio written before the sidecar is ready", async () => {
    const stt = make({ FAKE_MODE: "slow", FAKE_READY_MS: "300" });
    const c = collect();
    const s = stt.start(c.cb);
    for (let i = 0; i < 5; i++) s.write(ms100());
    await s.end();
    expect(c.finals[0]!.words[3]!.t1).toBe(700);
    expect(c.partials.length).toBe(2);
  });

  it("restarts after a crash and shifts later word times by the audio already sent", async () => {
    const flag = join(tmp(), "crashed");
    const stt = make({ FAKE_MODE: "crash", FAKE_FLAG: flag }, { replayMs: 0, restartDelayMs: 10 });
    const c = collect();
    const s = stt.start(c.cb);
    for (let i = 0; i < 3; i++) s.write(ms100()); // 300 ms: crashes after 200 ms
    await new Promise((r) => setTimeout(r, 400));
    expect(existsSync(flag)).toBe(true);
    for (let i = 0; i < 3; i++) s.write(ms100());
    await s.end();
    expect(c.ready).toBe(2);
    // the second process started at stream offset 200 ms or later
    const first = c.finals.at(-1)!.words[0]!;
    expect(first.t0).toBeGreaterThanOrEqual(300);
    expect(c.errors).toEqual([]);
  });

  it("drops replayed words that were already final before a crash", async () => {
    const flag = join(tmp(), "crashed");
    const stt = make({ FAKE_MODE: "crash", FAKE_FLAG: flag }, { replayMs: 5000, restartDelayMs: 10 });
    const c = collect();
    const s = stt.start(c.cb);
    for (let i = 0; i < 4; i++) s.write(ms100());
    await new Promise((r) => setTimeout(r, 400));
    for (let i = 0; i < 2; i++) s.write(ms100());
    await s.end();
    // replay from 0: times are not shifted; "make the" was final before the crash
    expect(c.finals[0]!.text).toBe("make the");
    expect(c.finals.at(-1)!.words[0]).toEqual({ w: "Reedmen", t0: 260, t1: 600 });
    expect(c.finals.at(-1)!.text).toBe("Reedmen taller");
  });

  it("gives up after too many crashes and reports an error", async () => {
    const stt = make({ FAKE_MODE: "crash" }, { maxRestarts: 2, restartDelayMs: 10, replayMs: 0 });
    const c = collect();
    const s = stt.start(c.cb);
    for (let i = 0; i < 20; i++) {
      s.write(ms100());
      s.write(ms100());
      s.write(ms100());
      s.write(ms100());
      await new Promise((r) => setTimeout(r, 60));
    }
    await s.end();
    expect(c.errors.length).toBeGreaterThan(0);
    expect(c.ready).toBe(3);
    expect(stt.available).toBe(false);
  });

  it("reports an error line from the sidecar", async () => {
    const stt = make({ FAKE_MODE: "error" }, { maxRestarts: 0 });
    const c = collect();
    const s = stt.start(c.cb);
    await s.end();
    expect(String(c.errors[0])).toMatch(/not supported/);
  });
});
