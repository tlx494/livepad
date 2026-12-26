// Builds the server pack for this system into out/pack (docs/desktop-light.md):
//   server/dist/server.mjs   server/src/main.ts and its packages in one file
//   server/dist/launch.mjs   starts it, ends it with the app
//   server/node(.exe)        the official Node 24 LTS, checked against nodejs.org's list
//   server/node_modules      @napi-rs/canvas for this system only (it is native)
//   web/dist
//   licences.txt             of everything in the app (licences.mjs)
// No glossary goes in: it is only an example.
// Needs npm ci in server/ and a built web/dist. Usage: node scripts/stage-server.mjs
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeLicences } from "./licences.mjs";

const NODE = "v24.24.0";
const light = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(light, "..");
const cache = join(light, "out", "cache");
const pack = join(light, "out", "pack");
const server = join(pack, "server");
const win = process.platform === "win32";
const target = { "darwin-arm64": "canvas-darwin-arm64", "win32-x64": "canvas-win32-x64-msvc" }[`${process.platform}-${process.arch}`];
if (!target) throw new Error(`no server pack for ${process.platform} ${process.arch}`);
if (!existsSync(join(repo, "web", "dist", "index.html"))) throw new Error("web/dist is missing: build the web client first");

async function download(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

/** The Node binary and its licence, from the cache or nodejs.org; never used unchecked. */
async function officialNode() {
  const base = `https://nodejs.org/dist/${NODE}`;
  const dir = `node-${NODE}-${win ? "win-x64" : "darwin-arm64"}`;
  const name = `${dir}.${win ? "zip" : "tar.gz"}`;
  const file = join(cache, name);
  const sums = join(cache, `${NODE}-SHASUMS256.txt`);
  mkdirSync(cache, { recursive: true });
  if (!existsSync(sums)) writeFileSync(sums, await download(`${base}/SHASUMS256.txt`));
  const want = readFileSync(sums, "utf8").split("\n").map((l) => l.trim().split(/\s+/)).find(([, f]) => f === name)?.[0];
  if (!want) throw new Error(`${name} is not in nodejs.org's list`);
  if (!existsSync(file)) writeFileSync(file, await download(`${base}/${name}`));
  const got = createHash("sha256").update(readFileSync(file)).digest("hex");
  if (got !== want) {
    rmSync(file);
    throw new Error(`${name}: SHA-256 ${got}, nodejs.org says ${want}`);
  }
  const program = `${dir}/${win ? "node.exe" : "bin/node"}`;
  // Windows' own tar reads zip files; another one may come first in the path
  const tar = win ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  execFileSync(tar, ["-xf", file, "-C", cache, program, `${dir}/LICENSE`]);
  return { program: join(cache, program), licence: join(cache, dir, "LICENSE") };
}

rmSync(pack, { recursive: true, force: true });
mkdirSync(join(server, "dist"), { recursive: true });
const bundled = await build({
  entryPoints: [join(repo, "server", "src", "main.ts")],
  outfile: join(server, "dist", "server.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  minify: true,
  external: ["@napi-rs/canvas"],
  banner: { js: "import{createRequire}from'node:module';const require=createRequire(import.meta.url);" },
  logLevel: "warning",
  legalComments: "none",
  metafile: true,
});
cpSync(join(light, "scripts", "launch.mjs"), join(server, "dist", "launch.mjs"));
for (const p of ["canvas", target]) cpSync(join(repo, "server", "node_modules", "@napi-rs", p), join(server, "node_modules", "@napi-rs", p), { recursive: true, dereference: true, filter: (f) => !/(\.(d\.ts|md)|sbom\.cdx\.json)$/.test(f) });
cpSync(join(repo, "web", "dist"), join(pack, "web", "dist"), { recursive: true, filter: (f) => !f.endsWith(".map") });
const node = join(server, win ? "node.exe" : "node");
const official = await officialNode();
cpSync(official.program, node);
if (!win) chmodSync(node, 0o755);
const parts = writeLicences({ to: join(pack, "licences.txt"), node: official.licence, nodeVersion: NODE, inputs: Object.keys(bundled.metafile.inputs), canvas: target });
const mb = (f) => (statSync(f).size / 1e6).toFixed(1);
console.log(`server pack in ${pack}: server.mjs ${mb(join(server, "dist", "server.mjs"))} MB, node ${NODE} ${mb(node)} MB, ${target}; licences of ${parts} parts`);
