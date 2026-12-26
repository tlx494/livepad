// Speech cleanup over the wire (round 3 C), opt-in and paid (a few Haiku calls):
//   LIVEPAD_CLEANUP_EVAL=1 npx vitest run test/speech-eval/wire.eval.test.ts
// A server on port 7795 (data and config in a temp folder, stub image and director, the real
// Haiku cleanup with the key from ~/.config/livepad), a WebSocket client joined to a session,
// finals injected through the debug route as if the engine had produced them. Measures the time
// from the raw final to the cleaned one on the client.
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { Segment, ServerMessage } from "../../../shared/src/protocol.js";
import { createApp, stubProviders } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import { HaikuCleanup, loadCleanupSettings } from "../../src/providers/cleanup-haiku.js";
import { tempDir } from "../tmp.js";

const on = process.env.LIVEPAD_CLEANUP_EVAL === "1";
const keyDir = join(process.env.HOME ?? "", ".config", "livepad");

describe.skipIf(!on)("speech cleanup over the wire (port 7795)", () => {
  const dir = tempDir("livepad-wire-");
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: join(dir, "data"), LIVEPAD_CONFIG_DIR: join(dir, "config"), LIVEPAD_PORT: "7795", LIVEPAD_HOST: "127.0.0.1", LIVEPAD_CAFFEINATE: "0", LIVEPAD_DEBUG: "1" });
  const app = on ? createApp(cfg, { ...stubProviders(cfg), cleanup: new HaikuCleanup(loadCleanupSettings(keyDir)) }, () => {}) : undefined;
  afterAll(async () => app?.close());

  it("the client gets the raw final, then the cleaned one with the same id; an edit sent first wins", async () => {
    const port = await app!.listen();
    expect(port).toBe(7795);
    const base = `http://127.0.0.1:${port}`;
    const { id: sid } = (await (await fetch(`${base}/api/sessions?token=${app!.token}`, { method: "POST", body: JSON.stringify({ title: "Wire", project: "website" }) })).json()) as { id: string };
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${app!.token}`);
    const finals: { at: number; seg: Segment }[] = [];
    ws.on("message", (d) => {
      const m = JSON.parse(String(d)) as ServerMessage;
      if (m.type === "transcript.final") finals.push({ at: Date.now(), seg: m.segment });
    });
    await new Promise((r) => ws.once("open", r));
    ws.send(JSON.stringify({ v: 1, type: "hello", role: "web", clientId: "wire", sessionId: sid, clientMono: 0 }));
    await new Promise((r) => setTimeout(r, 300));
    const inject = (text: string, id: string) => fetch(`${base}/api/debug/transcript`, { method: "POST", body: JSON.stringify({ sessionId: sid, text, id }) });
    const wait = async (pred: () => boolean) => {
      const t0 = Date.now();
      while (!pred() && Date.now() - t0 < 4000) await new Promise((r) => setTimeout(r, 20));
    };

    const lags: number[] = [];
    const lines = ["Make it red, no, blue.", "Move the navbar to the left, sorry, to the right.", "Um, the the footer is too tall.", "Draw a cat, scratch that, a dog.", "Make the hero image, uh, wider."];
    for (const [i, text] of lines.entries()) {
      const id = `seg_wire${i}`;
      await inject(text, id);
      await wait(() => finals.filter((f) => f.seg.id === id).length >= 2);
      const mine = finals.filter((f) => f.seg.id === id);
      expect(mine[0]!.seg.text).toBe(text);
      expect(mine.length).toBe(2);
      expect(mine[1]!.seg.words.map((w) => w.w).join(" ")).toBe(text); // raw words kept
      lags.push(mine[1]!.at - mine[0]!.at);
      console.log(`${lags[i]} ms | ${text} -> ${mine[1]!.seg.text}`);
    }
    const sorted = [...lags].sort((a, b) => a - b);
    console.log(`wire lag p50 ${sorted[Math.floor(sorted.length / 2)]} ms, max ${sorted[sorted.length - 1]} ms`);

    // edit wins: the phone fixes the line before the cleanup answer lands
    await inject("Um, make the stars bigger.", "seg_wire_edit");
    ws.send(JSON.stringify({ v: 1, type: "transcript.edit", segmentId: "seg_wire_edit", text: "Um, make the stars much bigger." }));
    await new Promise((r) => setTimeout(r, 2000));
    const last = finals.filter((f) => f.seg.id === "seg_wire_edit").at(-1)!;
    expect(last.seg.text).toBe("Um, make the stars much bigger.");
    expect(last.seg.edited).toBe(true);
    ws.close();
  }, 60000);
});
