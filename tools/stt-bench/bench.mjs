#!/usr/bin/env node
// Scores Deepgram against this computer's own speech engine on a folder of recordings.
//
//   node tools/stt-bench/bench.mjs <folder>           score every recording in the folder
//   node tools/stt-bench/bench.mjs --sample <folder>  fill the folder with test speech first (macOS `say`, to files, silent)
//
// The folder holds recordings (wav, m4a, aiff, ...) with what was really said in a text file of the
// same name: kitchen.m4a + kitchen.txt. LivePad's own mic recordings are data/<session>/audio/mic_*.m4a.
// Needs `npm ci` in server/ once. Recordings play into the engines at normal speed, without sound.
//
//   --names <file>      names to count, one a line (default: names.txt in the folder, else the project's)
//   --project <name>    project whose names are used (default market-day)
//   --engines <list>    of deepgram, deepgram-plain (no keyterms), local (default deepgram,local)
//   --max-aud <n>       stop before starting when Deepgram would cost more (default 0.50)
//
// Prints word errors, names heard, and how long the first words and the finals take; everything
// goes to <folder>/stt-bench-<time>.json. The key comes from ~/.config/livepad/deepgram.env.
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const server = join(here, "..", "..", "server");
const { build } = createRequire(join(server, "package.json"))("esbuild");
// the bundle sits in server/ so that it finds server/node_modules
const outfile = join(server, "node_modules", ".cache", "livepad", "stt-bench.mjs");
mkdirSync(dirname(outfile), { recursive: true });
process.env.LIVEPAD_BENCH_REPO = join(here, "..", "..");
await build({ entryPoints: [join(here, "run.ts")], outfile, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
await import(pathToFileURL(outfile).href);
