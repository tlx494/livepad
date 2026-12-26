// Copies the built server into desktop/out/stage/server with production
// node_modules installed on this platform (so @napi-rs/canvas gets the native
// build for the system being packaged). electron-builder packs it as extra
// resources. Run after `npm run build` in server/.
// Usage: node desktop/scripts/stage-server.mjs
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = join(dirname(fileURLToPath(import.meta.url)), "..");
const server = join(desktop, "..", "server");
const stage = join(desktop, "out", "stage", "server");
if (!existsSync(join(server, "dist", "main.js"))) throw new Error("server/dist/main.js is missing: build the server first");
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
for (const f of ["package.json", "package-lock.json"]) cpSync(join(server, f), join(stage, f));
cpSync(join(server, "dist"), join(stage, "dist"), { recursive: true, filter: (p) => !p.endsWith(".map") });
if (existsSync(join(server, "glossary"))) cpSync(join(server, "glossary"), join(stage, "glossary"), { recursive: true });
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
execFileSync(npm, ["ci", "--omit=dev", "--no-audit", "--no-fund"], { cwd: stage, stdio: "inherit", shell: process.platform === "win32" });
console.log(`staged server in ${stage}`);
