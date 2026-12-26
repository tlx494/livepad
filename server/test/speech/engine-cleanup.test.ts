// The engine with speech cleanup: raw final at once, cleaned final after, the round waits for it.
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Segment, ServerMessage } from "../../../shared/src/protocol.js";
import { createApp, stubProviders, type App } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import type { CleanupModel } from "../../src/providers/cleanup-haiku.js";
import type { Change } from "../../src/live/scheduler.js";
import { said } from "../helpers.js";
import { tempDir } from "../tmp.js";

const apps: App[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
});

function make(delayMs: number) {
  const dir = tempDir("livepad-ec-");
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: join(dir, "data"), LIVEPAD_CONFIG_DIR: join(dir, "config"), LIVEPAD_PORT: "0", LIVEPAD_CAFFEINATE: "0" });
  const model: CleanupModel = {
    name: "stub",
    clean: async (req) => {
      await new Promise((r) => setTimeout(r, delayMs));
      return { changes: req.line.words[0] === "um" ? [{ line: `L${req.context.length + 1}`, text: req.line.words.slice(1).join(" ") }] : [], costAud: 0.0005, usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
  const app = createApp(cfg, { ...stubProviders(cfg), cleanup: model }, () => {});
  apps.push(app);
  const s = app.store.create({ title: "T", project: "website" });
  app.engine.attach(s);
  const events: string[] = [];
  s.on("broadcast", (m: ServerMessage) => {
    if (m.type === "transcript.final") events.push(`final:${(m as { segment: Segment }).segment.text}`);
  });
  s.on("change", (c: Change) => {
    if (c.utteranceEnded) events.push("change");
  });
  return { app, s, events };
}

describe("engine + cleanup", () => {
  it("records the raw final, then the cleaned one, then marks the page changed", async () => {
    const { app, s, events } = make(20);
    app.engine.transcript(s, said("seg1", "um make it red", 1000));
    expect(events).toEqual(["final:um make it red"]);
    await new Promise((r) => setTimeout(r, 60));
    expect(events).toEqual(["final:um make it red", "final:make it red", "change"]);
    expect(s.state.budget.sessionAud).toBeGreaterThan(0);
  });

  it("a slow model never holds the round past the timeout", async () => {
    const { app, s, events } = make(3000);
    const t0 = Date.now();
    app.engine.transcript(s, said("seg1", "um make it red", 1000));
    while (!events.includes("change") && Date.now() - t0 < 2500) await new Promise((r) => setTimeout(r, 20));
    expect(events).toEqual(["final:um make it red", "change"]);
    expect(Date.now() - t0).toBeLessThan(1700);
  });

  it("with the setting off the final goes straight through", async () => {
    const { app, s, events } = make(20);
    expect(app.settings.get().speechCleanup).toBe(true); // default on
    app.settings.set({ speechCleanup: false });
    app.engine.transcript(s, said("seg1", "um make it red", 1000));
    expect(events).toEqual(["final:um make it red", "change"]);
    await new Promise((r) => setTimeout(r, 60));
    expect(s.state.segments[0]!.text).toBe("um make it red");
  });
});
