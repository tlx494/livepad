import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { newSessionState, type SessionState } from "../../../shared/src/protocol.js";
import { FrameCache, fitPage, frameSide, renderFrame, type InkInProgress } from "../../src/render/frame.js";
import { renderPage } from "../../src/render/snapshot.js";
import { circle, line } from "../helpers.js";
import { tempDir } from "../tmp.js";

async function decode(png: Buffer) {
  const img = await loadImage(png);
  const c = createCanvas(img.width, img.height);
  const x = c.getContext("2d");
  x.drawImage(img, 0, 0);
  return { w: img.width, h: img.height, data: x.getImageData(0, 0, img.width, img.height).data };
}

function rgbaAt(d: { w: number; data: Uint8ClampedArray | Buffer }, x: number, y: number) {
  const i = (y * d.w + x) * 4;
  return [d.data[i]!, d.data[i + 1]!, d.data[i + 2]!, d.data[i + 3]!];
}

async function solid(w: number, h: number, color: string) {
  const c = createCanvas(w, h);
  const x = c.getContext("2d");
  x.fillStyle = color;
  x.fillRect(0, 0, w, h);
  x.fillStyle = "#000000";
  x.fillRect(w / 4, h / 4, w / 2, h / 8);
  return c.encode("png");
}

/** A fixture session: a reference picture, a picked option at 0.4, 40 strokes and a highlighter. */
async function fixture(aspect = 4 / 3): Promise<{ state: SessionState; dir: string; refPng: Buffer; optPng: Buffer }> {
  const dir = tempDir("livepad-frame-");
  mkdirSync(join(dir, "refs"));
  mkdirSync(join(dir, "gens"));
  const refPng = await solid(800, 600, "#d8e8ff");
  const optPng = await solid(512, 384, "#ffd6a5");
  writeFileSync(join(dir, "refs", "r1.png"), refPng);
  writeFileSync(join(dir, "gens", "o1.png"), optPng);
  const state = newSessionState("ses_frame", "Frame", { id: "pg_1", aspect, refImage: "refs/r1.png" });
  state.rounds.push({ id: "rnd_1", pageId: "pg_1", mode: "live", t: 1, options: [{ id: "opt_1", roundId: "rnd_1", slot: 0, status: "ready", image: "gens/o1.png", source: "gen" }] });
  state.pages[0]!.underlay = { optionId: "opt_1", opacity: 0.4 };
  for (let i = 0; i < 40; i++) state.strokes.push(line(50 + i * 20, 80, 120 + i * 18, 600, 0, 100, { width: 2 + (i % 5), color: i % 3 ? "#111111" : "#d70015" }));
  state.strokes.push(circle(500, 350, 120, 0, 100));
  state.strokes.push(line(100, 700, 900, 700, 0, 100, { tool: "highlighter", width: 24, color: "#ffd60a" }));
  return { state, dir, refPng, optPng };
}

function compare(a: { data: Uint8ClampedArray | Buffer }, b: { data: Uint8ClampedArray | Buffer }) {
  let sum = 0;
  let big = 0;
  for (let i = 0; i < a.data.length; i++) {
    const d = Math.abs(a.data[i]! - b.data[i]!);
    sum += d;
    if (d > 48) big++;
  }
  return { mean: sum / a.data.length, bigFrac: big / a.data.length };
}

describe("fitPage and frameSide", () => {
  it("fits tall, wide and square pages inside the frame, centred", () => {
    expect(fitPage(0.5, 400, 400)).toMatchObject({ x: 100, y: 0, w: 200, h: 400 });
    expect(fitPage(2, 400, 400)).toMatchObject({ x: 0, y: 100, w: 400, h: 200 });
    expect(fitPage(1, 300, 200)).toMatchObject({ x: 50, y: 0, w: 200, h: 200 });
    expect(fitPage(4 / 3, 1000, 750)).toMatchObject({ x: 0, y: 0, w: 1000, h: 750, scale: 1 });
  });
  it("clamps sides to 16..2048 and refuses non-numbers", () => {
    expect(frameSide("8")).toBe(16);
    expect(frameSide("5000")).toBe(2048);
    expect(frameSide("640.4")).toBe(640);
    expect(frameSide("abc")).toBeUndefined();
    expect(frameSide(null)).toBeUndefined();
  });
});

