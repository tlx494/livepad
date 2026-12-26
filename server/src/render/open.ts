// Opening a picture that came from outside: put on the page, pasted, pushed, or made by a provider.
import { loadImage, type Image } from "@napi-rs/canvas";

/** Phones take photos of 200 megapixels. Opened, a pixel is 4 bytes, so this is 1 GB at the most. */
export const MAX_PIXELS = 250e6;

/** The size a PNG, JPEG, WebP or GIF says it has, from its first bytes; undefined for anything else. */
export function pictureSize(b: Buffer): { width: number; height: number } | undefined {
  const at = (i: number, s: string) => b.length >= i + s.length && b.toString("latin1", i, i + s.length) === s;
  if (at(1, "PNG\r\n")) return b.length >= 24 ? { width: b.readUInt32BE(16), height: b.readUInt32BE(20) } : undefined;
  if (at(0, "GIF8")) return b.length >= 10 ? { width: b.readUInt16LE(6), height: b.readUInt16LE(8) } : undefined;
  if (at(0, "RIFF") && at(8, "WEBP") && b.length >= 30) {
    if (at(12, "VP8X")) return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
    if (at(12, "VP8L")) return { width: (b.readUInt32LE(21) & 0x3fff) + 1, height: ((b.readUInt32LE(21) >>> 14) & 0x3fff) + 1 };
    if (at(12, "VP8 ")) return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    // from segment to segment until the one that starts the frame
    for (let i = 2; i + 9 <= b.length && b[i] === 0xff; ) {
      const kind = b[i + 1]!;
      if (kind === 0xff) i++;
      else if (kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind)) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
      else i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return undefined;
}

/** loadImage, for a picture from outside: a file of 100 KB can claim a size that takes all the memory there is. */
export async function openPicture(bytes: Buffer): Promise<Image> {
  return loadImage(notTooLarge(bytes));
}

export function notTooLarge(bytes: Buffer): Buffer {
  const size = pictureSize(bytes);
  if (size && size.width * size.height > MAX_PIXELS) throw new Error(`picture too large: ${size.width} x ${size.height}`);
  return bytes;
}
