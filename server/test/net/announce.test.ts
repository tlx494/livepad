// Round 8 (D): the desktop app's own server says nothing on the network until somebody pairs a phone,
// because the first word is what makes macOS ask about the local network.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp, stubProviders } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import { announcer } from "../../src/net/announce.js";
import { tempDir } from "../tmp.js";

const when = (env: NodeJS.ProcessEnv) => defaultConfig(env).announce;

describe("when the computer says it is here", () => {
  it("at the start, unless told otherwise", () => {
    expect(when({})).toBe("start");
    expect(when({ LIVEPAD_ANNOUNCE: "1", LIVEPAD_HOST: "127.0.0.1" })).toBe("start");
    expect(when({ LIVEPAD_ANNOUNCE: "0" })).toBe("never");
    expect(when({ LIVEPAD_HOST: "127.0.0.1" })).toBe("never");
    expect(when({ LIVEPAD_DEBUG: "1" })).toBe("never");
  });
  it("from the first pairing on, for the desktop app; never where only this computer can reach it", () => {
    expect(when({ LIVEPAD_ANNOUNCE: "pair" })).toBe("pair");
    expect(when({ LIVEPAD_ANNOUNCE: "pair", LIVEPAD_HOST: "127.0.0.1" })).toBe("never");
  });

  it("waits for the first pairing, speaks once, and speaks at every later start", async () => {
    const dataDir = tempDir("livepad-announce-");
    let said = 0;
    let hushed = 0;
    const speak = () => (said++, async () => void hushed++);
    const first = announcer("pair", dataDir, speak);
    first.started();
    expect(said).toBe(0);
    first.pairing();
    first.pairing();
    expect(said).toBe(1);
    await first.stop();
    expect(hushed).toBe(1);

    const second = announcer("pair", dataDir, speak);
    second.started();
    second.pairing();
    expect(said).toBe(2);
  });
  it("never speaks when it must not, and writes nothing then", async () => {
    const dataDir = tempDir("livepad-announce-");
    let said = 0;
    const a = announcer("never", dataDir, () => (said++, async () => {}));
    a.started();
    a.pairing();
    await a.stop();
    expect(said).toBe(0);
    expect(existsSync(join(dataDir, "paired"))).toBe(false);
  });

  it("the pairing page and the pairing panel are what counts as pairing", async () => {
    const dir = tempDir("livepad-announce-");
    const cfg = defaultConfig({ LIVEPAD_DATA_DIR: join(dir, "data"), LIVEPAD_CONFIG_DIR: join(dir, "config"), LIVEPAD_PORT: "0", LIVEPAD_HOST: "127.0.0.1", LIVEPAD_WEB_DIST: join(dir, "web") });
    let pairing = 0;
    const app = createApp(cfg, stubProviders(cfg), () => {}, undefined, { onPairing: () => pairing++ });
    const at = `http://127.0.0.1:${await app.listen()}`;
    try {
      await fetch(`${at}/healthz`);
      expect((await fetch(`${at}/api/pair`)).status).toBe(401);
      expect(pairing).toBe(0);
      expect((await fetch(`${at}/pair`)).status).toBe(200);
      expect(pairing).toBe(1);
      expect((await fetch(`${at}/api/pair`, { headers: { authorization: `Bearer ${app.token}` } })).status).toBe(200);
      expect(pairing).toBe(2);
    } finally {
      await app.close();
    }
  });
});
