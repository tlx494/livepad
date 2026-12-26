// seam/entry.ts -> src-tauri/gen/seam.js, one script the shell compiles in.
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const light = join(dirname(fileURLToPath(import.meta.url)), "..");
const outfile = join(light, "src-tauri", "gen", "seam.js");
await build({ entryPoints: [join(light, "seam", "entry.ts")], bundle: true, format: "iife", platform: "browser", target: ["safari17", "chrome120"], minifySyntax: true, charset: "ascii", legalComments: "none", outfile });
const n = readFileSync(outfile, "utf8").split('"__LIVEPAD_INIT__"').length - 1;
if (n !== 1) throw new Error(`the Init placeholder is in the script ${n} times, not once`);
console.log("src-tauri/gen/seam.js");
