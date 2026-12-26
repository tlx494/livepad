#!/usr/bin/env node
// Report on one recorded LivePad session, from what the server wrote to disk:
//   node tools/session-report.mjs <sessionId> [--data <dir>] [--replay] [--json]
// Prints latency medians (timings.jsonl), rounds fired, spend, speech-to-text
// word error rate against his corrected transcript (his edits are the
// reference: an edited segment's final text is right, an unedited one is
// taken as right), and the pen-to-speech lag of the fused intents.
// --replay also runs the session's audio through both Apple modules of the
// livepad-stt sidecar (speech = the live engine, dictation = Builder D's
// runner-up), raw (no glossary fix), and compares their word error rates.
// Reads only; nothing is played aloud.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");

// ---------- small stats ----------
export const median = (xs) => quantile(xs, 0.5);
export function quantile(xs, q) {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return undefined;
  const i = (v.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return Math.round(v[lo] + (v[hi] - v[lo]) * (i - lo));
}

// ---------- word error rate ----------
export const normWords = (s) =>
  s
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

/** Word-level edit distance between reference and hypothesis word lists. */
export function editDistance(ref, hyp) {
  const d = Array.from({ length: ref.length + 1 }, (_, i) => [i, ...new Array(hyp.length).fill(0)]);
  for (let j = 1; j <= hyp.length; j++) d[0][j] = j;
  for (let i = 1; i <= ref.length; i++)
    for (let j = 1; j <= hyp.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1));
  return d[ref.length][hyp.length];
}

export function wer(refText, hypText) {
  const r = normWords(refText);
  const h = normWords(hypText);
  return { errors: editDistance(r, h), words: r.length, wer: r.length ? editDistance(r, h) / r.length : 0 };
}

// ---------- reading a session ----------
const readJsonl = (p) =>
  existsSync(p)
    ? readFileSync(p, "utf8")
        .split("\n")
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l))
    : [];

export function loadSession(dataDir, id) {
  const dir = join(dataDir, id);
  if (!existsSync(join(dir, "session.json"))) throw new Error(`no session ${id} in ${dataDir}`);
  return {
    dir,
    meta: JSON.parse(readFileSync(join(dir, "session.json"), "utf8")),
    events: readJsonl(join(dir, "events.jsonl")),
    timings: readJsonl(join(dir, "timings.jsonl")),
  };
}

/** Speech segments: what recognition said first, and the reference (his edit when he made one). */
export function transcriptPairs(events) {
  const segs = new Map();
  for (const e of events) {
    if (e.type !== "transcript.final") continue;
    const s = e.segment;
    if (s.src === "typed") continue;
    const cur = segs.get(s.id);
    if (!cur) segs.set(s.id, { id: s.id, t0: s.t0, recognised: s.text, reference: s.text, edited: !!s.edited });
    else if (s.edited) Object.assign(cur, { reference: s.text, edited: true });
    else if (!cur.edited) Object.assign(cur, { recognised: s.text, reference: s.text });
  }
  return [...segs.values()].sort((a, b) => a.t0 - b.t0);
}

/** Pen-to-speech lag per speech+pen intent: first word start minus first pen point (pen leads speech when positive). */
export function penSpeechLags(events) {
  const strokes = new Map();
  const segs = new Map();
  const intents = new Map();
  for (const e of events) {
    if (e.type === "op" && e.op.type === "stroke.add") strokes.set(e.op.stroke.id, e.op.stroke);
    if (e.type === "transcript.final") segs.set(e.segment.id, e.segment);
    if (e.type === "intents") for (const it of e.intents) intents.set(it.id, it);
  }
  const out = [];
  for (const it of intents.values()) {
    if (it.kind !== "speech+pen") continue;
    const pen = Math.min(...it.strokeIds.map((id) => strokes.get(id)?.points[0]?.t ?? Infinity));
    const sp = Math.min(...it.segmentIds.map((id) => segs.get(id)?.t0 ?? Infinity));
    if (Number.isFinite(pen) && Number.isFinite(sp) && segs.get(it.segmentIds[0])?.src !== "typed") out.push({ intent: it.id, lagMs: sp - pen, summary: it.summary });
  }
  return out;
}

