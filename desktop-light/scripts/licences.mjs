// licences.txt: what the app is made of and under which licences, with the full
// texts. Read from the packages themselves: the server's (from the bundler's list of
// what went in), the web client's, the Rust crates of this system's build, Node, and
// the canvas library with what is linked into it. A part without a known licence
// stops the build.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const light = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(light, "..");
const json = (p) => JSON.parse(readFileSync(p, "utf8"));

/** The licence texts lying in a package's folder. */
function textsIn(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && /^(licen[cs]e|copying|unlicense|notice|ofl)/i.test(f.name))
    .map((f) => readFileSync(join(dir, f.name), "utf8"));
}

const who = (a) => (typeof a === "string" ? a : a?.name ?? "").replace(/<[^>]*>|\([^)]*\)/g, "").trim();

function npmPart(dir, where) {
  const p = json(join(dir, "package.json"));
  return { name: p.name, version: p.version, licence: typeof p.license === "string" ? p.license : (p.license?.type ?? ""), by: who(p.author), texts: textsIn(dir), where };
}

/** "../../server/node_modules/@a/b/x.js" -> ".../node_modules/@a/b", the innermost one. */
export function packageOf(input) {
  const i = input.replaceAll("\\", "/").lastIndexOf("node_modules/");
  if (i < 0) return null;
  const rest = input.replaceAll("\\", "/").slice(i + "node_modules/".length).split("/");
  return input.slice(0, i) + "node_modules/" + (rest[0].startsWith("@") ? `${rest[0]}/${rest[1]}` : rest[0]);
}

/** The packages a built client can hold: its lockfile without what is only for building. */
export function shipped(lock) {
  return Object.entries(lock.packages)
    .filter(([path, p]) => path && !p.dev && !p.devOptional && !p.link)
    .map(([path]) => path);
}

function crates() {
  const target = { "darwin-arm64": "aarch64-apple-darwin", "win32-x64": "x86_64-pc-windows-msvc" }[`${process.platform}-${process.arch}`];
  const args = ["metadata", "--locked", "--format-version", "1", "--filter-platform", target, "--manifest-path", join(light, "src-tauri", "Cargo.toml")];
  const meta = JSON.parse(execFileSync("cargo", args, { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"] }));
  const used = new Set(meta.resolve.nodes.map((n) => n.id));
  return meta.packages
    .filter((p) => p.source && used.has(p.id))
    .map((p) => ({ name: p.name, version: p.version, licence: p.license ?? "", by: p.authors.map(who).filter(Boolean).join(", "), texts: textsIn(dirname(p.manifest_path)), where: "the app" }));
}

/** What the canvas library says is linked into it. Skia's own licence is not in the package. */
function canvasParts(name) {
  const dir = join(repo, "server", "node_modules", "@napi-rs", name);
  const list = existsSync(join(dir, "sbom.cdx.json")) ? json(join(dir, "sbom.cdx.json")).components.filter((c) => c.type === "library") : [];
  const said = (c) => (c.licenses ?? []).map((l) => l.expression ?? l.license?.id ?? l.license?.name).filter(Boolean).join(" AND ");
  return list.map((c) => ({ name: c.name, version: c.version ?? "", licence: said(c), by: "", texts: [], where: "the canvas library", loose: true }));
}

const SKIA = `Copyright (c) 2011 Google Inc. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

  * Redistributions of source code must retain the above copyright
    notice, this list of conditions and the following disclaimer.
  * Redistributions in binary form must reproduce the above copyright
    notice, this list of conditions and the following disclaimer in
    the documentation and/or other materials provided with the
    distribution.
  * Neither the name of the copyright holder nor the names of its
    contributors may be used to endorse or promote products derived
    from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`;

const same = (t) => t.replace(/\s+/g, " ").trim().toLowerCase();

/** The file: a list of the parts, then each text once with the parts it goes with. */
export function page(parts) {
  const nameless = parts.filter((p) => !p.licence && !p.texts.length && !p.loose);
  if (nameless.length) throw new Error(`no licence known for ${nameless.map((p) => p.name).join(", ")}`);
  const once = new Map();
  for (const p of parts) once.set(`${p.name} ${p.version}`, once.get(`${p.name} ${p.version}`) ?? p);
  const list = [...once.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  // a crate from a larger project often leaves the text in the project: the standard text of its licence is here from another part
  const texts = new Map();
  for (const p of list)
    for (const t of p.texts) {
      const k = same(t);
      if (!k) continue;
      if (!texts.has(k)) texts.set(k, { text: t.replace(/\r\n/g, "\n").trim(), of: [] });
      texts.get(k).of.push(`${p.name} ${p.version}`.trim());
    }
  const line = "-".repeat(78);
  return [
    "LivePad is built with the open source software listed here.",
    "",
    ...list.map((p) => `${`${p.name} ${p.version}`.trim()}: ${p.licence || (p.texts.length ? "see its text below" : "part of the library that holds it")}${p.by ? ` (${p.by})` : ""}`),
    ...[...texts.values()].flatMap((t) => ["", line, [...new Set(t.of)].join(", "), "", t.text]),
    "",
  ].join("\n");
}

export function writeLicences({ to, node, nodeVersion, inputs, canvas }) {
  const dirs = [...new Set(inputs.map(packageOf).filter(Boolean))].map((d) => resolve(d));
  const web = join(repo, "web");
  const fonts = existsSync(join(web, "public")) ? readdirSync(join(web, "public"), { recursive: true }).filter((f) => /(^|[\\/])[^\\/]*(OFL|LICEN[CS]E)[^\\/]*\.txt$/i.test(f)) : [];
  const parts = [
    { name: "Node.js", version: nodeVersion.replace(/^v/, ""), licence: "MIT, with the licences of its parts", by: "", texts: [readFileSync(node, "utf8")], where: "the server" },
    ...dirs.map((d) => npmPart(d, "the server")),
    npmPart(join(repo, "server", "node_modules", "@napi-rs", "canvas"), "the server"),
    { name: "Skia", version: "", licence: "BSD-3-Clause", by: "Google", texts: [SKIA], where: "the canvas library" },
    ...canvasParts(canvas),
    ...shipped(json(join(web, "package-lock.json"))).map((p) => npmPart(join(web, p), "the client")),
    ...fonts.map((f) => ({ name: relative("", f).replace(/\.txt$/i, ""), version: "", licence: "see its text below", by: "", texts: [readFileSync(join(web, "public", f), "utf8")], where: "the client" })),
    ...crates(),
  ];
  writeFileSync(to, page(parts));
  return parts.length;
}
