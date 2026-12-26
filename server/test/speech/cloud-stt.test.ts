// Which engine a mic run gets: Deepgram while its key works, the computer's own otherwise.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../../src/config.js";
import { makeStt, NoStt, speechAvailable } from "../../src/providers/stt-select.js";
import type { Stt, SttCallbacks, SttSegment, SttStartOptions } from "../../src/providers/types.js";
import { CloudStt, readDeepgramKey } from "../../src/speech/cloud-stt.js";
import { strings } from "../../src/strings.js";
import { FakeDeepgram, sentence, speech, until } from "../stt/fake-deepgram.js";
import { tempDir } from "../tmp.js";

/** Recognises the same sample code as the fake Deepgram, at end() or after a pause, with its own ids and clock. */
class LocalStt implements Stt {
  readonly name = "apple";
  starts = 0;
  hints: string[] | undefined;
  start(cb: SttCallbacks, opts?: SttStartOptions) {
    const k = ++this.starts;
    this.hints = opts?.hints;
    let ms = 0;
    let n = 0;
    let words: { w: string; t0: number; t1: number }[] = [];
    const flush = () => {
      if (words.length) cb.onFinal({ id: `local${k}_${n++}`, text: words.map((w) => w.w).join(" "), words, final: true });
      words = [];
    };
    return {
      write: (pcm: Int16Array) => {
        for (let i = 0; i < pcm.length; i += 1600) {
          const v = pcm[i]!;
          const last = words.at(-1);
          if (v && last?.w === `w${v}` && last.t1 === ms) last.t1 += 100;
          else if (v) words.push({ w: `w${v}`, t0: ms, t1: ms + 100 });
          else flush();
          ms += 100;
        }
      },
      end: async () => flush(),
    };
  }
}

let fake: FakeDeepgram;
let url: string;
let dir: string;
beforeEach(async () => {
  fake = new FakeDeepgram();
  url = await fake.listen();
  dir = tempDir("livepad-dg-");
});
afterEach(() => fake.close());
const setKey = (k: string) => writeFileSync(join(dir, "deepgram.env"), `DEEPGRAM_API_KEY=${k}\n`);

function rig(local: Stt = new LocalStt()) {
  const finals: SttSegment[] = [];
  const partials: SttSegment[] = [];
  const notices: string[] = [];
  const stt = new CloudStt({
    configDir: dir,
    local,
    deepgram: { url, model: "nova-3", language: "en-AU", endpointMs: 300, utteranceEndMs: 1000, audPerHour: 0.56, replayRate: 1000, tickMs: 10, retryMs: 10, giveUpMs: 120, endWaitMs: 300 },
    log: () => {},
  });
  const cb: SttCallbacks = { onPartial: (s) => partials.push(s), onFinal: (s) => finals.push(s), onNotice: (t) => notices.push(t) };
  return { stt, cb, finals, partials, notices, text: () => finals.map((f) => f.text).join(" ") };
}
const feed = (s: { write(p: Int16Array): void }, chunks: Int16Array[]) => chunks.forEach((c) => s.write(c));

describe("readDeepgramKey", () => {
  it("takes the key as people paste it, and nothing for an empty or missing file", () => {
    expect(readDeepgramKey(dir)).toBeUndefined();
    const f = join(dir, "deepgram.env");
    for (const [text, want] of [
      ["DEEPGRAM_API_KEY=abc123\n", "abc123"],
      ['# note\r\nexport DEEPGRAM_API_KEY = "abc123"\r\n', "abc123"],
      ["DEEPGRAM_API_KEY='abc123'", "abc123"],
      ["DEEPGRAM_API_KEY=\n", undefined],
      ["OTHER=1\n", undefined],
    ] as const) {
      writeFileSync(f, text);
      expect(readDeepgramKey(dir)).toBe(want);
    }
  });
});