describe("renderFrame", () => {
  it("equals the snapshot renderer's picture of the same page at the same size", async () => {
    const { state, dir, refPng, optPng } = await fixture();
    for (const [w, h] of [
      [1000, 750],
      [400, 300],
    ] as const) {
      const f = await renderFrame({ state, dir, pageId: "pg_1", w, h, format: "png" }, new FrameCache());
      const snap = await renderPage({ page: state.pages[0]!, strokes: state.strokes, longSide: w, refPng, underlayPng: optPng, underlayOpacity: 0.4 });
      const a = await decode(f.body);
      const b = await decode(snap);
      expect([a.w, a.h]).toEqual([b.w, b.h]);
      const c = compare(a, b);
      expect(c.mean).toBeLessThan(0.5);
      expect(c.bigFrac).toBeLessThan(0.002);
    }
  });

  it("is transparent outside the page and opaque paper inside, for tall, wide and square pages", async () => {
    for (const [aspect, w, h, outside, insideAt] of [
      [0.5, 400, 400, [20, 200], [200, 390]],
      [2, 400, 400, [200, 20], [390, 200]],
      [1, 300, 200, [10, 100], [60, 190]],
    ] as const) {
      const state = newSessionState("ses_fit", "Fit", { id: "pg_1", aspect });
      const f = await renderFrame({ state, dir: tempDir("livepad-frame-"), pageId: "pg_1", w, h, format: "rgba" }, new FrameCache());
      const d = { w, data: f.body };
      expect(rgbaAt(d, outside[0], outside[1])[3]).toBe(0);
      expect(rgbaAt(d, insideAt[0], insideAt[1])).toEqual([255, 255, 255, 255]);
    }
  });

  it("gives raw RGBA of w*h*4 bytes, the same pixels as the PNG", async () => {
    const { state, dir } = await fixture();
    const cache = new FrameCache();
    const raw = await renderFrame({ state, dir, pageId: "pg_1", w: 160, h: 200, format: "rgba" }, cache);
    expect(raw.body.length).toBe(160 * 200 * 4);
    expect(raw.type).toBe("application/octet-stream");
    const png = await decode((await renderFrame({ state, dir, pageId: "pg_1", w: 160, h: 200, format: "png" }, cache)).body);
    expect(compare({ data: raw.body }, png).mean).toBeLessThan(0.5);
  });

  it("draws ink in progress only when it is passed (live=1), under the selection outline", async () => {
    const state = newSessionState("ses_live", "Live", { id: "pg_1", aspect: 1 });
    const live: InkInProgress[] = [{ id: "st_live", pageId: "pg_1", tool: "pen", color: "#ff0000", width: 12, points: [0, 1, 2, 3].map((i) => ({ x: 100 + i * 250, y: 500, p: 1, t: i })) }];
    const dir = tempDir("livepad-frame-");
    const cache = new FrameCache();
    const on = await renderFrame({ state, dir, pageId: "pg_1", w: 200, h: 200, format: "rgba", live, pageRev: 0 }, cache);
    const off = await renderFrame({ state, dir, pageId: "pg_1", w: 200, h: 200, format: "rgba", pageRev: 0 }, cache);
    expect(rgbaAt({ w: 200, data: on.body }, 100, 100)).toEqual([255, 0, 0, 255]);
    expect(rgbaAt({ w: 200, data: off.body }, 100, 100)).toEqual([255, 255, 255, 255]);
    // live ink on another page is not drawn
    const other = await renderFrame({ state, dir, pageId: "pg_1", w: 200, h: 200, format: "rgba", live: [{ ...live[0]!, pageId: "pg_2" }] }, cache);
    expect(rgbaAt({ w: 200, data: other.body }, 100, 100)).toEqual([255, 255, 255, 255]);
  });

  it("draws the open selection with the web canvas's dashed outline", async () => {
    const state = newSessionState("ses_sel", "Sel", { id: "pg_1", aspect: 1 });
    state.selections.push({ id: "sel_1", pageId: "pg_1", polygon: [{ x: 200, y: 200 }, { x: 800, y: 200 }, { x: 800, y: 800 }, { x: 200, y: 800 }], t0: 0, t1: 1 });
    const f = await renderFrame({ state, dir: tempDir("livepad-frame-"), pageId: "pg_1", w: 1000, h: 1000, format: "rgba" }, new FrameCache());
    const d = { w: 1000, data: f.body };
    // on the top edge at the start of the first dash: the accent blue
    const px = rgbaAt(d, 202, 200);
    expect(px[2]!).toBeGreaterThan(200);
    expect(px[0]!).toBeLessThan(150);
    // inside: paper with the faint fill
    const fill = rgbaAt(d, 500, 500);
    expect(fill[2]).toBe(255);
    expect(fill[0]!).toBeLessThan(255);
    expect(fill[0]!).toBeGreaterThan(220);
  });

  it("caches the committed layer per page rev and size, and redraws on a new rev", async () => {
    const state = newSessionState("ses_cache", "Cache", { id: "pg_1", aspect: 1 });
    const dir = tempDir("livepad-frame-");
    const cache = new FrameCache();
    await renderFrame({ state, dir, pageId: "pg_1", w: 100, h: 100, format: "rgba", pageRev: 1 }, cache);
    state.strokes.push(line(0, 500, 1000, 500, 0, 1, { width: 40, color: "#000000" }));
    // same rev: the cached layer (no stroke) is used
    const stale = await renderFrame({ state, dir, pageId: "pg_1", w: 100, h: 100, format: "rgba", pageRev: 1 }, cache);
    expect(rgbaAt({ w: 100, data: stale.body }, 50, 50)).toEqual([255, 255, 255, 255]);
    expect(cache.layerCount).toBe(1);
    const fresh = await renderFrame({ state, dir, pageId: "pg_1", w: 100, h: 100, format: "rgba", pageRev: 2 }, cache);
    expect(rgbaAt({ w: 100, data: fresh.body }, 50, 50)).toEqual([0, 0, 0, 255]);
    expect(cache.layerCount).toBe(2);
  });

  it("refuses an unknown page and a picture path outside the session folder", async () => {
    const state = newSessionState("ses_x", "X", { id: "pg_1", aspect: 1, refImage: "../../etc/passwd" });
    await expect(renderFrame({ state, dir: tempDir("livepad-frame-"), pageId: "pg_9", w: 50, h: 50, format: "png" })).rejects.toThrow();
    const f = await renderFrame({ state, dir: tempDir("livepad-frame-"), pageId: "pg_1", w: 50, h: 50, format: "rgba" }, new FrameCache());
    expect(rgbaAt({ w: 50, data: f.body }, 25, 25)).toEqual([255, 255, 255, 255]);
  });
});
