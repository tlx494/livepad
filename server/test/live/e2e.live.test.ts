// Opt-in end-to-end run of live loop v2 against the real director (Claude Haiku)
// and your own RunPod endpoint. Costs money (about A$0.3, most of it the 300 s
// idle tail). Run by path:
//   LIVEPAD_LIVE=1 npx vitest run test/live/e2e.live.test.ts
// A script plays a client over the WebSocket: strokes and typed notes, three
// rounds, a pick, a new stroke, then a lasso with a note (inpaint). It waits
// until the worker goes cold so the session's spend includes the idle tail,
// then writes docs/reports/shots/e-live.md and one sheet per round (e-live-r<k>.jpg).
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { Point, Round, ServerMessage, Stroke } from "../../../shared/src/protocol.js";
import { createApp } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import type { RoundTimings } from "../../src/live/rounds.js";
import { HaikuDirector, loadHaikuSettings } from "../../src/providers/director-haiku.js";
import { loadRunpodSettings } from "../../src/providers/runpod.js";
import { RunpodImageGen } from "../../src/providers/runpod-imagegen.js";
import { StubStt } from "../../src/providers/stub.js";
import { tempDir } from "../tmp.js";

const shots = join(import.meta.dirname, "..", "..", "..", "docs", "reports", "shots");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Seen {
  at: number;
  m: ServerMessage;
}

