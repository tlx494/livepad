// Round 5 (C): the computer says it is here (Bonjour, `_livepad._tcp`), so the phone lists it by name
// and nobody types an address. Best effort: where the network blocks it, the typed address still works.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Bonjour } from "bonjour-service";
import type { Config } from "../config.js";
import type { Computer } from "./computer.js";

export function announce(computer: Computer, port: number, version: string, log: (m: string) => void): () => Promise<void> {
  const failed = (e: unknown) => log(`announce: ${(e as Error).message}`);
  try {
    const bonjour = new Bonjour(undefined, failed);
    const service = bonjour.publish({
      name: computer.name,
      type: "livepad",
      port,
      // a host name of its own: answering for the computer's real name makes macOS think the name is taken and change it
      host: `livepad-${computer.id.slice(4)}.local`,
      txt: { id: computer.id, name: computer.name, version },
    });
    service.on("error", failed);
    return () =>
      new Promise((ok) => {
        setTimeout(ok, 500).unref();
        bonjour.unpublishAll(() => bonjour.destroy(ok));
      });
  } catch (e) {
    failed(e);
    return async () => {};
  }
}

/**
 * When to say it. With "pair" nothing is said before somebody opens the pairing page or panel; a file in the
 * data folder remembers that, and from then on it is said at every start.
 */
export function announcer(when: Config["announce"], dataDir: string, speak: () => () => Promise<void>) {
  const paired = join(dataDir, "paired");
  let hush: (() => Promise<void>) | undefined;
  return {
    started() {
      if (when === "start" || (when === "pair" && existsSync(paired))) hush ??= speak();
    },
    pairing() {
      if (when !== "pair" || hush) return;
      writeFileSync(paired, "");
      hush = speak();
    },
    stop: async () => hush?.(),
  };
}
