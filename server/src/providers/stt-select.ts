// Picks the speech-to-text provider named in config.providers.stt.
// Deepgram (speech/cloud-stt.ts) comes first whenever its key is there, on every platform. The Apple
// sidecar runs on macOS only. With neither, the server runs with NoStt: speech is unavailable, it says
// so (state.speechAvailable, /healthz) and nothing else changes.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Config } from "../config.js";
import { CloudStt } from "../speech/cloud-stt.js";
import { speechUsage } from "../speech/usage.js";
import { StubStt } from "./stub.js";
import { AppleStt } from "./stt-apple.js";
import type { Stt } from "./types.js";

/** No speech-to-text on this computer: audio is kept, nothing is recognised. */
export class NoStt implements Stt {
  readonly name = "none";
  start() {
    return { write: () => {}, end: async () => {} };
  }
}

/** True while speech can become words here. The stub counts as available: it is chosen on purpose for tests. */
export function speechAvailable(stt: Stt): boolean {
  return stt.available ?? stt.name !== "none";
}

/**
 * Where the built Apple engine may be: the one named, the one beside this server, or the one in the
 * repo in his home folder (a server that came with the Mac app has none beside it).
 */
export function engineBinary(cfg: Config, exists: (p: string) => boolean = existsSync, home = homedir()): string | undefined {
  // an engine named by hand (LIVEPAD_STT_BIN) is the only one looked at
  return [cfg.stt.binary, ...(cfg.stt.binaryNamed ? [] : [join(cfg.configDir, "livepad-stt"), join(home, "livepad", "stt", "apple", ".build", "release", "livepad-stt")])].find(exists);
}

/** "auto" (the default): Deepgram while <configDir>/deepgram.env holds a working key, else the engine below. */
export function makeStt(cfg: Config, log: (m: string) => void = console.log, platform: NodeJS.Platform = process.platform, exists: (p: string) => boolean = existsSync): Stt {
  const want = cfg.providers.stt;
  // Named by hand, the Apple engine is a promise that sound stays on this computer: never Deepgram,
  // also not when the engine is missing or fails. Speech is then off, and every client is told.
  if (want === "apple") return appleStt(cfg, log, platform, exists);
  if (want === "auto" || want === "deepgram") {
    const usage = speechUsage(cfg, (left) => log(`speech: ${left} % of the Deepgram credit left`));
    return new CloudStt({ configDir: cfg.configDir, local: appleStt(cfg, log, platform, exists), deepgram: { ...cfg.stt.deepgram, onBilled: (s) => usage.add(s) }, log });
  }
  if (want === "none") return new NoStt();
  if (want !== "stub") log(`speech-to-text: unknown provider "${want}", using the stub`);
  return new StubStt();
}

/** The Apple sidecar, or NoStt where it cannot run. */
function appleStt(cfg: Config, log: (m: string) => void, platform: NodeJS.Platform, exists: (p: string) => boolean): Stt {
  if (platform !== "darwin") {
    log(`speech-to-text: the Apple sidecar is not available on ${platform}; speech needs a Deepgram key in ${join(cfg.configDir, "deepgram.env")}`);
    return new NoStt();
  }
  const binary = engineBinary(cfg, exists);
  if (binary) {
    return new AppleStt({
      command: [binary],
      locale: cfg.stt.locale,
      module: cfg.stt.module,
      endpointMs: cfg.stt.endpointMs,
      log,
    });
  }
  log(`speech-to-text: ${cfg.stt.binary} not found (build it: cd stt/apple && swift build -c release); speech needs a Deepgram key until then`);
  return new NoStt();
}
