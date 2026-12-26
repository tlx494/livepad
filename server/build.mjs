// Bundles the server (and the shared protocol source it imports) into dist/.
// node_modules stay external.
import { build } from "esbuild";

await build({
  entryPoints: { main: "src/main.ts", "mcp-stdio": "src/mcp/stdio.ts" },
  outdir: "dist",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  packages: "external",
  sourcemap: true,
  logLevel: "warning",
});
console.log("built dist/main.js, dist/mcp-stdio.js");
