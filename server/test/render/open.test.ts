// Round 8 (Z1): a picture says its own size, and a tiny file can claim one that fills the memory. It is asked first.
import { deflateSync, crc32 } from "node:zlib";
import { createCanvas } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { normalizeImage } from "../../src/live/actions.js";
import { MAX_PIXELS, openPicture, pictureSize } from "../../src/render/open.js";

function chunk(type: string, data: Buffer): Buffer {
  const n = Buffer.alloc(4);
  n.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc32(body));
  return Buffer.concat([n, body, c]);
}
/** One bit a pixel, all black: 30000 x 30000 is a file of about 110 KB and 3.6 GB once open. */
function bomb(w: number, h: number, rows = h): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 1;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.alloc((Math.ceil(w / 8) + 1) * rows))), chunk("IEND", Buffer.alloc(0))]);
}

describe("a picture's size, before it is opened", () => {
  it("is read from every kind the page takes", async () => {
    const c = createCanvas(37, 21);
    c.getContext("2d").fillRect(3, 3, 9, 9);
    for (const png of [c.toBuffer("image/png"), c.toBuffer("image/jpeg"), c.toBuffer("image/webp"), await c.encode("webp", 100)]) expect(pictureSize(png)).toEqual({ width: 37, height: 21 });
    expect(pictureSize(Buffer.from("GIF89a\x25\x00\x15\x00", "latin1"))).toEqual({ width: 37, height: 21 });
  });

  it("is unknown for the rest, and never read past the end", () => {
    for (const b of [Buffer.alloc(0), Buffer.from("<svg/>"), Buffer.from([0xff, 0xd8]), Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0]), Buffer.from("RIFF0000WEBP"), Buffer.from([137, 80, 78, 71])]) expect(pictureSize(b)).toBeUndefined();
  });

  it("too large, it is refused unopened; the largest photo a phone takes is not", async () => {
    const before = process.memoryUsage().rss;
    await expect(openPicture(bomb(60000, 60000, 10))).rejects.toThrow(/too large/);
    await expect(normalizeImage(bomb(30000, 30000, 10))).rejects.toThrow(/too large/);
    expect(process.memoryUsage().rss - before).toBeLessThan(200e6);
    expect(16320 * 12240).toBeLessThan(MAX_PIXELS);
  });

  it("an ordinary one opens as before", async () => {
    expect(await normalizeImage(createCanvas(40, 20).toBuffer("image/png"))).toMatchObject({ width: 40, height: 20 });
  });
});
