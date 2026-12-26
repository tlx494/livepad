import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cleanNames, mentioned, NamesStore, parseNameLines, slug } from "../../src/names/store.js";
import { loadGlossary } from "../../src/providers/stt-glossary.js";
import { encodePng, type Rgba } from "../../src/providers/runpod-composite.js";
import { tempDir } from "../tmp.js";

const repoGlossary = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "glossary");

async function png(w = 40, h = 30): Promise<Buffer> {
  const img: Rgba = { width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(180) };
  return encodePng(img);
}

function setup() {
  const data = tempDir("livepad-names-");
  const gloss = tempDir("livepad-gloss-");
  writeFileSync(join(gloss, "p.txt"), "# names\nReedmen: short round reed players, a straw basket for a hat\nMeg Berry\nreedmen: duplicate\nflour barrow\n");
  return { data, gloss, store: new NamesStore(data, gloss) };
}

describe("names", () => {
  it("glossary lines read 'Name' or 'Name: what it looks like'", () => {
    expect(parseNameLines("# c\nReedmen: tall, straw head\n\n Meg Berry \nreedmen\n")).toEqual([{ name: "Reedmen", looks: "tall, straw head" }, { name: "Meg Berry" }]);
  });

  it("speech-to-text hints stay bare names, also from glossary lines with a look", () => {
    const { gloss, store } = setup();
    expect(store.hints("p")).toEqual(["Reedmen", "Meg Berry", "flour barrow"]);
    expect(loadGlossary(gloss, "p")).toEqual(["Reedmen", "Meg Berry", "flour barrow"]);
  });

  it("the first read seeds from the glossary; a PUT replaces the list and is what later reads see", () => {
    const { data, store } = setup();
    expect(store.list("p")[0]).toEqual({ name: "Reedmen", looks: "short round reed players, a straw basket for a hat" });
    expect(existsSync(join(data, "projects", "p", "names.json"))).toBe(false);
    const out = store.put("p", [{ name: " Bram ", looks: "a short  man in a green coat" }, { name: "bram" }, { name: "Meg Berry" }]);
    expect(out).toEqual([{ name: "Bram", looks: "a short man in a green coat" }, { name: "Meg Berry" }]);
    expect(JSON.parse(readFileSync(join(data, "projects", "p", "names.json"), "utf8"))).toEqual(out);
    expect(store.list("p")).toEqual(out);
  });

  it("refuses bad input and bad projects", () => {
    expect(() => cleanNames("x")).toThrow();
    expect(() => cleanNames([{ name: "" }])).toThrow();
    expect(() => cleanNames([{ name: "a: b" }])).toThrow();
    expect(() => cleanNames([{ name: "x".repeat(61) }])).toThrow();
    expect(cleanNames([{ name: "A", image: "../etc/passwd" }])).toEqual([{ name: "A" }]);
    const { store } = setup();
    expect(store.list("../p")).toEqual([]);
    expect(() => store.put("../p", [])).toThrow();
  });

  it("set adds or updates one name; an empty look clears it", () => {
    const { store } = setup();
    expect(store.set("p", "Meg Berry", "a baker in a white coat with a tall paper hat")).toEqual({ name: "Meg Berry", looks: "a baker in a white coat with a tall paper hat" });
    expect(store.set("p", "Mara", "a red fox")).toEqual({ name: "Mara", looks: "a red fox" });
    expect(store.set("p", "mara", "")).toEqual({ name: "Mara" });
    expect(store.list("p").map((n) => n.name)).toEqual(["Reedmen", "Meg Berry", "flour barrow", "Mara"]);
  });

  it("a picture is stored as PNG under the project and survives a PUT that keeps the name", async () => {
    const { data, store } = setup();
    const e = await store.setImage("p", "Mara", await png());
    expect(e.image).toBe(`names/${slug("Mara")}.png`);
    const abs = store.imagePath("p", "mara")!;
    expect(abs).toBe(join(data, "projects", "p", "names", "mara.png"));
    expect(readFileSync(abs).subarray(1, 4).toString()).toBe("PNG");
    store.put("p", [{ name: "Mara", looks: "a red fox" }]);
    expect(store.list("p")).toEqual([{ name: "Mara", looks: "a red fox", image: "names/mara.png" }]);
    expect(store.imagePath("p", "Nobody")).toBeUndefined();
  });

  it("finds names in words, near misses included", () => {
    const names = [{ name: "Reedmen" }, { name: "Meg Berry" }, { name: "Juggling Woman" }, { name: "Mara" }];
    expect(mentioned("the reed men stand far behind her", names).map((n) => n.name)).toEqual(["Reedmen"]);
    expect(mentioned("and meg berry watches", names).map((n) => n.name)).toEqual(["Meg Berry"]);
    expect(mentioned("the juggling women sits", names).map((n) => n.name)).toEqual(["Juggling Woman"]);
    expect(mentioned("Mara's tail", names).map((n) => n.name)).toEqual(["Mara"]);
    expect(mentioned("a tamarack tree", names)).toEqual([]);
  });

  it("the Market Day glossary carries looks for its four figures", () => {
    const store = new NamesStore(tempDir("livepad-names-"), repoGlossary);
    const byName = new Map(store.list("market-day").map((n) => [n.name, n.looks]));
    for (const n of ["Reedmen", "Meg Berry", "Juggling Woman", "Gardener"]) expect(byName.get(n)?.length ?? 0).toBeGreaterThan(20);
    expect(loadGlossary(repoGlossary, "market-day")).toContain("Reedmen");
    mkdirSync(tempDir("x"), { recursive: true });
  });
});
