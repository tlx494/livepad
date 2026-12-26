import { closeSync, openSync, writeSync } from "node:fs";

/** Streams 16-bit mono PCM into a WAV file; sizes are patched on close. */
export class WavWriter {
  private fd: number;
  private bytes = 0;

  constructor(path: string, private rate: number) {
    this.fd = openSync(path, "w");
    writeSync(this.fd, this.header(0));
  }

  private header(dataBytes: number): Buffer {
    const h = Buffer.alloc(44);
    h.write("RIFF", 0, "ascii");
    h.writeUInt32LE(36 + dataBytes, 4);
    h.write("WAVE", 8, "ascii");
    h.write("fmt ", 12, "ascii");
    h.writeUInt32LE(16, 16);
    h.writeUInt16LE(1, 20); // PCM
    h.writeUInt16LE(1, 22); // mono
    h.writeUInt32LE(this.rate, 24);
    h.writeUInt32LE(this.rate * 2, 28);
    h.writeUInt16LE(2, 32);
    h.writeUInt16LE(16, 34);
    h.write("data", 36, "ascii");
    h.writeUInt32LE(dataBytes, 40);
    return h;
  }

  write(pcm: Int16Array): void {
    const b = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    writeSync(this.fd, b, 0, b.length, 44 + this.bytes);
    this.bytes += b.length;
  }

  close(): void {
    writeSync(this.fd, this.header(this.bytes), 0, 44, 0);
    closeSync(this.fd);
  }
}
