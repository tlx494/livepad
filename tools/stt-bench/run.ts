// The benchmark itself; bench.mjs bundles and starts it, and documents the options.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { defaultConfig } from "../../server/src/config.js";
import { NamesStore } from "../../server/src/names/store.js";
import { AppleStt } from "../../server/src/providers/stt-apple.js";
import type { SttCallbacks, SttStream } from "../../server/src/providers/types.js";
import { readDeepgramKey } from "../../server/src/speech/cloud-stt.js";
import { DeepgramStream } from "../../server/src/speech/deepgram.js";
import { findRecordings, loadPcm } from "./audio.js";
import { deepgramCostAud, scoreRun, summarise, type RunEvent, type RunScore } from "./score.js";

const repo = process.env.LIVEPAD_BENCH_REPO!;
const cfg = defaultConfig({ ...process.env, LIVEPAD_STT_BIN: process.env.LIVEPAD_STT_BIN ?? join(repo, "stt", "apple", ".build", "release", "livepad-stt") });
// config.ts finds the repo from its own place, which a bundle does not have
cfg.dataDir = process.env.LIVEPAD_DATA_DIR ?? join(repo, "data");
cfg.stt.glossaryDir = join(repo, "server", "glossary");
const RATE = 16000;

const argv = process.argv.slice(2);
function take(name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const [, v] = argv.splice(i, 2);
  return v;
}
const stop = (m: string): never => {
  console.error(m);
  process.exit(1);
};

const project = take("project") ?? "market-day";
const namesFile = take("names");
const maxAud = Number(take("max-aud") ?? "0.50");
const engineArg = take("engines");
const sample = take("sample");
const folder = resolve(sample ?? argv[0] ?? stop("usage: node tools/stt-bench/bench.mjs <folder> (see the top of the file)"));

/** Test speech from the repo's phrase list, five phrases a file, rendered to files by `say`. */
function makeSample(dir: string): void {
  if (process.platform !== "darwin") stop("--sample needs the macOS `say` command");
  mkdirSync(dir, { recursive: true });
  const phrases = readFileSync(join(repo, "stt", "bench", "phrases.txt"), "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  for (let i = 0; i < phrases.length; i += 5) {
    const base = join(dir, `karen-${String(i / 5 + 1).padStart(2, "0")}`);
    const part = phrases.slice(i, i + 5);
    execFileSync("say", ["-v", "Karen", "-o", `${base}.aiff`, part.join(" [[slnc 900]] ")]);
    writeFileSync(`${base}.txt`, part.join("\n") + "\n");
  }
}

interface Engine {
  name: string;
  start(cb: SttCallbacks): SttStream;
}

const key = readDeepgramKey(cfg.configDir);
let spent = 0;
const failures: string[] = [];

function deepgram(name: string, hints: string[]): Engine {
  return {
    name,
    start: (cb) =>
      new DeepgramStream(
        {
          ...cfg.stt.deepgram,
          apiKey: key!,
          onTrouble: (t) => failures.push(`${name}: ${t}`),
          log: (m) => process.env.LIVEPAD_BENCH_LOG && console.error(m),
        },
        { ...cb, onCost: (a) => (spent += a) },
        { hints },
      ),
  };
}

function engines(names: string[]): Engine[] {
  const want = (engineArg ?? "deepgram,local").split(",").map((x) => x.trim());
  const out: Engine[] = [];
  for (const w of want) {
    if (w === "deepgram" || w === "deepgram-plain") {
      if (!key) console.error(`${w}: left out, no DEEPGRAM_API_KEY in ${join(cfg.configDir, "deepgram.env")}`);
      else out.push(deepgram(w, w === "deepgram" ? names : []));
    } else if (w === "local" || w === "apple") {
      if (process.platform !== "darwin" || !existsSync(cfg.stt.binary)) console.error(`local: left out, this computer has no engine of its own (${cfg.stt.binary})`);
      else {
        const apple = new AppleStt({ command: [cfg.stt.binary], locale: cfg.stt.locale, module: cfg.stt.module, endpointMs: cfg.stt.endpointMs });
        out.push({ name: "local (apple)", start: (cb) => apple.start(cb, { hints: names }) });
      }
    } else stop(`unknown engine ${w}`);
  }
  return out;
}

