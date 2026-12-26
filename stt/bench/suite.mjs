#!/usr/bin/env node
// Runs several benchmark configurations one after another (never in parallel:
// they would share the recogniser and skew lag and CPU), then prints the table.
//   node stt/bench/suite.mjs short:speech:on:0 short:dictation:on:600 ...
// each spec = file:module:hints:endpointMs[:padMs]
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
for (const spec of process.argv.slice(2)) {
  const [file, module, hints, ep, pad = "300"] = spec.split(":");
  const label = `apple-${module}-${file}-hints${hints}-ep${ep}-pad${pad}`;
  process.stderr.write(`== ${label}\n`);
  execFileSync(process.execPath, [join(here, "bench.mjs"), "--engine", "apple", "--file", file, "--module", module, "--hints", hints, "--endpoint-ms", ep, "--pad-ms", pad, "--label", label], {
    stdio: ["ignore", "ignore", "inherit"],
  });
}
execFileSync(process.execPath, [join(here, "table.mjs")], { stdio: "inherit" });