describe("CloudStt", () => {
  it("uses Deepgram when the key is there, with no notice", async () => {
    setKey("good");
    const r = rig();
    const s = r.stt.start(r.cb);
    feed(s, sentence(1, 3));
    await s.end();
    expect(r.stt.name).toBe("deepgram");
    expect(r.text()).toBe("w1 w2 w3");
    expect(r.notices).toEqual([]);
  });

  it("uses the computer's engine without a key and says so once, then picks the key up without a restart", async () => {
    const local = new LocalStt();
    const r = rig(local);
    expect(r.stt.name).toBe("apple");
    for (let i = 0; i < 2; i++) {
      const s = r.stt.start(r.cb, { hints: ["Reedmen"] });
      feed(s, sentence(1, 2));
      await s.end();
    }
    expect(local.starts).toBe(2);
    expect(local.hints).toEqual(["Reedmen"]);
    expect(r.notices).toEqual([strings.speechNoKey]);
    setKey("good");
    const s = r.stt.start(r.cb);
    feed(s, sentence(1, 2));
    await s.end();
    expect(local.starts).toBe(2);
    expect(fake.conns).toHaveLength(1);
  });

  it("gives a refused key's audio to the computer's engine, says so once, and does not ask again until the key changes", async () => {
    setKey("bad");
    fake.behaviour.refuse = () => ({ status: 401, error: "Invalid credentials." });
    const local = new LocalStt();
    const r = rig(local);
    for (let i = 0; i < 2; i++) {
      const s = r.stt.start(r.cb);
      feed(s, sentence(1, 3));
      await s.end();
    }
    expect(r.text()).toBe("w1 w2 w3 w1 w2 w3");
    expect(r.notices).toEqual([strings.speechKeyRefused]);
    expect(fake.attempts).toBe(1);
    expect(r.stt.name).toBe("apple");
    setKey("better");
    expect(r.stt.name).toBe("deepgram");
    fake.behaviour.refuse = () => undefined;
    const s = r.stt.start(r.cb);
    feed(s, sentence(4, 5));
    await s.end();
    expect(r.text()).toBe("w1 w2 w3 w1 w2 w3 w4 w5");
    expect(local.starts).toBe(2);
  });

  it("says when the credit has run out", async () => {
    setKey("good");
    fake.behaviour.refuse = () => ({ status: 402, error: "ASR_PAYMENT_REQUIRED" });
    const r = rig();
    const s = r.stt.start(r.cb);
    feed(s, sentence(1, 2));
    await s.end();
    expect(r.text()).toBe("w1 w2");
    expect(r.notices).toEqual([strings.speechNoCredit]);
  });

  it("moves a run to the computer's engine when the line dies: every word once, times on the same clock", async () => {
    setKey("good");
    fake.behaviour.cutAfterMs = () => 1300;
    fake.behaviour.refuse = (n) => (n > 0 ? { status: 503, error: "down" } : undefined);
    const r = rig();
    const s = r.stt.start(r.cb);
    feed(s, sentence(1, 5));
    await until(() => r.finals.length === 1);
    feed(s, sentence(6, 7));
    await until(() => r.notices.length === 1);
    feed(s, sentence(8, 9));
    await s.end();
    expect(r.text()).toBe("w1 w2 w3 w4 w5 w6 w7 w8 w9");
    expect(r.finals.flatMap((f) => f.words).find((w) => w.w === "w6")).toEqual({ w: "w6", t0: 1300, t1: 1500 });
    expect(r.notices).toEqual([strings.speechUnreachable]);
  });

  it("replaces a partial left on screen: the next engine's first segment takes its id", async () => {
    setKey("good");
    fake.behaviour.cutAfterMs = () => 400;
    fake.behaviour.refuse = (n) => (n > 0 ? { status: 503, error: "down" } : undefined);
    const r = rig();
    const s = r.stt.start(r.cb);
    feed(s, speech(1, 1, 2, 2));
    await until(() => r.notices.length === 1);
    feed(s, speech(0, 3, 3, 0));
    await s.end();
    expect(r.finals.map((f) => f.text)).toEqual(["w1 w2", "w3"]);
    expect(r.finals[0]!.id).toBe(r.partials[0]!.id);
    expect(r.finals[1]!.id).not.toBe(r.finals[0]!.id);
  });

  it("hands over during end() too", async () => {
    setKey("good");
    fake.behaviour.refuse = () => ({ status: 503, error: "down" });
    const r = rig();
    const s = r.stt.start(r.cb);
    feed(s, sentence(1, 3));
    await s.end();
    expect(r.text()).toBe("w1 w2 w3");
  });

  it("with no engine of its own the computer keeps the audio and Deepgram writes it out when it is back", async () => {
    setKey("good");
    let down = true;
    fake.behaviour.refuse = () => (down ? { status: 503, error: "down" } : undefined);
    const r = rig(new NoStt());
    const s = r.stt.start(r.cb);
    feed(s, sentence(1, 3));
    await until(() => r.notices.length === 1);
    expect(r.notices).toEqual([strings.speechWaiting]);
    down = false;
    await until(() => r.finals.length === 1);
    expect(r.text()).toBe("w1 w2 w3");
    await s.end();
  });

  it("says speech is off when the key is refused and there is no other engine", async () => {
    setKey("bad");
    fake.behaviour.refuse = () => ({ status: 401, error: "no" });
    const r = rig(new NoStt());
    const s = r.stt.start(r.cb);
    feed(s, sentence(1, 2));
    await s.end();
    expect(r.notices).toEqual([strings.speechKeyRefusedOff]);
  });
});

