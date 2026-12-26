// Benchmark runner: feeds a test file (build.mjs) to an Stt implementation at
// real-time pace in 100 ms chunks, records partials and finals with the audio
// time at which they arrived, samples the engine's CPU and memory, and scores
// the run (metrics.ts). Started by bench.mjs, which bundles this file first.
//
//   node stt/bench/bench.mjs --engine apple --file short [--hints on|off]
//        [--module speech|dictation] [--endpoint-ms 600] [--label name] [--speed 1]
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AppleStt } from "../../server/src/providers/stt-apple.js";
import { loadGlossary } from "../../server/src/providers/stt-glossary.js";
import type { Stt } from "../../server/src/providers/types.js";
import { median, pct, score, type BenchEvent, type Manifest } from "./metrics.js";

// bundled to stt/bench/out/run.mjs
const here = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(here, "..", "..");

function arg(name: string, def: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : def;
}

const engine = arg("engine", "apple");
const file = arg("file", "short");
const hintsOn = arg("hints", "on") === "on";
const module = arg("module", "speech") as "speech" | "dictation";
const endpointMs = Number(arg("endpoint-ms", "0"));
const padMs = Number(arg("pad-ms", "300"));
const speed = Number(arg("speed", "1"));
const label = arg("label", `${engine}-${module}-${file}-hints${hintsOn ? "on" : "off"}-ep${endpointMs}-pad${padMs}`);

const manifest = JSON.parse(readFileSync(join(here, "out", `${file}.json`), "utf8")) as Manifest;
const raw = readFileSync(join(here, "out", `${file}.raw`));
const pcm = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
const glossary = loadGlossary(join(repo, "server", "glossary"), "market-day");

async function makeStt(): Promise<Stt> {
  if (engine === "apple") {
    return new AppleStt({
      command: [join(repo, "stt", "apple", ".build", "release", "livepad-stt")],
      locale: "en-AU",
      module,
      endpointMs,
      padMs,
      log: (m) => process.stderr.write(m + "\n"),
    });
  }
  throw new Error(`unknown engine ${engine}`);
}

// ---- CPU and memory of the engine ----
function cpuSeconds(t: string): number {
  // ps time: [[dd-]hh:]mm:ss.ss
  const parts = t.trim().split(":").map(Number);
  return parts.reduce((a, b) => a * 60 + b, 0);
}

function enginePids(): number[] {
  const out = execFileSync("ps", ["-A", "-o", "pid=,ppid=,comm="], { encoding: "utf8" });
  const pids: number[] = [];
  for (const l of out.split("\n")) {
    const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
    if (!m) continue;
    const [, pid, ppid, comm] = m;
    if (Number(ppid) === process.pid || /localspeechrecognition/.test(comm!)) pids.push(Number(pid));
  }
  if (engine === "sherpa") pids.push(process.pid);
  return pids;
}

interface Usage {
  cpu: Map<number, number>;
  rssMb: number;
}

function usage(pids: number[]): Usage {
  const cpu = new Map<number, number>();
  let rss = 0;
  if (!pids.length) return { cpu, rssMb: 0 };
  let out = "";
  try {
    out = execFileSync("ps", ["-o", "pid=,rss=,time=", "-p", pids.join(",")], { encoding: "utf8" });
  } catch (e) {
    out = (e as { stdout?: string }).stdout ?? "";
  }
  for (const l of out.split("\n")) {
    const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)$/);
    if (!m) continue;
    cpu.set(Number(m[1]), cpuSeconds(m[3]!));
    rss += Number(m[2]) / 1024;
  }
  return { cpu, rssMb: rss };
}

async function main() {
  const stt = await makeStt();
  const events: BenchEvent[] = [];
  const errors: string[] = [];
  let t0 = 0;
  const now = () => (performance.now() - t0) * speed;
  let readyAt = -1;
  const startUsage = usage(enginePids());
  const cpuStart = new Map(startUsage.cpu);
  t0 = performance.now();
  const stream = stt.start(
    {
      onPartial: (s) => events.push({ kind: "partial", atMs: Math.round(now()), text: s.text }),
      onFinal: (s) => events.push({ kind: "final", atMs: Math.round(now()), text: s.text, words: s.words }),
      onError: (e) => errors.push(String(e)),
      onReady: () => (readyAt = Math.round(now())),
    },
    { hints: hintsOn ? glossary : [] },
  );

  let peakRss = 0;
  const cpuLast = new Map<number, number>();
  const sample = () => {
    const u = usage(enginePids());
    peakRss = Math.max(peakRss, u.rssMb);
    for (const [pid, c] of u.cpu) cpuLast.set(pid, c);
  };
  const sampler = setInterval(sample, 2000);

  const chunk = 1600;
  const total = Math.ceil(pcm.length / chunk);
  for (let k = 0; k < total; k++) {
    const due = ((k + 1) * 100) / speed;
    const wait = t0 + due - performance.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    stream.write(pcm.subarray(k * chunk, Math.min(pcm.length, (k + 1) * chunk)));
    if (k % 600 === 0) process.stderr.write(`fed ${(k / 10).toFixed(0)} s / ${(total / 10).toFixed(0)} s\n`);
  }
  sample();
  const wallFeed = (performance.now() - t0) / 1000;
  await stream.end();
  clearInterval(sampler);
  sample();

  let cpuUsed = 0;
  for (const [pid, c] of cpuLast) {
    const s0 = cpuStart.get(pid) ?? 0;
    cpuUsed += c - s0;
  }
  const s = score(manifest, events, glossary);
  const result = {
    label,
    engine,
    module,
    file,
    hints: hintsOn,
    endpointMs,
    padMs,
    readyAtMs: readyAt,
    durationS: manifest.durationMs / 1000,
    wer: s.wer,
    refWords: s.refWords,
    partialLagMedianMs: median(s.partialLagMs),
    partialLagP90Ms: pct(s.partialLagMs, 0.9),
    missedPartials: s.missedPartials,
    finalLagMedianMs: median(s.finalLagMs),
    finalLagP90Ms: pct(s.finalLagMs, 0.9),
    startErrMedianMs: median(s.startErrMs),
    startErrP90Ms: pct(s.startErrMs, 0.9),
    startSignedFirst5: s.startSignedMs.slice(0, 5),
    startSignedLast5: s.startSignedMs.slice(-5),
    glossary: s.glossary,
    cpuCoresAvg: cpuUsed / wallFeed,
    peakRssMb: Math.round(peakRss),
    errors,
    hypothesis: s.hypothesis,
    events,
  };
  mkdirSync(join(here, "out", "results"), { recursive: true });
  writeFileSync(join(here, "out", "results", `${label}.json`), JSON.stringify(result, null, 1));
  const { events: _e, hypothesis: _h, ...brief } = result;
  console.log(JSON.stringify(brief, null, 1));
}

await main();