export function latency(timings) {
  const by = (mode) => timings.filter((t) => t.mode === mode);
  const rel = (t, k, from = "fireAt") => (t[k] != null && t[from] != null ? t[k] - t[from] : undefined);
  const row = (ts) => ({
    rounds: ts.length,
    fireToFirst: median(ts.map((t) => rel(t, "firstOptionAt"))),
    fireToAll: median(ts.map((t) => rel(t, "allOptionsAt"))),
    // pen lift counts only for rounds the pen started (fired within 3 s of the last stroke)
    penToFirst: median(ts.filter((t) => t.penUpAt != null && t.fireAt - t.penUpAt < 3000).map((t) => rel(t, "firstOptionAt", "penUpAt"))),
    penToAll: median(ts.filter((t) => t.penUpAt != null && t.fireAt - t.penUpAt < 3000).map((t) => rel(t, "allOptionsAt", "penUpAt"))),
    director: median(ts.map((t) => t.director?.ms)),
    gpu: median(ts.flatMap((t) => t.gpuMs ?? [])),
    fast: ts.filter((t) => t.fast).length,
    failed: ts.reduce((a, t) => a + (t.failed ?? 0), 0),
  });
  return { live: row(by("live")), liveFast: row(by("live").filter((t) => t.fast)), liveFirstOnPage: row(by("live").filter((t) => !t.fast)), refine: row(by("refine")), inpaint: row(by("inpaint")) };
}

export function spend(events, timings) {
  const budgets = events.filter((e) => e.type === "budget");
  const last = budgets.at(-1)?.budget;
  const director = timings.reduce((a, t) => a + (t.director?.costAud ?? 0), 0);
  return { sessionAud: last?.sessionAud ?? 0, directorAud: director, gpuAud: (last?.sessionAud ?? 0) - director };
}

// ---------- replay ----------
const STT_BIN = join(repo, "stt", "apple", ".build", "release", "livepad-stt");

function glossaryHints(project) {
  const p = join(repo, "server", "glossary", `${project}.txt`);
  return existsSync(p)
    ? readFileSync(p, "utf8")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#"))
    : [];
}

/** 16 kHz mono PCM16 bytes of a mic recording (WAV or the AAC it became). */
export function pcmOf(file) {
  let wav = file;
  let tmp;
  if (file.endsWith(".m4a")) {
    tmp = mkdtempSync(join(tmpdir(), "livepad-rep-"));
    wav = join(tmp, "a.wav");
    execFileSync("/usr/bin/afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", file, wav]);
  }
  const b = readFileSync(wav);
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  let o = 12;
  while (o + 8 <= b.length) {
    const id = b.toString("ascii", o, o + 4);
    const n = b.readUInt32LE(o + 4);
    if (id === "data") return b.subarray(o + 8, Math.min(b.length, o + 8 + n));
    o += 8 + n + (n % 2);
  }
  throw new Error(`no data chunk in ${file}`);
}

/** Runs the sidecar over PCM as fast as it reads; resolves with the final segments (times are offsets into the stream). */
export function transcribe(pcm, module, hints) {
  return new Promise((ok, fail) => {
    const args = ["--locale", "en-AU", "--module", module, "--endpoint-ms", module === "dictation" ? "500" : "0", "--pad-ms", "300"];
    if (hints.length) args.push("--hints", hints.join(","));
    const p = spawn(STT_BIN, args, { stdio: ["pipe", "pipe", "ignore"] });
    const finals = [];
    let buf = "";
    p.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        try {
          const m = JSON.parse(line);
          if (m.type === "final") finals.push(m);
        } catch {
          /* not JSON */
        }
      }
    });
    p.on("error", fail);
    p.on("close", () => ok(finals));
    p.stdin.end(pcm);
  });
}

export async function replay(dir, project, reference) {
  const audioDir = join(dir, "audio");
  if (!existsSync(audioDir) || !existsSync(STT_BIN)) return undefined;
  const files = readdirSync(audioDir)
    .filter((f) => /\.(wav|m4a)$/.test(f))
    .map((f) => join(audioDir, f));
  if (!files.length) return undefined;
  const hints = glossaryHints(project);
  const out = {};
  for (const module of ["speech", "dictation"]) {
    const t0 = Date.now();
    let text = "";
    for (const f of files) text += " " + (await transcribe(pcmOf(f), module, hints)).map((x) => x.text).join(" ");
    out[module] = { ...wer(reference, text), text: text.trim(), ms: Date.now() - t0 };
  }
  return out;
}

// ---------- the report ----------
export async function sessionReport(id, { dataDir = join(repo, "data"), doReplay = false } = {}) {
  const s = loadSession(dataDir, id);
  const pairs = transcriptPairs(s.events);
  const reference = pairs.map((p) => p.reference).join(" ");
  const live = wer(reference, pairs.map((p) => p.recognised).join(" "));
  const lags = penSpeechLags(s.events);
  const r = {
    id,
    title: s.meta.title,
    project: s.meta.project,
    latency: latency(s.timings),
    rounds: s.timings.reduce((a, t) => ((a[t.mode] = (a[t.mode] ?? 0) + 1), a), {}),
    roundsStarted: s.events.filter((e) => e.type === "round.started").length,
    superseded: s.events.filter((e) => e.type === "option.failed" && /superseded/.test(e.reason ?? "")).length,
    spend: spend(s.events, s.timings),
    stt: { ...live, segments: pairs.length, edited: pairs.filter((p) => p.edited).length, pairs },
    lags: { n: lags.length, median: median(lags.map((l) => l.lagMs)), p10: quantile(lags.map((l) => l.lagMs), 0.1), p90: quantile(lags.map((l) => l.lagMs), 0.9), all: lags },
  };
  if (doReplay) r.replay = await replay(s.dir, s.meta.project, reference);
  return r;
}