describe("makeStt with Deepgram", () => {
  const cfg = (env: Record<string, string> = {}, p: NodeJS.Platform = "darwin") => defaultConfig({ LIVEPAD_CONFIG_DIR: dir, LIVEPAD_STT_BIN: process.execPath, ...env }, p);
  it("is the default: Deepgram once the key file is there, on every platform", () => {
    expect(cfg().providers.stt).toBe("auto");
    for (const p of ["darwin", "linux", "win32"] as const) {
      const stt = makeStt(cfg({}, p), () => {}, p);
      expect(stt.name).toBe(p === "darwin" ? "apple" : "none");
      expect(speechAvailable(stt)).toBe(p === "darwin");
      setKey("good");
      expect(stt.name).toBe("deepgram");
      expect(speechAvailable(stt)).toBe(true);
      writeFileSync(join(dir, "deepgram.env"), "");
    }
  });
  it("LIVEPAD_STT=apple keeps audio on this computer even with a key", () => {
    setKey("good");
    expect(makeStt(cfg({ LIVEPAD_STT: "apple" }), () => {}, "darwin").name).toBe("apple");
  });
  it("LIVEPAD_STT=apple with no engine built: sound still never goes to Deepgram, and speech says it is off", () => {
    setKey("good");
    const stt = makeStt(cfg({ LIVEPAD_STT: "apple", LIVEPAD_STT_BIN: "/nonexistent/livepad-stt" }), () => {}, "darwin");
    expect([stt.name, speechAvailable(stt)]).toEqual(["none", false]);
  });
});

describe("speech that stops working while the server runs", () => {
  it("says so when the last engine fails, and again when it is back", async () => {
    setKey("bad");
    fake.behaviour.refuse = () => ({ status: 401, error: "no" });
    const r = rig(new NoStt());
    const heard: boolean[] = [];
    r.stt.onAvailable((ok) => heard.push(ok));
    expect(speechAvailable(r.stt)).toBe(true);
    const s = r.stt.start(r.cb);
    feed(s, sentence(1, 2));
    await s.end();
    expect(heard).toEqual([false]);
    expect([r.stt.name, speechAvailable(r.stt)]).toEqual(["none", false]);
    setKey("good");
    expect(speechAvailable(r.stt)).toBe(true);
  });
  it("stays available while this computer's own engine can take over, until that one fails too", async () => {
    setKey("bad");
    fake.behaviour.refuse = () => ({ status: 401, error: "no" });
    const local = new LocalStt() as LocalStt & { available?: boolean; onAvailable?: (cb: (ok: boolean) => void) => void };
    let tell = (_ok: boolean) => {};
    local.onAvailable = (cb) => (tell = cb);
    const r = rig(local);
    const heard: boolean[] = [];
    r.stt.onAvailable((ok) => heard.push(ok));
    const s = r.stt.start(r.cb);
    feed(s, sentence(1, 2));
    await s.end();
    expect([heard, speechAvailable(r.stt)]).toEqual([[], true]);
    local.available = false;
    tell(false);
    expect([heard, speechAvailable(r.stt)]).toEqual([[false], false]);
  });
});