describe.skipIf(process.env.LIVEPAD_LIVE !== "1")("live loop v2 end to end (real director + GPU)", () => {
  it("three rounds, a pick, a new stroke, a lasso with a note", { timeout: 1_200_000 }, async () => {
    const configDir = join(homedir(), ".config", "livepad");
    const dir = tempDir("livepad-e2e-");
    const cfg = defaultConfig({ LIVEPAD_DATA_DIR: dir, LIVEPAD_CONFIG_DIR: configDir, LIVEPAD_PORT: "0", LIVEPAD_HOST: "127.0.0.1", LIVEPAD_CAFFEINATE: "0", LIVEPAD_WEB_DIST: dir });
    const imageGen = new RunpodImageGen(loadRunpodSettings(configDir));
    const app = createApp(cfg, { director: new HaikuDirector(loadHaikuSettings(configDir)), imageGen, stt: new StubStt() }, () => {});
    const port = await app.listen();
    const base = `http://127.0.0.1:${port}`;
    const { id } = (await (await fetch(`${base}/api/sessions?token=${app.token}`, { method: "POST", body: JSON.stringify({ title: "E live run" }) })).json()) as { id: string };

    const seen: Seen[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${app.token}`);
    ws.on("message", (d) => seen.push({ at: Date.now(), m: JSON.parse(String(d)) as ServerMessage }));
    await new Promise<void>((ok, fail) => (ws.once("open", () => ok()), ws.once("error", fail)));
    const send = (o: object) => ws.send(JSON.stringify({ v: 1, ...o }));
    send({ type: "hello", role: "web", clientId: "e2e", sessionId: id, clientMono: 0 });
    const waitFor = async (pred: (m: ServerMessage) => boolean, ms: number, from = 0): Promise<Seen> => {
      const t0 = Date.now();
      for (;;) {
        const hit = seen.slice(from).find((x) => pred(x.m));
        if (hit) return hit;
        if (Date.now() - t0 > ms) throw new Error(`timeout; last: ${seen.slice(-5).map((x) => x.m.type).join(",")}`);
        await sleep(20);
      }
    };
    const state = (await waitFor((m) => m.type === "state", 5000)).m as Extract<ServerMessage, { type: "state" }>;
    const pageId = state.state.currentPageId;
    let k = 0;

    /** Draw a stroke that took durMs and ends now (pen lift = send time). */
    const draw = (pts: [number, number][], durMs = 400, color = "#111111"): Stroke => {
      const end = Date.now();
      const points: Point[] = pts.map(([x, y], i) => ({ x, y, p: 0.6, t: Math.round(end - durMs + (durMs * i) / Math.max(1, pts.length - 1)) }));
      const stroke: Stroke = { id: `st_e2e_${++k}`, pageId, tool: "pen", color, width: 5, points };
      send({ type: "stroke.add", stroke });
      return stroke;
    };
    const line = (x0: number, y0: number, x1: number, y1: number) => Array.from({ length: 12 }, (_, i) => [x0 + ((x1 - x0) * i) / 11, y0 + ((y1 - y0) * i) / 11] as [number, number]);
    const ring = (cx: number, cy: number, rx: number, ry: number) => Array.from({ length: 25 }, (_, i) => [cx + rx * Math.cos((i / 24) * 2 * Math.PI), cy + ry * Math.sin((i / 24) * 2 * Math.PI)] as [number, number]);
    // typed notes are stamped when typing started (a moment before they are sent)
    const note = (text: string, t = Date.now() - 1500) => send({ type: "note.add", id: `n_${++k}`, text, t });

    interface RoundLog {
      label: string;
      round: Round;
      penUpAt: number;
      started: number;
      ready: (number | null)[];
      prompts: (string | undefined)[];
      images: (string | undefined)[];
    }
    const logs: RoundLog[] = [];

    /** Wait for the next round after message index `from`, then for every option to settle. */
    const roundAfter = async (label: string, from: number, penUpAt: number, ms = 300_000): Promise<RoundLog> => {
      const st = await waitFor((m) => m.type === "round.started", ms, from);
      const round = (st.m as Extract<ServerMessage, { type: "round.started" }>).round;
      const log: RoundLog = { label, round, penUpAt, started: st.at, ready: round.options.map(() => null), prompts: [], images: [] };
      const t0 = Date.now();
      for (;;) {
        for (const x of seen) {
          if (x.m.type === "option.ready" && x.m.roundId === round.id) {
            log.ready[x.m.option.slot] ??= x.at;
            log.prompts[x.m.option.slot] = x.m.option.prompt;
            log.images[x.m.option.slot] = x.m.option.image;
          }
        }
        const failed = seen.filter((x) => x.m.type === "option.failed" && x.m.roundId === round.id).length;
        if (log.ready.filter((r) => r !== null).length + failed >= round.options.length) break;
        if (Date.now() - t0 > ms) throw new Error(`round ${label} did not finish`);
        await sleep(50);
      }
      logs.push(log);
      return log;
    };

    // Round 1: a figure in a coat, then a typed note (fires at once: utterance end).
    let from = seen.length;
    draw(ring(500, 250, 55, 65), 600);
    await sleep(250);
    draw([[470, 320], [430, 700], [570, 700], [530, 320]], 900);
    await sleep(250);
    draw(line(430, 700, 420, 950), 400);
    await sleep(250);
    draw(line(570, 700, 580, 950), 400);
    await sleep(250);
    const pen1 = draw(line(450, 360, 380, 600), 400).points.at(-1)!.t;
    note("a tall thin man in a long dark coat, charcoal drawing");
    const gpuWarming = await waitFor((m) => m.type === "gpu" && m.state === "warming", 10_000, from);
    await roundAfter("1: figure + note", from, pen1);

    // Round 2: pen only, a hat (fast option expected).
    await sleep(4500);
    from = seen.length;
    draw(line(400, 190, 600, 190), 300);
    await sleep(200);
    const pen2 = draw([[450, 190], [455, 110], [545, 110], [550, 190]], 500).points.at(-1)!.t;
    await roundAfter("2: hat, pen only", from, pen2);

    // Round 3: a dog at his feet, with a note.
    await sleep(4500);
    from = seen.length;
    draw(ring(720, 900, 70, 45), 600);
    await sleep(200);
    const pen3 = draw(line(680, 860, 660, 800), 200).points.at(-1)!.t;
    note("a small scruffy dog at his feet");
    const r3 = await roundAfter("3: dog + note", from, pen3);

    // Pick slot 0 of round 3: a round of small variations on it.
    await sleep(4500);
    from = seen.length;
    const picked = r3.round.options.find((_, i) => r3.images[i]) ?? r3.round.options[0]!;
    send({ type: "option.pick", optionId: picked.id, opacity: 1 });
    await roundAfter("4: after pick", from, Date.now());

    // A new stroke on the picked image: a moon, with a note.
    await sleep(4500);
    from = seen.length;
    const pen5 = draw(ring(820, 150, 45, 45), 500, "#F2C200").points.at(-1)!.t;
    note("add a crescent moon in the sky");
    await roundAfter("5: moon on the pick", from, pen5);

    // Lasso around the hat with a note: inpaint.
    await sleep(4500);
    from = seen.length;
    const t = Date.now();
    send({ type: "selection.add", selection: { id: "sel_hat", pageId, polygon: ring(500, 150, 130, 70).map(([x, y]) => ({ x, y })), t0: t - 800, t1: t } });
    note("make the hat bright red felt", t + 200);
    const r6 = await roundAfter("6: lasso + note (inpaint)", from, t);

    // Let the worker go cold so the idle tail is in the session's spend.
    const cold = await waitFor((m) => m.type === "gpu" && m.state === "cold", 420_000, seen.length - 1).catch(() => undefined);
    const s = app.store.get(id)!;
    const timings = readFileSync(join(s.dir, "timings.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as RoundTimings);

    mkdirSync(shots, { recursive: true });
    const L: string[] = [`# Live loop v2, end-to-end run (${new Date().toISOString().slice(0, 16)} UTC)`, ""];
    L.push("Real director (Claude Haiku 5.5) and RunPod endpoint, one scripted web client over the WebSocket on a separate port. Times are ms on the Mac. \"pen lift\" is the end of the round's last stroke (or the pick, or the lasso).");
    L.push("");
    L.push(`GPU: warming at first stroke (+${gpuWarming.at - pen1 + 1500} ms after the stroke started), ${cold ? `cold again at ${new Date(cold.at).toISOString().slice(11, 19)}` : "did not report cold within 7 min"}.`);
    L.push("");
    L.push("| Round | Mode | Fast | Pen lift to fire | to director | to first option | to all options | GPU ms per option | Director ms / A$ |");
    L.push("|---|---|---|---|---|---|---|---|---|");
    for (const lg of logs) {
      const tm = timings.find((x) => x.roundId === lg.round.id);
      const rel = (x?: number | null) => (x == null ? "-" : `${x - lg.penUpAt}`);
      const readies = lg.ready.filter((x): x is number => x !== null);
      L.push(
        `| ${lg.label} | ${lg.round.mode} | ${tm?.fast ? "yes" : "no"} | ${rel(tm?.fireAt)} | ${rel(tm?.directorAt)} | ${rel(Math.min(...readies))} | ${rel(Math.max(...readies))} | ${tm?.gpuMs.map((g) => g ?? "-").join(" / ")} | ${tm?.director ? `${tm.director.ms} / ${tm.director.costAud.toFixed(5)}` : "-"} |`,
      );
    }
    L.push("");
    L.push(`Session spend (budget guard, after the worker went cold): A$${s.state.budget.sessionAud.toFixed(4)}. Director total A$${timings.reduce((a, x) => a + (x.director?.costAud ?? 0), 0).toFixed(4)}.`);
    for (const [i, lg] of logs.entries()) {
      L.push("", `## Round ${lg.label} (e-live-r${i + 1}.jpg)`);
      lg.prompts.forEach((p, slot) => L.push(`- Slot ${slot}: ${p ?? "(failed)"}`));
      // sheet: what the director saw, then the options by slot
      const ctxPng = readFileSync(join(s.dir, "snapshots", readdirLatest(s.dir, lg.round.t)));
      const imgs = await Promise.all([ctxPng, ...lg.images.map((im) => (im ? readFileSync(join(s.dir, im)) : undefined))].map((b) => (b ? loadImage(b) : undefined)));
      const h = 420;
      const widths = imgs.map((im) => (im ? Math.round((im.width / im.height) * h) : h * 0.75));
      const c = createCanvas(widths.reduce((a, b) => a + b + 8, 8), h + 16);
      const g = c.getContext("2d");
      g.fillStyle = "#FFFFFF";
      g.fillRect(0, 0, c.width, c.height);
      let x = 8;
      imgs.forEach((im, j) => {
        if (im) g.drawImage(im, x, 8, widths[j]!, h);
        x += widths[j]! + 8;
      });
      writeFileSync(join(shots, `e-live-r${i + 1}.jpg`), await c.encode("jpeg", 85));
    }
    writeFileSync(join(shots, "e-live.md"), L.join("\n") + "\n");
    ws.close();
    await app.close();
    expect(logs).toHaveLength(6);
    expect(r6.round.mode).toBe("inpaint");
  });
});

/** Newest snapshot written at or before the round started. */
function readdirLatest(dir: string, t: number): string {
  const snaps = readdirSync(join(dir, "snapshots"))
    .map((f) => ({ f, m: statSync(join(dir, "snapshots", f)).mtimeMs }))
    .filter((x) => x.m <= t + 50)
    .sort((a, b) => b.m - a.m);
  return snaps[0]!.f;
}