const ms = (x) => (x == null ? "-" : `${(x / 1000).toFixed(2)} s`);

export function formatReport(r) {
  const L = [];
  L.push(`Session ${r.id} "${r.title}"${r.project ? ` (${r.project})` : ""}`);
  L.push("");
  L.push("| Rounds | n | fire to first | fire to all | pen lift to first | pen lift to all | director | GPU per option | fast | failed |");
  L.push("|---|---|---|---|---|---|---|---|---|---|");
  const rows = [
    ["live, all", r.latency.live],
    ["live, fast slot 0", r.latency.liveFast],
    ["live, first on page", r.latency.liveFirstOnPage],
    ["refine", r.latency.refine],
    ["inpaint", r.latency.inpaint],
  ];
  for (const [k, v] of rows) if (v.rounds) L.push(`| ${k} | ${v.rounds} | ${ms(v.fireToFirst)} | ${ms(v.fireToAll)} | ${ms(v.penToFirst)} | ${ms(v.penToAll)} | ${ms(v.director)} | ${ms(v.gpu)} | ${v.fast} | ${v.failed} |`);
  L.push("");
  L.push(`Gates (warm): first option under 4 s after pen lift: ${gate(r.latency.live.penToFirst, 4000)}; all options under 8 s: ${gate(r.latency.live.penToAll, 8000)}.`);
  L.push(`Rounds started: ${r.roundsStarted} (${Object.entries(r.rounds).map(([k, v]) => `${v} ${k}`).join(", ")}); options superseded by a newer round: ${r.superseded}.`);
  L.push(`Spend: A$${r.spend.sessionAud.toFixed(2)} on the session's budget (director A$${r.spend.directorAud.toFixed(4)}, the rest GPU warm time).`);
  L.push("");
  L.push(`Speech to text: ${r.stt.segments} segments, ${r.stt.edited} corrected by him. WER of the live transcript against his corrections: ${(r.stt.wer * 100).toFixed(1)} % (${r.stt.errors}/${r.stt.words} words).`);
  for (const p of r.stt.pairs.filter((x) => x.edited)) L.push(`- heard "${p.recognised}" -> corrected "${p.reference}"`);
  if (r.replay) {
    for (const [m, v] of Object.entries(r.replay)) L.push(`- replay, ${m} module (no glossary fix): WER ${(v.wer * 100).toFixed(1)} % (${v.errors}/${v.words}), ${v.ms} ms`);
  }
  L.push("");
  L.push(`Pen-to-speech lag (speech start minus pen start, speech+pen intents): n ${r.lags.n}, median ${ms(r.lags.median)}, p10 ${ms(r.lags.p10)}, p90 ${ms(r.lags.p90)}.`);
  for (const l of r.lags.all) L.push(`- ${l.intent}: ${ms(l.lagMs)}${l.summary ? ` (${l.summary})` : ""}`);
  const bad = r.stt.wer > 0.12 || r.stt.pairs.some((p) => p.edited && /reedmen|meg berry|juggling woman|gardener/i.test(p.reference) && !/reedmen|meg berry|juggling woman|gardener/i.test(p.recognised));
  L.push("");
  L.push(
    bad
      ? "Recommendation: word error rate over 12 % or names wrong. Next: switch to the dictation module (config.stt.module = \"dictation\", endpointMs 500) if its replay WER is lower; otherwise build recognition on the phone (ML Kit GenAI, reserved stt.segment)."
      : "Recommendation: speech recognition is good enough on this session; keep the speech module.",
  );
  return L.join("\n");
}

const gate = (v, max) => (v == null ? "no data" : `${ms(v)} ${v < max ? "PASS" : "FAIL"}`);

// ---------- CLI ----------
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const id = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--data");
  if (!id) {
    console.error("usage: node tools/session-report.mjs <sessionId> [--data <dir>] [--replay] [--json]");
    process.exit(2);
  }
  const di = args.indexOf("--data");
  const r = await sessionReport(id, { dataDir: di >= 0 ? args[di + 1] : join(repo, "data"), doReplay: args.includes("--replay") });
  console.log(args.includes("--json") ? JSON.stringify(r, null, 2) : formatReport(r));
}
