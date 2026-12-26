import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error a build script, in plain JavaScript
import { licences, shipped, table } from "../licences.mjs";

interface Table { parts: { name: string; version: string; licence: string; where: string; text: number }[]; texts: string[] }
const web = join(import.meta.dirname, "..");

describe("the open source licences", () => {
  it("lists what the server runs on by its lockfile, and nothing that only builds it", () => {
    const names = (licences() as Table).parts.map((p) => p.name);
    const deps = Object.keys(JSON.parse(readFileSync(join(web, "../server/package.json"), "utf8")).dependencies);
    expect(names).toEqual(expect.arrayContaining([...deps, "Figtree", "Material Symbols", "Skia"]));
    expect(names).not.toContain("vitest");
    expect(names).not.toContain("typescript");
  });
  it("every font file in the page has its licence beside it, and comes from the page itself", () => {
    const fonts = readdirSync(join(web, "public/fonts"));
    expect(fonts.filter((f) => f.endsWith(".woff2")).length).toBe(2);
    const figtree = (licences() as Table).parts.find((p) => p.name === "Figtree")!;
    expect((licences() as Table).texts[figtree.text]).toContain("SIL OPEN FONT LICENSE");
    const css = readdirSync(join(web, "src"), { recursive: true }).map(String).filter((f) => f.endsWith(".css")).map((f) => readFileSync(join(web, "src", f), "utf8")).join("\n");
    const urls = [...css.matchAll(/url\(["']?([^"')]+)/g)].map((m) => m[1]!);
    expect(urls.length).toBeGreaterThanOrEqual(2);
    for (const u of urls) {
      expect(u).toMatch(/^\/fonts\//);
      expect(existsSync(join(web, "public", u)) && statSync(join(web, "public", u)).size > 1000).toBe(true);
    }
  });
  it("a text that several parts share is there once; a part with no licence stops the build", () => {
    const t = table([{ name: "a", version: "1", licence: "MIT", where: "app", text: "T" }, { name: "b", version: "1", licence: "MIT", where: "app", text: "T" }, { name: "c", version: "1", licence: "ISC", where: "app", text: "" }]) as Table;
    expect(t.texts).toEqual(["T"]);
    expect(t.parts.map((p) => p.text)).toEqual([0, 0, -1]);
    expect(() => table([{ name: "odd", version: "1", licence: "", where: "app" }])).toThrow(/odd/);
  });
  it("leaves out what is for development", () => {
    expect(shipped({ packages: { "": {}, "node_modules/a": { version: "1", license: "MIT" }, "node_modules/b": { version: "1", dev: true } } }).map((p: { name: string }) => p.name)).toEqual(["a"]);
  });
});
