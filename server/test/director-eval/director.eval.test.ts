// Director eval: 12 scripted scenes through the server's own renderer, fusion
// and round preparation, then the director. By default each scene replays a
// recorded model response (offline, free). LIVEPAD_LIVE=1 calls Claude Haiku,
// re-records the responses and writes docs/reports/shots/e-director.md plus a
// sheet of what the model saw (e-director-scenes.jpg).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { afterAll, describe, expect, it } from "vitest";
import { defaultConfig } from "../../src/config.js";
import { BudgetGuard } from "../../src/live/budget.js";
import { RoundRunner } from "../../src/live/rounds.js";
import { anthropicCall, HaikuDirector, loadHaikuSettings, HAIKU_DEFAULTS, type DirectorCall, type DirectorReply } from "../../src/providers/director-haiku.js";
import { StubImageGen } from "../../src/providers/stub.js";
import type { DirectorOutput } from "../../src/providers/types.js";
import { SessionStore } from "../../src/session/store.js";
import { tempDir } from "../tmp.js";
import { scenes, type Scene } from "./scenes.js";

const here = dirname(fileURLToPath(import.meta.url));
const recorded = join(here, "recorded");
const shots = join(here, "..", "..", "..", "docs", "reports", "shots");
const LIVE = process.env.LIVEPAD_LIVE === "1";

/** Every prompt must tell the image model to keep the layout or to drop sketch lines and markup. */
const CLEANUP = /(keep|preserv|maintain|retain|same|match).{0,60}(layout|composition|position|placement|framing)|(remov|no |without|clean|eras|drop|omit|hide).{0,60}(sketch|line|markup|mark|annotation|box|label|stroke|scribbl|pencil)/i;

interface Row {
  scene: Scene;
  out?: DirectorOutput;
  error?: string;
  ms: number;
  mode: string;
  intentsBefore: string[];
  boxed: Buffer;
  crop: boolean;
  failures: string[];
}
const rows: Row[] = [];

function replay(name: string): DirectorCall {
  return async () => {
    const f = join(recorded, `${name}.json`);
    if (!existsSync(f)) throw new Error(`no recording for ${name}: run with LIVEPAD_LIVE=1 once`);
    return JSON.parse(readFileSync(f, "utf8")) as DirectorReply;
  };
}

function recordingCall(name: string, real: DirectorCall): DirectorCall {
  return async (req, opts) => {
    const r = await real(req, opts);
    mkdirSync(recorded, { recursive: true });
    writeFileSync(join(recorded, `${name}.json`), JSON.stringify(r, null, 2) + "\n");
    return r;
  };
}

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

function check(scene: Scene, mode: string, n: number, out: DirectorOutput): string[] {
  const f: string[] = [];
  const ps = out.prompts;
  if (scene.expect.mode && mode !== scene.expect.mode) f.push(`mode ${mode}, wanted ${scene.expect.mode}`);
  if (ps.length !== n) f.push(`${ps.length} prompts, wanted ${n}`);
  if (!out.brief || words(out.brief) > 40) f.push("brief missing or over 40 words");
  ps.forEach((p, i) => {
    if (words(p) > HAIKU_DEFAULTS.maxPromptWords + 20) f.push(`slot ${i} over ${HAIKU_DEFAULTS.maxPromptWords} words plus the cleanup sentence`);
    if (!CLEANUP.test(p)) f.push(`slot ${i} does not ask to keep the layout / remove sketch lines`);
  });
  if (ps.length > 1 && new Set(ps).size < ps.length) f.push("duplicate prompts");
  for (const re of scene.expect.slot0) if (!re.test(ps[0] ?? "")) f.push(`slot 0 lacks ${re}`);
  for (const re of scene.expect.every ?? []) ps.forEach((p, i) => !re.test(p) && f.push(`slot ${i} lacks ${re}`));
  for (const re of scene.expect.never ?? []) ps.forEach((p, i) => re.test(p) && f.push(`slot ${i} has ${re}`));
  if (!out.intents?.length || out.intents.some((x) => !x.summary)) f.push("intent summaries missing");
  return f;
}

