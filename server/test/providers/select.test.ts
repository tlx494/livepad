// Round 5 G + Round 8 K: real providers whenever their keys are there, whatever starts the server.
// Without gpu.json, RunPod uses the public p-image-2 endpoint; with gpu.json naming an endpointId,
// it uses that custom RunPod serverless endpoint.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import { makeProviders, picturesAvailable } from "../../src/providers/select.js";
import { line } from "../helpers.js";
import { tempDir } from "../tmp.js";

const quiet = () => {};
function folder(keys: string[], gpuEndpointId?: string): string {
  const d = join(tempDir("livepad-sel-"), "config");
  mkdirSync(d, { recursive: true });
  if (keys.includes("runpod")) writeFileSync(join(d, "runpod.env"), "RUNPOD_API_KEY=test-only\n");
  if (keys.includes("anthropic")) writeFileSync(join(d, "anthropic.env"), "ANTHROPIC_API_KEY=test-only\n");
  if (gpuEndpointId) writeFileSync(join(d, "gpu.json"), JSON.stringify({ endpointId: gpuEndpointId }));
  return d;
}
/** The empty environment of a server somebody else started: only the folders are ours. */
const cfgFor = (configDir: string, env: Record<string, string> = {}) =>
  defaultConfig({ LIVEPAD_CONFIG_DIR: configDir, LIVEPAD_DATA_DIR: tempDir("livepad-seld-"), LIVEPAD_STT: "none", LIVEPAD_PORT: "0", LIVEPAD_HOST: "127.0.0.1", LIVEPAD_CAFFEINATE: "0", ...env });

describe("provider choice", () => {
  it("picks the public RunPod image provider when runpod.env is set and gpu.json is absent", () => {
    const p = makeProviders(cfgFor(folder(["runpod", "anthropic"])), quiet);
    expect([p.director.name, p.imageGen.name, p.mood?.name, p.cleanup?.name]).toEqual(["haiku", "runpod-public", "haiku", "haiku"]);
    expect(p.imageGen.warm).toBeUndefined();
    expect(p.imageGen.state).toBeUndefined();
    expect(picturesAvailable(p)).toBe(true);
  });

  it("picks the custom RunPod GPU worker when gpu.json names an endpointId", () => {
    const p = makeProviders(cfgFor(folder(["runpod", "anthropic"], "ep_custom_123")), quiet);
    expect([p.director.name, p.imageGen.name, p.mood?.name, p.cleanup?.name]).toEqual(["haiku", "runpod", "haiku", "haiku"]);
    expect(typeof p.imageGen.warm).toBe("function");
    expect(p.imageGen.state).toBe("cold");
    expect(picturesAvailable(p)).toBe(true);
  });

  it("never falls back to a stub: no key means no pictures", () => {
    for (const keys of [[], ["anthropic"], ["runpod"]]) {
      const p = makeProviders(cfgFor(folder(keys)), quiet);
      expect(picturesAvailable(p)).toBe(false);
      expect([p.director.name, p.imageGen.name]).not.toContain("stub");
    }
  });

  it("uses stubs only when asked for by name, even with keys there", () => {
    const p = makeProviders(cfgFor(folder(["runpod", "anthropic"]), { LIVEPAD_IMAGEGEN: "stub", LIVEPAD_DIRECTOR: "stub" }), quiet);
    expect([p.director.name, p.imageGen.name, p.cleanup]).toEqual(["stub", "stub", undefined]);
    expect(picturesAvailable(p)).toBe(true);
  });

  it("createApp with no providers given chooses the same way, and without keys makes no round and says so", async () => {
    const real = createApp(cfgFor(folder(["runpod", "anthropic"])), undefined, quiet);
    expect(real.engine.runner.available).toBe(true);
    await real.close().catch(() => {});

    const app = createApp(cfgFor(folder([])), undefined, quiet);
    const s = app.store.create({ title: "x" });
    app.engine.attach(s);
    const page = s.state.currentPageId;
    s.handle({ v: 1, type: "stroke.add", stroke: line(10, 10, 300, 300, Date.now() - 900, Date.now() - 500, { pageId: page }) }, "c");
    expect(await app.engine.runner.start(s)).toBeUndefined();
    expect(s.state.rounds).toEqual([]);
    expect(app.engine.runner.available).toBe(false); // what `state.picturesAvailable` says to every client
    await app.close().catch(() => {});
  });
});
