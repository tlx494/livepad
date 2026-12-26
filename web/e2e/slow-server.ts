// A LivePad server for the walk-through (walk.mjs): stub director and image generator whose speed,
// failures and GPU state the test sets over IPC, and a speech engine that says what it is told.
// Bundled by walk.mjs into server/dist/e2e-server.js (so it finds server/node_modules).
import { mkdirSync } from "node:fs";
import { createApp, stubProviders } from "../../server/src/app.js";
import { defaultConfig } from "../../server/src/config.js";
import { stubVariant } from "../../server/src/render/snapshot.js";
import type { Steer } from "../../shared/src/protocol.js";
import { StubImageGen } from "../../server/src/providers/stub.js";
import type { GenImage, GpuState, ImageGen, MoodReader, MoodReading, Stt, SttCallbacks } from "../../server/src/providers/types.js";

interface Knobs {
  /** ms from warm() to ready */
  coldMs: number;
  delayMs: number;
  /** ms between options of one round */
  stepMs: number;
  /** slots that fail; "all" for every one */
  fail: number[] | "all";
  priceAud: number;
}
const knobs: Knobs = { coldMs: 0, delayMs: 600, stepMs: 500, fail: [], priceAud: 0 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class SlowGen implements ImageGen {
  readonly name: string = process.env.E2E_NONE === "1" ? "none" : "stub";
  state: GpuState = "cold";
  private fns = new Set<(s: GpuState) => void>();
  private made = 0;
  private inner = new StubImageGen(0);
  private ready: Promise<void> | null = null;
  onState(cb: (s: GpuState) => void) {
    this.fns.add(cb);
    return () => this.fns.delete(cb);
  }
  set(s: GpuState) {
    this.state = s;
    if (s === "cold") this.ready = null;
    for (const f of this.fns) f(s);
  }
  warm(): Promise<void> {
    this.ready ??= (async () => {
      this.set("warming");
      await sleep(knobs.coldMs);
      this.set("ready");
    })();
    return this.ready;
  }
  private async one(slot: number, make: () => Promise<GenImage>): Promise<GenImage> {
    await this.warm();
    await sleep(knobs.delayMs + slot * knobs.stepMs);
    if (knobs.fail === "all" || knobs.fail.includes(slot)) throw new Error("CUDA out of memory on worker 3f9a");
    return { ...(await make()), costAud: knobs.priceAud };
  }
  generate(req: Parameters<ImageGen["generate"]>[0]) {
    // a round may arrive as several requests, so the picture's number counts on by itself
    return req.prompts.map((_p, i) => {
      const n = this.made++;
      return this.one(i, async () => ({ image: await stubVariant(req.sketchPng, n % 4, `option ${(n % 3) + 1}`), costAud: 0 }));
    });
  }
  refine(req: Parameters<ImageGen["refine"]>[0]) {
    return this.one(0, () => this.inner.refine(req));
  }
  inpaint(req: Parameters<ImageGen["inpaint"]>[0]) {
    return this.one(0, () => this.inner.inpaint(req));
  }
}

const streams: SttCallbacks[] = [];
/** E2E_NONE=1: a computer with no keys at all, so no speech and no pictures */
const none = process.env.E2E_NONE === "1";
const stt: Stt = {
  name: none ? "none" : "stub",
  start(cb) {
    streams.push(cb);
    return { write: () => {}, end: async () => void streams.splice(streams.indexOf(cb), 1) };
  },
};

/** What the sliders are, until the test says otherwise. */
let reading: MoodReading = {
  mood: "calm and hand-drawn",
  sliders: [
    { low: "Calm", high: "Tense", value: 24 },
    { low: "Hand-drawn", high: "Polished", value: 38 },
    { low: "Daylight", high: "Dusk", value: 30 },
    { low: "Empty", high: "Lived-in", value: 62 },
  ],
  menu: [
    { low: "Cosy", high: "Grand" },
    { low: "Plain", high: "Ornate" },
    { low: "Near", high: "Far away" },
    { low: "Real", high: "Storybook" },
    { low: "Dry", high: "Rainy" },
    { low: "Muted", high: "Vivid" },
  ],
};
const mood: MoodReader = {
  name: "stub",
  read: async () => ({ ...structuredClone(reading), costAud: 0 }),
  custom: async () => ({ low: "Today", high: "70s poster", value: 20, costAud: 0 }),
};

const cfg = defaultConfig();
mkdirSync(cfg.dataDir, { recursive: true });
const gen = new SlowGen();
const app = createApp(cfg, { ...stubProviders(cfg), imageGen: gen, stt, mood });
await app.listen();
process.send?.({ token: app.token });

type Cmd =
  | { cmd: "knobs"; set: Partial<Knobs> }
  | { cmd: "mood"; reading: MoodReading }
  | { cmd: "steer"; sid: string; steer: Steer }
  | { cmd: "gpu"; state: GpuState }
  | { cmd: "coldStarts"; ms: number[] }
  | { cmd: "ai"; sid: string; state: "received" | "done"; text?: string }
  | { cmd: "say"; sid: string; id: string; text: string; final: boolean; t0?: number }
  | { cmd: "hear"; text: string; final: boolean }
  | { cmd: "notice"; sid: string; text: string; level: "info" | "warn" };
process.on("message", (m: Cmd & { n: number }) => {
  const s = "sid" in m ? app.store.get(m.sid) : undefined;
  if (m.cmd === "knobs") Object.assign(knobs, m.set);
  else if (m.cmd === "steer") s?.record({ v: 1, type: "steer", steer: m.steer });
  else if (m.cmd === "mood") reading = m.reading;
  else if (m.cmd === "gpu") gen.set(m.state);
  else if (m.cmd === "coldStarts") for (const x of m.ms) app.engine.stats.addColdStart(x);
  else if (m.cmd === "ai") s?.record({ v: 1, type: "claude", state: m.state, t: Date.now(), ...(m.text ? { text: m.text } : {}) });
  else if (m.cmd === "notice") s?.record({ v: 1, type: "notice", level: m.level, text: m.text });
  else if (m.cmd === "hear") for (const cb of streams) cb[m.final ? "onFinal" : "onPartial"]({ id: "heard", text: m.text, words: [], final: m.final });
  else if (m.cmd === "say" && s) {
    const t0 = m.t0 ?? Date.now() - 1500;
    const words = m.text.split(" ").map((w, i) => ({ w, t0: t0 + i * 250, t1: t0 + i * 250 + 200 }));
    app.engine.transcript(s, { id: m.id, t0, t1: t0 + words.length * 250, text: m.text, words, final: m.final } as never);
  }
  process.send?.({ ack: m.n });
});
process.on("SIGTERM", () => void app.close().then(() => process.exit(0)));
