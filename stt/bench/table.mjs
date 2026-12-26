#!/usr/bin/env node
// Prints a markdown table of every result in out/results/ (or the files named).
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "out", "results");
const names = process.argv.slice(2).length ? process.argv.slice(2) : readdirSync(dir).filter((f) => f.endsWith(".json"));
const rows = names.map((n) => JSON.parse(readFileSync(join(dir, n.endsWith(".json") ? n : `${n}.json`), "utf8")));
const f0 = (x) => (Number.isFinite(x) ? Math.round(x).toString() : "-");
console.log("| run | WER | partial lag med / p90 ms | final lag med / p90 ms | start err med / p90 ms | glossary | CPU cores | peak MB | errors |");
console.log("|---|---|---|---|---|---|---|---|---|");
for (const r of rows.sort((a, b) => a.label.localeCompare(b.label)))
  console.log(
    `| ${r.label} | ${(r.wer * 100).toFixed(1)} % | ${f0(r.partialLagMedianMs)} / ${f0(r.partialLagP90Ms)}${r.missedPartials ? ` (${r.missedPartials} missed)` : ""} | ${f0(r.finalLagMedianMs)} / ${f0(r.finalLagP90Ms)} | ${f0(r.startErrMedianMs)} / ${f0(r.startErrP90Ms)} | ${r.glossary.hits}/${r.glossary.total} | ${r.cpuCoresAvg.toFixed(2)} | ${r.peakRssMb} | ${r.errors.length} |`,
  );
