import { encodeAudioFrame } from "../../../shared/src/audio.js";

/** Linear-interpolating resampler for mono float audio (e.g. 48 kHz -> 16 kHz). */
export class Resampler {
  private pos = 0;
  private prev = 0;
  constructor(private from: number, private to: number) {}

  push(input: Float32Array): Float32Array {
    const step = this.from / this.to;
    const out: number[] = [];
    // pos is the fractional read position relative to input[0]; in [-1, 0) it reads from the previous chunk's last sample
    while (Math.floor(this.pos) + 1 < input.length) {
      const i = Math.floor(this.pos);
      const a = i < 0 ? this.prev : input[i]!;
      const b = input[i + 1]!;
      const f = this.pos - i;
      out.push(a + (b - a) * f);
      this.pos += step;
    }
    this.prev = input[input.length - 1] ?? this.prev;
    this.pos -= input.length;
    return Float32Array.from(out);
  }
}

/** Collects 16 kHz float samples into fixed-size LPA1 frames stamped with the session time of their first sample. */
export class Framer {
  private buf: number[] = [];
  private bufT = 0;
  private seq = 0;
  constructor(
    private frameSamples: number,
    private emit: (frame: Uint8Array) => void,
    private rate = 16000,
  ) {}

  /** t = session time (ms) of samples[0]. */
  push(samples: Float32Array, t: number): void {
    let consumed = 0;
    for (const s of samples) {
      if (this.buf.length === 0) this.bufT = t + (consumed * 1000) / this.rate;
      this.buf.push(s);
      consumed++;
      if (this.buf.length === this.frameSamples) {
        const pcm = Int16Array.from(this.buf, (x) => Math.max(-32768, Math.min(32767, Math.round(x * 32768))));
        this.emit(encodeAudioFrame(Math.round(this.bufT), this.seq++, pcm));
        this.buf = [];
      }
    }
  }
}
