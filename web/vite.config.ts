import { defineConfig } from "vite";
import { licencesPlugin } from "./licences.mjs";

export default defineConfig({
  base: "/",
  plugins: [licencesPlugin()],
  build: { outDir: "dist", emptyOutDir: true, target: "es2022" },
  server: { fs: { allow: [".."] } },
});
