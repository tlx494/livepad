// The four names routes through the real app (protocol.md, v1.1 HTTP).
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, stubProviders, type App } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import { encodePng, type Rgba } from "../../src/providers/runpod-composite.js";
import { tempDir } from "../tmp.js";

let app: App;
let base: string;
beforeAll(async () => {
  const dir = tempDir("livepad-nr-");
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: join(dir, "data"), LIVEPAD_CONFIG_DIR: join(dir, "config"), LIVEPAD_PORT: "0", LIVEPAD_HOST: "127.0.0.1", LIVEPAD_WEB_DIST: join(dir, "web"), LIVEPAD_CAFFEINATE: "0" });
  app = createApp(cfg, stubProviders(cfg), () => {});
  base = `http://127.0.0.1:${await app.listen()}`;
});
afterAll(async () => app.close());

const auth = () => ({ authorization: `Bearer ${app.token}` });

describe("names routes", () => {
  it("need the token", async () => {
    expect((await fetch(`${base}/api/projects/market-day/names`)).status).toBe(401);
  });

  it("GET seeds from the glossary; PUT replaces; GET returns what was put", async () => {
    const g = await (await fetch(`${base}/api/projects/market-day/names`, { headers: auth() })).json();
    expect(g.names.find((n: { name: string }) => n.name === "Reedmen").looks).toMatch(/straw basket/);
    const put = await fetch(`${base}/api/projects/demo/names`, { method: "PUT", headers: { ...auth(), "content-type": "application/json" }, body: JSON.stringify({ names: [{ name: "Mara", looks: "a red fox with one white ear" }] }) });
    expect(put.status).toBe(200);
    expect((await put.json()).names).toEqual([{ name: "Mara", looks: "a red fox with one white ear" }]);
    expect((await (await fetch(`${base}/api/projects/demo/names`, { headers: auth() })).json()).names).toEqual([{ name: "Mara", looks: "a red fox with one white ear" }]);
  });

  it("refuses a bad list and a bad project", async () => {
    const bad = await fetch(`${base}/api/projects/demo/names`, { method: "PUT", headers: auth(), body: JSON.stringify({ names: [{ name: "" }] }) });
    expect(bad.status).toBe(400);
    expect((await fetch(`${base}/api/projects/..%2Fx/names`, { headers: auth() })).status).toBe(400);
  });

  it("POST a picture, then GET it back as PNG; the entry points at it", async () => {
    const img: Rgba = { width: 30, height: 20, data: new Uint8ClampedArray(30 * 20 * 4).fill(90) };
    const up = await fetch(`${base}/api/projects/demo/names/Mara/image`, { method: "POST", headers: auth(), body: new Uint8Array(await encodePng(img)) });
    expect(up.status).toBe(200);
    expect((await up.json()).name).toEqual({ name: "Mara", looks: "a red fox with one white ear", image: "names/mara.png" });
    const got = await fetch(`${base}/api/projects/demo/names/Mara/image`, { headers: auth() });
    expect(got.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await got.arrayBuffer()).subarray(1, 4).toString()).toBe("PNG");
    expect((await fetch(`${base}/api/projects/demo/names/Nobody/image`, { headers: auth() })).status).toBe(404);
  });

  it("DELETE a name's picture clears it and keeps the name (the web editor's Remove)", async () => {
    const del = await fetch(`${base}/api/projects/demo/names/Mara/image`, { method: "DELETE", headers: auth() });
    expect(del.status).toBe(200);
    expect((await del.json()).name).toEqual({ name: "Mara", looks: "a red fox with one white ear" });
    expect((await fetch(`${base}/api/projects/demo/names/Mara/image`, { headers: auth() })).status).toBe(404);
    expect((await (await fetch(`${base}/api/projects/demo/names`, { headers: auth() })).json()).names).toEqual([{ name: "Mara", looks: "a red fox with one white ear" }]);
    expect((await fetch(`${base}/api/projects/demo/names/Nobody/image`, { method: "DELETE", headers: auth() })).status).toBe(404);
  });
});

describe("healthz", () => {
  it("reports the server's version (Android Settings shows it)", async () => {
    const h = await (await fetch(`${base}/healthz`)).json();
    expect(h.version).toMatch(/^\d+\.\d+\.\d+/);
  });
});
