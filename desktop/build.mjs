// Bundles the main process and the preload into dist/ (CommonJS, electron external).
// The preload runs sandboxed, so it must be one file that requires only "electron".
import { build } from "esbuild";

const common = { bundle: true, platform: "node", format: "cjs", target: "node22", external: ["electron"], sourcemap: true, logLevel: "warning" };
await build({ ...common, entryPoints: { main: "src/main/main.ts" }, outdir: "dist" });
await build({ ...common, entryPoints: { preload: "src/preload/preload.ts", "local-preload": "src/preload/local-preload.ts" }, outdir: "dist" });
console.log("built dist/main.js, dist/preload.js, dist/local-preload.js");
