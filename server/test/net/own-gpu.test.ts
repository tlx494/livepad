// SessionState.ownGpu: only a provider on a GPU of the owner's own, which warms up, brings GPU words and settings.
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createApp, type App } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import { NoImageGen, ownGpu, stubProviders } from "../../src/providers/select.js";
import { PublicRunpodImageGen } from "../../src/providers/runpod-public.js";
import { RunpodImageGen } from "../../src/providers/runpod-imagegen.js";
import type { ImageGen } from "../../src/providers/types.js";
import { tempDir } from "../tmp.js";

let app: App | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function firstState(change: (g: ImageGen) => ImageGen): Promise<{ ownGpu?: boolean }> {
  const dir = tempDir("livepad-own-gpu-");
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: join(dir, "data"), LIVEPAD_CONFIG_DIR: join(dir, "config"), LIVEPAD_PORT: "0", LIVEPAD_HOST: "127.0.0.1", LIVEPAD_WEB_DIST: join(dir, "web"), LIVEPAD_CAFFEINATE: "0" });
  const p = stubProviders(cfg);
  app = createApp(cfg, { ...p, imageGen: change(p.imageGen) }, () => {});
  const port = await app.listen();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${app.token}`);
  const state = new Promise<{ ownGpu?: boolean }>((ok) =>
    ws.on("message", (d) => {
      const m = JSON.parse(String(d)) as { type: string; state?: { ownGpu?: boolean } };
      if (m.type === "state") ok(m.state!);
    }),
  );
  await new Promise((ok) => ws.once("open", ok));
  ws.send(JSON.stringify({ v: 1, type: "hello", role: "phone", clientId: "ph", clientMono: 1 }));
  const s = await state;
  ws.close();
  return s;
}

describe("ownGpu in state", () => {
  it("is false for a model that is always there, also while it is cold", async () => {
    expect((await firstState((g) => g)).ownGpu).toBe(false);
  });
  it("is true for one that warms up, before it ever did", async () => {
    expect((await firstState((g) => Object.assign(g, { warm: () => Promise.resolve() }))).ownGpu).toBe(true);
  });
  it("goes by the provider: his own endpoint has it, the public model and none do not", () => {
    const has = (proto: unknown) => ownGpu({ imageGen: proto as ImageGen });
    expect([has(RunpodImageGen.prototype), has(PublicRunpodImageGen.prototype), has(new NoImageGen())]).toEqual([true, false, false]);
  });
});
