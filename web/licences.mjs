// licences.json for the About page, made at build time: what the page itself holds (typeface, icons) and every
// package the server runs on, by server/package-lock.json. The desktop app adds Node and its Rust crates; that
// longer list is its own file (desktop-light/scripts/licences.mjs) behind its menu.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const web = dirname(fileURLToPath(import.meta.url));
const read = (...p) => readFileSync(join(web, ...p), "utf8");

/** The packages a lockfile installs for use, not for building: { path, name, version, licence }. */
export function shipped(lock) {
  return Object.entries(lock.packages)
    .filter(([path, p]) => path && !p.dev && !p.devOptional && !p.link)
    // the canvas library comes once per system, all under the licence of the package that picks one
    .filter(([path]) => !/@napi-rs\/canvas-/.test(path))
    .map(([path, p]) => ({ path, name: path.slice(path.lastIndexOf("node_modules/") + 13), version: p.version ?? "", licence: typeof p.license === "string" ? p.license : "" }));
}

function textIn(dir) {
  if (!existsSync(dir)) return "";
  return readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && /^(licen[cs]e|copying|notice)/i.test(f.name))
    .map((f) => readFileSync(join(dir, f.name), "utf8").replace(/\r\n/g, "\n").trim())
    .join("\n\n");
}

/** Each text once: `text` of a part is its place in `texts`, or -1 where the package carries none. */
export function table(parts) {
  const nameless = parts.filter((p) => !p.licence);
  if (nameless.length) throw new Error(`no licence known for ${nameless.map((p) => p.name).join(", ")}`);
  const texts = [];
  const seen = new Set();
  const out = [];
  for (const p of parts) {
    const id = `${p.where}|${p.name}|${p.version}`;
    if (seen.has(id)) continue;
    seen.add(id);
    let text = p.text ? texts.indexOf(p.text) : -1;
    if (p.text && text < 0) text = texts.push(p.text) - 1;
    out.push({ name: p.name, version: p.version, licence: p.licence, where: p.where, text });
  }
  return { parts: out, texts };
}

export function licences() {
  const lock = JSON.parse(read("..", "server", "package-lock.json"));
  const own = JSON.parse(read("package-lock.json"));
  return table([
    { name: "Figtree", version: "", licence: "OFL-1.1", where: "app", text: read("public", "fonts", "Figtree-OFL.txt").trim() },
    { name: "Material Symbols", version: "", licence: "Apache-2.0", where: "app", text: read("public", "fonts", "Material-Symbols-LICENSE.txt").trim() },
    ...shipped(own).map((p) => ({ ...p, where: "app", text: textIn(join(web, p.path)) })),
    ...shipped(lock).map((p) => ({ ...p, where: "server", text: textIn(join(web, "..", "server", p.path)) })),
    { name: "Skia", version: "", licence: "BSD-3-Clause", where: "server", text: read("licences", "skia.txt").trim() },
  ]);
}

/** Vite: writes licences.json beside the page, and serves it in dev. */
export function licencesPlugin() {
  return {
    name: "livepad-licences",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "licences.json", source: JSON.stringify(licences()) });
    },
    configureServer(s) {
      s.middlewares.use("/licences.json", (_req, res) => res.setHeader("content-type", "application/json").end(JSON.stringify(licences())));
    },
  };
}
