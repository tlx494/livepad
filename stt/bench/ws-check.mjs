#!/usr/bin/env node
// End-to-end check of the server's mic path: creates a market-day session,
// streams the first N phrases of a benchmark file as LPA1 frames over the
// WebSocket at real-time pace, and compares the session times of the
// transcript.final words with where the phrases were placed.
//   node stt/bench/ws-check.mjs --port 7790 --config-dir <dir> [--file short] [--phrases 3]
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, "..", "..", "server", "package.json"));
const WebSocket = require("ws");

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("port", "7790"));
const configDir = arg("config-dir");
const file = arg("file", "short");
const n = Number(arg("phrases", "3"));
const token = readFileSync(join(configDir, "token"), "utf8").trim();
const manifest = JSON.parse(readFileSync(join(here, "out", `${file}.json`), "utf8"));
const raw = readFileSync(join(here, "out", `${file}.raw`));
const pcm = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
const phrases = manifest.phrases.slice(0, n);
const feedMs = phrases[n - 1].endMs + 2500;

function frame(t, seq, chunk) {
  const out = Buffer.alloc(16 + chunk.length * 2);
  out.write("LPA1", 0, "ascii");
  out.writeBigInt64LE(BigInt(Math.round(t)), 4);
  out.writeUInt32LE(seq, 12);
  for (let i = 0; i < chunk.length; i++) out.writeInt16LE(chunk[i], 16 + i * 2);
  return out;
}

const base = `http://127.0.0.1:${port}`;
const res = await fetch(`${base}/api/sessions`, {
  method: "POST",
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  body: JSON.stringify({ title: "stt check", project: "market-day" }),
});
const session = await res.json();
const sessionId = session.id ?? session.session?.id;
console.log(`session ${sessionId} (${res.status})`);

const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
const partials = [];
const finals = [];
let T0 = 0;
ws.on("message", (data, isBinary) => {
  if (isBinary) return;
  const m = JSON.parse(String(data));
  if (m.type === "transcript.partial") partials.push({ at: Date.now() - T0, seg: m.segment });
  if (m.type === "transcript.final") finals.push({ at: Date.now() - T0, seg: m.segment });
});
await new Promise((r) => ws.once("open", r));
ws.send(JSON.stringify({ v: 1, type: "hello", role: "phone", clientId: "stt-check", sessionId, clientMono: performance.now() }));
await new Promise((r) => setTimeout(r, 300));
ws.send(JSON.stringify({ v: 1, type: "mic.state", on: true }));

T0 = Date.now() + 100;
const chunk = 1600;
const frames = Math.ceil(feedMs / 100);
for (let k = 0; k < frames; k++) {
  const wait = T0 + (k + 1) * 100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  ws.send(frame(T0 + k * 100, k, pcm.subarray(k * chunk, (k + 1) * chunk)));
}
ws.send(JSON.stringify({ v: 1, type: "mic.state", on: false }));
await new Promise((r) => setTimeout(r, 3000));
ws.close();

console.log(`${partials.length} transcript.partial, ${finals.length} transcript.final`);
for (const f of finals) console.log(`final at +${f.at} ms: "${f.seg.text}" t0=${f.seg.t0 - T0} t1=${f.seg.t1 - T0} (ms after T0), ${f.seg.words.length} words`);
const words = finals.flatMap((f) => f.seg.words);
console.log("| phrase | placed start (ms after T0) | first word t0 | error ms | placed end | last word t1 | error ms |");
console.log("|---|---|---|---|---|---|---|");
for (const p of phrases) {
  const mine = words.filter((w) => {
    const mid = (w.t0 + w.t1) / 2 - T0;
    return mid >= p.startMs - 400 && mid <= p.endMs + 400;
  });
  if (!mine.length) {
    console.log(`| ${p.text} | ${Math.round(p.startMs)} | - | - | - | - | - |`);
    continue;
  }
  const a = mine[0].t0 - T0;
  const z = mine[mine.length - 1].t1 - T0;
  console.log(`| ${p.text} | ${Math.round(p.startMs)} | ${a} | ${Math.round(a - p.startMs)} | ${Math.round(p.endMs)} | ${z} | ${Math.round(z - p.endMs)} |`);
}
process.exit(0);
