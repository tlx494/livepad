// Browser mic (only offered on localhost: browsers refuse the mic on plain-HTTP
// LAN addresses). AudioWorklet -> 16 kHz mono PCM -> LPA1 frames of 100 ms.
import { AUDIO_SAMPLE_RATE } from "../../../shared/src/protocol.js";
import { Framer, Resampler } from "../logic/audio.js";
import { micLevel } from "../logic/mic.js";

const WORKLET = `
class Tap extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor("livepad-tap", Tap);
`;

/** Where the sound goes: the connection, or the mic test in Settings. */
export interface MicSink {
  sendBinary(b: Uint8Array): void;
  clock: { now(): number };
}

export class Mic {
  private constructor(
    private ctx: AudioContext,
    private stream: MediaStream,
    private node: AudioWorkletNode,
  ) {}

  static async start(conn: MicSink, on: { level(v: number): void; ended(): void }): Promise<Mic> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    for (const t of stream.getTracks()) t.addEventListener("ended", () => on.ended()); // unplugged, or taken away
    const ctx = new AudioContext();
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
    await ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    const src = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, "livepad-tap");
    const rs = new Resampler(ctx.sampleRate, AUDIO_SAMPLE_RATE);
    const framer = new Framer(AUDIO_SAMPLE_RATE / 10, (f) => conn.sendBinary(f));
    node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      const chunk = e.data;
      on.level(micLevel(chunk));
      // session time of this chunk's first sample: now minus its duration and the input latency
      const lead = (chunk.length / ctx.sampleRate) * 1000 + (ctx.baseLatency || 0) * 1000;
      const t = conn.clock.now() - lead;
      framer.push(rs.push(chunk), t);
    };
    src.connect(node);
    // the worklet needs a pull from the graph; route through a muted gain so nothing plays
    const mute = ctx.createGain();
    mute.gain.value = 0;
    node.connect(mute).connect(ctx.destination);
    return new Mic(ctx, stream, node);
  }

  async stop(): Promise<void> {
    this.node.disconnect();
    for (const t of this.stream.getTracks()) t.stop();
    await this.ctx.close();
  }
}
