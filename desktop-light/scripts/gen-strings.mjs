// strings.ts -> src-tauri/gen/strings.json, which the shell compiles in. A line
// with values becomes a template: portForeign(port) -> "Port {0} is in use ...".
import { build } from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const light = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(light, "src-tauri", "gen");
const { outputFiles } = await build({ entryPoints: [join(light, "strings.ts")], bundle: true, format: "esm", platform: "neutral", write: false });
const { strings } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
const table = {};
for (const [k, v] of Object.entries(strings)) table[k] = typeof v === "function" ? v(...Array.from({ length: v.length }, (_, i) => `{${i}}`)) : v;
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "strings.json"), JSON.stringify(table, null, 2) + "\n");
console.log(`${Object.keys(table).length} strings -> src-tauri/gen/strings.json`);
