// Round 5: placed pictures and ink layers in every server render: turned right, in order, under the ink,
// over the picked picture; old ink faint, hidden things nowhere.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { beforeAll, describe, expect, it } from "vitest";
import { strokesForAi } from "../../../shared/src/layers.js";
import type { ClientMessage } from "../../../shared/src/protocol.js";
import { ensureThumb, renderPageImage, thumbPath } from "../../src/render/export.js";
import { renderFrame, FrameCache } from "../../src/render/frame.js";
import { placedPictures } from "../../src/render/placed.js";
import { renderPage } from "../../src/render/snapshot.js";
import { renderRegion } from "../../src/mcp/markup.js";
import type { Session } from "../../src/session/session.js";
import { SessionStore } from "../../src/session/store.js";
import { line } from "../helpers.js";
import { tempDir } from "../tmp.js";

async function png(w: number, h: number, paint: (g: ReturnType<ReturnType<typeof createCanvas>["getContext"]>) => void) {
  const c = createCanvas(w, h);
  paint(c.getContext("2d"));
  return c.encode("png");
}
async function look(buf: Buffer) {
  const img = await loadImage(buf);
  const c = createCanvas(img.width, img.height);
  const g = c.getContext("2d");
  g.drawImage(img, 0, 0);
  // page units on a square page
  return (x: number, y: number) => {
    const [r, gr, b] = g.getImageData(Math.round((x * img.width) / 1000), Math.round((y * img.height) / 1000), 1, 1).data;
    return r! > 200 && gr! > 200 && b! > 200 ? "white" : r! > 200 && gr! < 60 ? "red" : gr! > 100 && r! < 60 && b! < 60 ? "green" : b! > 200 && r! < 60 ? "blue" : r! < 60 && gr! < 60 && b! < 60 ? "black" : `${r},${gr},${b}`;
  };
}

let s: Session;
const P = "pg_sq";
const send = (m: object) => s.handle({ v: 1, ...m } as ClientMessage, "c");

beforeAll(async () => {
  const store = new SessionStore(tempDir("lp-look-"));
  s = store.create({ firstPage: { id: P, aspect: 1 } });
  mkdirSync(join(s.dir, "refs"));
  mkdirSync(join(s.dir, "gens"));
  // left half red, right half green
  writeFileSync(join(s.dir, "refs", "im_two.png"), await png(100, 50, (g) => ((g.fillStyle = "#FF0000"), g.fillRect(0, 0, 50, 50), (g.fillStyle = "#009900"), g.fillRect(50, 0, 50, 50))));
  writeFileSync(join(s.dir, "refs", "im_red.png"), await png(10, 10, (g) => ((g.fillStyle = "#FF0000"), g.fillRect(0, 0, 10, 10))));
  writeFileSync(join(s.dir, "gens", "o.png"), await png(100, 100, (g) => ((g.fillStyle = "#0000FF"), g.fillRect(0, 0, 100, 100))));
  // old ink at y 100, the pick, then new ink at y 500 across the picture
  send({ type: "stroke.add", stroke: line(0, 100, 1000, 100, 10, 20, { id: "old", pageId: P, width: 30, color: "#000000" }) });
  s.record({ v: 1, type: "round.started", round: { id: "r", pageId: P, mode: "live", t: 50, options: [{ id: "o", roundId: "r", slot: 0, status: "ready", image: "gens/o.png", source: "gen" }] } });
  send({ type: "option.pick", optionId: "o" });
  send({ type: "stroke.add", stroke: line(0, 500, 1000, 500, 60, 70, { id: "new", pageId: P, width: 30, color: "#000000" }) });
  // 400 x 200 turned a quarter clockwise about (500, 500): red on top, green below, x 400..600, y 300..700
  send({ type: "image.add", image: { id: "im_two", pageId: P, image: "refs/im_two.png", x: 500, y: 500, w: 400, h: 200, rot: 90, z: 2, t: 1 } });
  // behind it, sticking out on the left
  send({ type: "image.add", image: { id: "im_red", pageId: P, image: "refs/im_red.png", x: 400, y: 600, w: 200, h: 100, rot: 0, z: 1, t: 2 } });
});

/** what every render of the whole page must show */
async function expectPage(buf: Buffer, ink = true) {
  const at = await look(buf);
  expect(at(50, 900)).toBe("blue"); // the picked picture at full strength
  expect(at(500, 350)).toBe("red"); // turned clockwise: the left half is on top
  expect(at(500, 650)).toBe("green");
  expect(at(330, 350)).toBe("blue"); // and no longer 400 wide
  expect(at(330, 600)).toBe("red"); // the one behind
  expect(at(450, 600)).toBe("green"); // is covered
  if (ink) expect(at(500, 500)).toBe("black"); // ink on top
  return at;
}

describe("placed pictures", () => {
  it("export, thumb, frame and what the AI gets draw them alike", async () => {
    const page = s.state.pages[0]!;
    await expectPage(await renderPageImage(s, page, "all", 1000));
    await expectPage(await renderPageImage(s, page, "image", 1000), false);
    const { readFileSync } = await import("node:fs");
    await expectPage(readFileSync((await ensureThumb(s, thumbPath(s, P)))!));
    await expectPage((await renderFrame({ state: s.state, dir: s.dir, pageId: P, w: 800, h: 800, format: "png" }, new FrameCache())).body);
    const underlayPng = readFileSync(join(s.dir, "gens", "o.png"));
    const ai = { page, strokes: strokesForAi(s.state, P), images: placedPictures(s, P), underlayPng };
    const at = await expectPage(await renderPage({ ...ai, longSide: 1000 }));
    expect(at(100, 100)).toBe("blue"); // old ink is not for the AI
    await expectPage(await renderRegion({ ...ai, rect: { x: 0, y: 0, w: 1000, h: 1000 }, scale: 1 }));
  });
});

describe("layers", () => {
  it("old ink that shows is faint on the page and full in the ink export", async () => {
    const page = s.state.pages[0]!;
    const all = (await look(await renderPageImage(s, page, "all", 1000)))(100, 100);
    expect(all).toBe("0,0,165"); // black at 35 % over blue
    const ink = await loadImage(await renderPageImage(s, page, "ink", 1000));
    const c = createCanvas(1000, 1000);
    c.getContext("2d").drawImage(ink, 0, 0);
    expect([...c.getContext("2d").getImageData(100, 100, 1, 1).data]).toEqual([0, 0, 0, 255]);
    expect(c.getContext("2d").getImageData(500, 350, 1, 1).data[3]).toBe(0);
  });
  it("hidden is hidden everywhere, and the thumb gets a new name", async () => {
    const before = thumbPath(s, P);
    send({ type: "layer.show", pageId: P, ids: ["ly_sq_1", "im_two", "picture"], on: false });
    expect(thumbPath(s, P)).not.toBe(before);
    const page = s.state.pages[0]!;
    for (const buf of [await renderPageImage(s, page, "all", 1000), (await renderFrame({ state: s.state, dir: s.dir, pageId: P, w: 500, h: 500, format: "png", pageRev: s.pageRev(P) }, new FrameCache())).body]) {
      const at = await look(buf);
      expect([at(100, 100), at(50, 900), at(500, 350), at(330, 600), at(500, 500)]).toEqual(["white", "white", "white", "red", "black"]);
    }
    expect(placedPictures(s, P)).toHaveLength(1);
  });
});
