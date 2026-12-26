import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MicRun } from "../../src/audio/mic.js";
import type { Stt, SttCallbacks, SttStartOptions } from "../../src/providers/types.js";

const dir = mkdtempSync(join(tmpdir(), "livepad-mh-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("MicRun", () => {
  it("passes the glossary hints to the STT stream", async () => {
    let seen: SttStartOptions | undefined;
    const stt: Stt = {
      name: "spy",
      start(_cb: SttCallbacks, opts?: SttStartOptions) {
        seen = opts;
        return { write() {}, async end() {} };
      },
    };
    const run = new MicRun(join(dir, "a.wav"), stt, { partial() {}, final() {} }, { hints: ["Reedmen"] });
    await run.close();
    expect(seen).toEqual({ hints: ["Reedmen"] });
  });
});