/** One recording into every engine at once, at real-time pace. */
async function play(pcm: Int16Array, list: Engine[]): Promise<RunEvent[][]> {
  let t0 = performance.now();
  const at = () => Math.round(performance.now() - t0);
  const events: RunEvent[][] = list.map(() => []);
  const streams = list.map((e, i) =>
    e.start({
      onPartial: (s) => events[i]!.push({ kind: "partial", id: s.id, atMs: at(), text: s.text }),
      onFinal: (s) => events[i]!.push({ kind: "final", id: s.id, atMs: at(), text: s.text, words: s.words }),
      onError: (e2) => failures.push(`${e.name}: ${String(e2)}`),
    }),
  );
  // let each engine connect or load, as it has by the time anyone has drawn a line
  const until = performance.now() + 10000;
  while (streams.some((s) => s.ready === false) && performance.now() < until) await new Promise((r) => setTimeout(r, 50));
  t0 = performance.now();
  const chunk = RATE / 10;
  const total = Math.ceil(pcm.length / chunk) + 20; // two seconds of silence after it
  for (let k = 0; k < total; k++) {
    const wait = t0 + (k + 1) * 100 - performance.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const part = k * chunk < pcm.length ? pcm.subarray(k * chunk, Math.min(pcm.length, (k + 1) * chunk)) : new Int16Array(chunk);
    for (const s of streams) s.write(part);
  }
  await Promise.all(streams.map((s) => s.end()));
  return events;
}

async function main() {
  if (sample) makeSample(folder);
  if (!existsSync(folder)) stop(`${folder} is not there`);
  const { pairs, noText } = findRecordings(folder);
  for (const f of noText) console.error(`${f}: left out, no text file beside it`);
  if (!pairs.length) stop(`no recording with a text file in ${folder}`);
  const list = [namesFile, join(folder, "names.txt")].find((f) => f && existsSync(f));
  const names = list
    ? readFileSync(list, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
    : new NamesStore(cfg.dataDir, cfg.stt.glossaryDir).hints(project);
  const eng = engines(names);
  if (!eng.length) stop("no engine to run");
  const audio = pairs.map((p) => ({ ...p, pcm: loadPcm(p.path) }));
  const seconds = audio.reduce((a, x) => a + x.pcm.length / RATE + 2, 0);
  const cost = deepgramCostAud(seconds, eng.filter((e) => e.name.startsWith("deepgram")).length, cfg.stt.deepgram.audPerHour);
  console.error(`${audio.length} recordings, ${Math.ceil(seconds / 60)} min, ${names.length} names; Deepgram about A$${cost.toFixed(3)}`);
  if (cost > maxAud) stop(`over --max-aud ${maxAud.toFixed(2)}: nothing sent`);

  const runs: RunScore[][] = eng.map(() => []);
  const files: unknown[] = [];
  for (const a of audio) {
    process.stderr.write(`${a.name} (${Math.round(a.pcm.length / RATE)} s)\n`);
    const events = await play(a.pcm, eng);
    const scored = events.map((e) => scoreRun(a.text, e, names));
    scored.forEach((s, i) => runs[i]!.push(s));
    files.push({ name: a.name, reference: a.text, engines: Object.fromEntries(eng.map((e, i) => [e.name, scored[i]])) });
  }

  const summary = Object.fromEntries(eng.map((e, i) => [e.name, summarise(runs[i]!)]));
  const pc = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)} %` : "-");
  const ms = (x: number) => (Number.isFinite(x) ? `${Math.round(x)} ms` : "-");
  console.log("| engine | word errors | names heard | first words after | final after (median / p90) |");
  console.log("|---|---|---|---|---|");
  for (const [n, s] of Object.entries(summary)) console.log(`| ${n} | ${pc(s.wer)} | ${s.heard}/${s.said} (${pc(s.nameRate)}) | ${ms(s.firstLagMedianMs)} | ${ms(s.finalLagMedianMs)} / ${ms(s.finalLagP90Ms)} |`);
  eng.forEach((e, i) => {
    const missed = runs[i]!.flatMap((r) => r.names.missed);
    if (missed.length) console.log(`${e.name} missed: ${[...new Set(missed)].join(", ")}`);
  });
  for (const f of new Set(failures)) console.log(`trouble: ${f}`);
  console.log(`Deepgram spend at list price: A$${spent.toFixed(3)}`);
  const out = join(folder, `stt-bench-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), seconds, names, summary, spentAud: spent, failures, files }, null, 1));
  console.log(out);
  process.exit(failures.length ? 2 : 0);
}

await main();