describe("director eval" + (LIVE ? " (live Claude Haiku)" : " (recorded)"), () => {
  const thinking = process.env.LIVEPAD_DIRECTOR_THINKING === "off" ? ("off" as const) : HAIKU_DEFAULTS.thinking;
  const settings = LIVE ? loadHaikuSettings(defaultConfig().configDir, { thinking }) : { ...HAIKU_DEFAULTS, apiKey: "replay" };
  const real = LIVE ? anthropicCall(settings.apiKey) : undefined;

  for (const scene of scenes) {
    it(scene.name, async () => {
      const dir = tempDir("livepad-eval-");
      const cfg = defaultConfig({ LIVEPAD_DATA_DIR: dir });
      const store = new SessionStore(dir);
      const budget = new BudgetGuard({ sessionAud: 3, dayAud: 8 }, join(dir, "budget-day.json"));
      const call = LIVE ? recordingCall(scene.name, real!) : replay(scene.name);
      const director = new HaikuDirector(settings, call);
      const runner = new RoundRunner(cfg, director, new StubImageGen(1), budget);
      const s = store.create(scene.project ? { title: scene.name, project: scene.project } : { title: scene.name });
      await scene.build({ s, runner, T: Date.now() - 60_000 });
      const { mode, n, input } = await runner.prepare(s);
      const row: Row = { scene, ms: 0, mode, intentsBefore: input.intents.map((i) => i.summary ?? ""), boxed: input.boxedPng, crop: !!input.cropPng, failures: [] };
      rows.push(row);
      const t0 = performance.now();
      try {
        row.out = await director.direct(input);
      } catch (e) {
        row.error = String((e as Error).message ?? e);
      }
      row.ms = performance.now() - t0;
      expect(row.error).toBeUndefined();
      row.failures = check(scene, mode, n, row.out!);
      expect(row.failures).toEqual([]);
    }, 30_000);
  }

  afterAll(async () => {
    if (!LIVE) return;
    mkdirSync(shots, { recursive: true });
    writeFileSync(join(shots, "e-director.md"), report());
    writeFileSync(join(shots, "e-director-scenes.jpg"), await sheet());
  });
});

const median = (xs: number[]) => {
  const v = [...xs].sort((a, b) => a - b);
  return v.length ? (v.length % 2 ? v[(v.length - 1) / 2]! : (v[v.length / 2 - 1]! + v[v.length / 2]!) / 2) : NaN;
};

function report(): string {
  const ok = rows.filter((r) => r.out);
  const lat = ok.map((r) => r.ms);
  const cost = ok.map((r) => r.out!.costAud);
  const tin = ok.map((r) => r.out!.usage?.inputTokens ?? 0);
  const tout = ok.map((r) => r.out!.usage?.outputTokens ?? 0);
  const L: string[] = [];
  L.push(`# Director eval, live run (${new Date().toISOString().slice(0, 16)} UTC)`);
  L.push("");
  L.push(`Model ${HAIKU_DEFAULTS.model}, effort ${HAIKU_DEFAULTS.effort}, thinking ${process.env.LIVEPAD_DIRECTOR_THINKING === "off" ? "off" : HAIKU_DEFAULTS.thinking}, max_tokens ${HAIKU_DEFAULTS.maxTokens}. Written by \`LIVEPAD_LIVE=1 npx vitest run test/director-eval\`.`);
  L.push("");
  L.push(`- Scenes: ${rows.length}; passed all checks: ${rows.filter((r) => r.out && r.failures.length === 0).length}; errors: ${rows.filter((r) => r.error).length}`);
  L.push(`- Latency per call: median ${Math.round(median(lat))} ms, min ${Math.round(Math.min(...lat))} ms, max ${Math.round(Math.max(...lat))} ms`);
  L.push(`- Tokens per call: median ${median(tin)} in, ${median(tout)} out`);
  L.push(`- Cost per call: median A$${median(cost).toFixed(5)}; whole run A$${cost.reduce((a, b) => a + b, 0).toFixed(4)}`);
  L.push("");
  L.push("What the model saw for each scene: `e-director-scenes.jpg` (annotated snapshot, numbered left to right, top to bottom).");
  for (const r of rows) {
    L.push("");
    L.push(`## ${r.scene.name}`);
    L.push(`${r.scene.what}. Mode ${r.mode}${r.crop ? ", with close-up" : ""}. ${Math.round(r.ms)} ms${r.out ? `, ${r.out.usage?.inputTokens} in / ${r.out.usage?.outputTokens} out, A$${r.out.costAud.toFixed(5)}` : ""}.`);
    if (r.error) {
      L.push(`- ERROR: ${r.error}`);
      continue;
    }
    L.push(`- Checks: ${r.failures.length ? r.failures.join("; ") : "all passed"}`);
    L.push(`- Brief: ${r.out!.brief}`);
    r.out!.prompts.forEach((p, i) => L.push(`- Slot ${i}: ${p}`));
    r.out!.intents?.forEach((it, i) => L.push(`- I${i + 1}: ${r.intentsBefore[i]} -> ${it.summary}`));
  }
  return L.join("\n") + "\n";
}

async function sheet(): Promise<Buffer> {
  const cols = 4;
  const cell = 300;
  const rowsN = Math.ceil(rows.length / cols);
  const c = createCanvas(cols * cell, rowsN * cell * 1.34);
  const g = c.getContext("2d");
  g.fillStyle = "#FFFFFF";
  g.fillRect(0, 0, c.width, c.height);
  for (const [i, r] of rows.entries()) {
    const img = await loadImage(r.boxed);
    const ch = cell * 1.34;
    const f = Math.min((cell - 8) / img.width, (ch - 28) / img.height);
    const x = (i % cols) * cell;
    const y = Math.floor(i / cols) * ch;
    g.drawImage(img, x + 4, y + 24, img.width * f, img.height * f);
    g.strokeStyle = "#999999";
    g.strokeRect(x + 4, y + 24, img.width * f, img.height * f);
    g.fillStyle = "#111111";
    g.font = "bold 14px Helvetica";
    g.fillText(r.scene.name, x + 6, y + 17);
  }
  return c.encode("jpeg", 82);
}
