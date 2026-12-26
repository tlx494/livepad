// Opt-in, costs under a cent: the parts only the real service can prove.
//   LIVEPAD_DEEPGRAM_LIVE=1 npx vitest run test/speech/deepgram.live.test.ts
// Speech is rendered by `say -o` to a file, never played. The key is read in place.
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadPcm } from "../../../tools/stt-bench/audio.js";
import { defaultConfig } from "../../src/config.js";
import type { SttContext, SttSegment } from "../../src/providers/types.js";
import { readDeepgramKey } from "../../src/speech/cloud-stt.js";
import { DeepgramStream, type DeepgramOptions, type Trouble } from "../../src/speech/deepgram.js";
import { tempDir } from "../tmp.js";

const live = process.env.LIVEPAD_DEEPGRAM_LIVE === "1" && process.platform === "darwin";
const dir = tempDir("livepad-dgl-");

function say(name: string, text: string): Int16Array {
  const f = join(dir, `${name}.aiff`);
  execFileSync("say", ["-v", "Karen", "-o", f, text]);
  return loadPcm(f);
}

function open(over: Partial<DeepgramOptions> = {}, live?: () => SttContext) {
  const cfg = defaultConfig();
  const finals: SttSegment[] = [];
  const troubles: Trouble[] = [];
  const logs: string[] = [];
  const s = new DeepgramStream(
    { ...cfg.stt.deepgram, apiKey: readDeepgramKey(join(homedir(), ".config", "livepad"))!, onTrouble: (t) => troubles.push(t), log: (m) => logs.push(m), ...over },
    { onPartial: () => {}, onFinal: (f) => finals.push(f) },
    live ? { live } : {},
  );
  return { s, finals, troubles, logs, text: () => finals.map((f) => f.text).join(" ") };
}

async function feed(s: DeepgramStream, pcm: Int16Array, tailMs = 0): Promise<void> {
  const all = new Int16Array(pcm.length + tailMs * 16);
  all.set(pcm);
  for (let i = 0; i < all.length; i += 1600) {
    s.write(all.subarray(i, Math.min(all.length, i + 1600)));
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe.skipIf(!live)("Deepgram, live", () => {
  it("takes a new keyterm list mid-stream", async () => {
    let terms: string[] = [];
    const r = open({ contextMs: 200 }, () => ({ hints: [], keyterms: terms }));
    const pcm = say("reed", "Make the Reedmen taller.");
    await feed(r.s, pcm, 1500);
    terms = ["Reedmen", "Meg Berry"];
    await feed(r.s, new Int16Array(16000));
    await feed(r.s, pcm, 1500);
    await r.s.end();
    console.log("before and after the keyterm:", r.finals.map((f) => f.text), r.logs);
    expect(r.logs.join("\n")).toMatch(/2 keyterms now/);
    expect(r.logs.join("\n")).not.toMatch(/not changed|error/);
    expect(r.finals.at(-1)!.text).toMatch(/Reedmen/);
    expect(r.troubles).toEqual([]);
  }, 40000);

  it("stays open through 35 s without any audio, with word times on the run's clock after it", async () => {
    const r = open();
    const pcm = say("sky", "The sky should be orange at the top.");
    await feed(r.s, pcm, 1000);
    await new Promise((ok) => setTimeout(ok, 35000));
    await feed(r.s, pcm, 1000);
    await r.s.end();
    expect(r.logs.filter((l) => /connected/.test(l))).toHaveLength(1);
    expect(r.finals).toHaveLength(2);
    const shift = r.finals[1]!.words[0]!.t0 - r.finals[0]!.words[0]!.t0;
    expect(Math.abs(shift - (pcm.length / 16 + 1000))).toBeLessThan(250);
  }, 70000);

  it("loses and repeats nothing when the line is cut mid-sentence", async () => {
    const r = open();
    const text = "Draw a fence along here and put a window near the door, then make the van longer and add some rust to the roof.";
    const pcm = say("fence", text);
    const cut = setTimeout(() => (r.s as unknown as { conn: { ws: { terminate(): void } } }).conn.ws.terminate(), 3500);
    await feed(r.s, pcm, 1500);
    clearTimeout(cut);
    await r.s.end();
    console.log("after a cut:", r.text(), r.logs);
    expect(r.logs.filter((l) => /connected/.test(l))).toHaveLength(2);
    expect(r.text().toLowerCase().replace(/[^a-z ]/g, "")).toBe(text.toLowerCase().replace(/[^a-z ]/g, ""));
  }, 60000);

  it("reports a key Deepgram does not know as rejected", async () => {
    const r = open({ apiKey: "0".repeat(40) });
    await feed(r.s, new Int16Array(16000 * 2));
    await r.s.end();
    expect(r.troubles).toEqual(["rejected"]);
  }, 20000);
});
