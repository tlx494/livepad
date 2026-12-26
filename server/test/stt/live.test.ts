// Opt-in: runs the real Apple sidecar on speech rendered by `say -o` (to a file,
// never played). LIVEPAD_LIVE=1 npx vitest run test/stt/live.test.ts
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { AppleStt } from "../../src/providers/stt-apple.js";
import type { SttSegment } from "../../src/providers/types.js";

const live = process.env.LIVEPAD_LIVE === "1";
const bin = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "stt", "apple", ".build", "release", "livepad-stt");
const dir = mkdtempSync(join(tmpdir(), "livepad-live-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe.skipIf(!live)("Apple sidecar, live", () => {
  async function run(module: "speech" | "dictation", endpointMs: number) {
    const stt = new AppleStt({ command: [bin], locale: "en-AU", module, endpointMs, log: () => {} });
    const partials: SttSegment[] = [];
    const finals: SttSegment[] = [];
    const s = stt.start({ onPartial: (p) => partials.push(p), onFinal: (f) => finals.push(f) }, { hints: ["Reedmen", "Meg Berry"] });
    for (let i = 0; i < pcm.length; i += 1600) {
      s.write(pcm.subarray(i, i + 1600));
      await new Promise((r) => setTimeout(r, 100));
    }
    s.write(new Int16Array(16000)); // a second of silence
    await new Promise((r) => setTimeout(r, 1000));
    await s.end();
    return { partials, finals, text: finals.map((f) => f.text).join(" "), words: finals.flatMap((f) => f.words) };
  }

  let pcm = new Int16Array(0);
  it("renders the test phrase", () => {
    expect(existsSync(bin)).toBe(true);
    execFileSync("say", ["-v", "Karen", "-o", join(dir, "a.aiff"), "Meg Berry should make the Reedmen taller."]);
    execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", join(dir, "a.aiff"), join(dir, "a.wav")]);
    const wav = readFileSync(join(dir, "a.wav"));
    const data = wav.indexOf("data");
    pcm = new Int16Array(wav.buffer.slice(wav.byteOffset + data + 8));
  });

  it("speech module (the configured one): partials, final text and word times", async () => {
    const r = await run("speech", 0);
    expect(r.partials.length).toBeGreaterThan(0);
    expect(r.text).toMatch(/Meg Berry/);
    expect(r.text.toLowerCase()).toMatch(/should make the/);
    expect(r.words[0]!.t0).toBeLessThan(1000);
    expect(r.words.every((w) => w.t1 >= w.t0)).toBe(true);
  }, 30000);

  it("dictation module with hints and endpointer gets the glossary name", async () => {
    const r = await run("dictation", 500);
    expect(r.text).toMatch(/Reedmen/);
  }, 30000);
});
