import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { encodeAudioFrame } from "../../../shared/src/audio.js";
import { createApp, stubProviders, type App } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import type { Stt, SttCallbacks } from "../../src/providers/types.js";
import { tempDir } from "../tmp.js";

let app: App | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function start(stt: Stt, token?: string) {
  const dir = tempDir("livepad-mt-");
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: join(dir, "data"), LIVEPAD_CONFIG_DIR: join(dir, "config"), LIVEPAD_PORT: "0", LIVEPAD_HOST: "127.0.0.1", LIVEPAD_WEB_DIST: join(dir, "web"), LIVEPAD_CAFFEINATE: "0" });
  app = createApp(cfg, { ...stubProviders(cfg), stt }, () => {});
  const port = await app.listen();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/mic-test?token=${token ?? app.token}`);
  const msgs: object[] = [];
  ws.on("message", (d) => msgs.push(JSON.parse(String(d))));
  const closed = new Promise<void>((ok) => ws.on("close", () => ok()));
  const until = async (f: () => boolean) => {
    for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(f()).toBe(true);
  };
  return { ws, msgs, closed, until };
}

function engine() {
  const seen = { samples: 0, ended: false, cb: null as SttCallbacks | null };
  const stt: Stt = {
    name: "stub",
    start: (cb) => ((seen.cb = cb), { write: (pcm) => void (seen.samples += pcm.length), end: async () => void (seen.ended = true) }),
  };
  return { seen, stt };
}

describe("mic test", () => {
  it("gives words back for sound, keeps nothing, and ends the engine with the socket", async () => {
    const { seen, stt } = engine();
    const t = await start(stt);
    const before = app!.store.list().length;
    await t.until(() => t.msgs.length === 1);
    expect(t.msgs[0]).toEqual({ ready: true });
    t.ws.send(encodeAudioFrame(5, 0, new Int16Array(1600)));
    t.ws.send(Buffer.from("not audio"));
    await t.until(() => seen.samples === 1600);
    seen.cb!.onPartial({ id: "a", text: "one two", words: [], final: false });
    await t.until(() => t.msgs.length === 2);
    expect(t.msgs[1]).toEqual({ text: "one two", final: false });
    expect(app!.store.list().length).toBe(before);
    t.ws.close();
    await t.until(() => seen.ended);
  });
  it("says so when there is no speech-to-text", async () => {
    const t = await start({ name: "none", start: () => ({ write: () => {}, end: async () => {} }) });
    await t.closed;
    expect(t.msgs).toEqual([{ speech: false }]);
  });
  it("refuses a wrong token", async () => {
    const { stt, seen } = engine();
    const t = await start(stt, "wrong");
    const err = await new Promise((ok) => t.ws.on("error", ok));
    expect(String(err)).toContain("401");
    expect(seen.cb).toBeNull();
  });
});
