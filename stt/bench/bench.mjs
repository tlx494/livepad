#!/usr/bin/env node
// Bundles run.ts (and the server provider code it imports) with the server's
// esbuild, then runs it with the same arguments. See run.ts for flags.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, "..", "..", "server", "package.json"));
const { build } = require("esbuild");
const outfile = join(here, "out", "run.mjs");
await build({
  entryPoints: [join(here, "run.ts")],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  packages: "external",
  logLevel: "warning",
});
await import(pathToFileURL(outfile).href);
