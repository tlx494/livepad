import { describe, expect, it } from "vitest";
// @ts-expect-error a build script without types
import { packageOf, page, shipped } from "../scripts/licences.mjs";

const part = (o: object) => ({ name: "a", version: "1.0.0", licence: "MIT", by: "", texts: [] as string[], ...o });

describe("the licences file", () => {
  it("finds the package a bundled file came from", () => {
    expect(packageOf("../server/node_modules/ws/lib/a.js")).toBe("../server/node_modules/ws");
    expect(packageOf("../server/node_modules/@scope/x/lib/a.js")).toBe("../server/node_modules/@scope/x");
    expect(packageOf("../server/node_modules/a/node_modules/b/i.js")).toBe("../server/node_modules/a/node_modules/b");
    expect(packageOf("../server/src/main.ts")).toBeNull();
  });
  it("takes from a lockfile what ships, not what builds", () => {
    expect(shipped({ packages: { "": {}, "node_modules/a": {}, "node_modules/b": { dev: true }, "node_modules/c": { link: true } } })).toEqual(["node_modules/a"]);
  });
  it("lists every part and prints a text once", () => {
    const t = page([part({ texts: ["The  Text\n"] }), part({ name: "b", texts: ["the text"] }), part({ name: "b", texts: ["the text"] })]) as string;
    expect(t).toContain("a 1.0.0: MIT");
    expect(t.match(/^b 1\.0\.0: MIT$/gm)).toHaveLength(1);
    expect(t.match(/the\s+text/gi)).toHaveLength(1);
    expect(t).toContain("a 1.0.0, b 1.0.0");
  });
  it("stops at a part nobody knows the licence of", () => {
    expect(() => page([part({ name: "odd", licence: "" })])).toThrow("odd");
  });
});
