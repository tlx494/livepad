#!/usr/bin/env node
/* global process, setTimeout */
// Fake livepad-stt for tests: prints canned JSON lines instead of recognising.
// FAKE_MODE:
//   normal  ready; after the first 3200 bytes a partial; on stdin end a final, then exit
//   crash   ready; after 6400 bytes a final "make the" and exit code 1 (unless FAKE_FLAG file exists: then normal)
//   slow    waits FAKE_READY_MS before ready
//   error   prints an error line and exits 3
import { existsSync, writeFileSync } from "node:fs";

const mode = process.env.FAKE_MODE ?? "normal";
const flag = process.env.FAKE_FLAG;
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
process.stderr.write(`fake sidecar args ${JSON.stringify(process.argv.slice(2))}\n`);
if (process.env.FAKE_ARGS_FILE) writeFileSync(process.env.FAKE_ARGS_FILE, JSON.stringify(process.argv.slice(2)));

if (mode === "error") {
  out({ type: "error", text: "locale xx not supported" });
  process.exit(3);
}

let bytes = 0;
let partialSent = false;
const crashing = mode === "crash" && !(flag && existsSync(flag));

function begin() {
  out({ type: "ready" });
  process.stdin.on("data", (d) => {
    bytes += d.length;
    if (!partialSent && bytes >= 3200) {
      partialSent = true;
      out({ type: "partial", text: "make the" });
      out({ type: "partial", text: "make the reedmen" });
    }
    if (crashing && bytes >= 6400) {
      if (flag) writeFileSync(flag, "crashed");
      out({ type: "final", text: "make the", words: [{ w: "make", t0: 100, t1: 200 }, { w: "the", t0: 200, t1: 260 }] });
      process.exit(1);
    }
  });
  process.stdin.on("end", () => {
    const ms = Math.round((bytes / 2 / 16000) * 1000);
    out({ type: "final", text: "make the Reedmen taller", words: [
      { w: "make", t0: 100, t1: 200 }, { w: "the", t0: 200, t1: 260 },
      { w: "Reedmen", t0: 260, t1: 600 }, { w: "taller", t0: 600, t1: Math.max(700, ms) },
    ] });
    process.exit(0);
  });
}

if (mode === "slow") setTimeout(begin, Number(process.env.FAKE_READY_MS ?? 300));
else begin();
