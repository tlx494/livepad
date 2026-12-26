// One mic run: LPA1 frames from a client go to a WAV file and to the STT
// stream; STT segments come back in stream time and leave in session time.
// Each frame's session stamp goes to `<name>.times.jsonl` beside the WAV, so a
// later re-transcription of the file maps its word times to the session clock.
import { decodeAudioFrame } from "../../../shared/src/audio.js";
import { AUDIO_SAMPLE_RATE, type Segment } from "../../../shared/src/protocol.js";
import type { Stt, SttSegment, SttStartOptions, SttStream } from "../providers/types.js";
import { closeSync, openSync, writeSync } from "node:fs";
import { AudioTimeline, timesPath } from "./timeline.js";
import { WavWriter } from "./wav.js";

export interface MicSink {
  partial(seg: Segment): void;
  final(seg: Segment): void;
  /** one plain line from the speech engine for the person */
  notice?(text: string): void;
  /** speech spend in AUD */
  cost?(aud: number): void;
}

export class MicRun {
  private wav: WavWriter;
  private tl = new AudioTimeline(AUDIO_SAMPLE_RATE);
  private stream: SttStream;
  /** per-frame stamps, appended as frames arrive so a crash keeps them */
  private times: number;
  lastSeq = -1;
  readonly startedAt = Date.now();
  /** when the client was last asked to turn a forgotten mic off */
  askedAt = 0;
  frames = 0;

  constructor(readonly path: string, stt: Stt, private sink: MicSink, sttOpts: SttStartOptions = {}) {
    this.wav = new WavWriter(path, AUDIO_SAMPLE_RATE);
    this.times = openSync(timesPath(path), "w");
    this.stream = stt.start(
      {
        onPartial: (s) => this.sink.partial(this.map(s, false)),
        onFinal: (s) => this.sink.final(this.map(s, true)),
        onNotice: (text) => this.sink.notice?.(text),
        onCost: (aud) => this.sink.cost?.(aud),
      },
      sttOpts,
    );
  }

  private map(s: SttSegment, final: boolean): Segment {
    const words = s.words.map((w) => {
      const out = { ...w, t0: this.tl.toSession(w.t0), t1: this.tl.toSession(w.t1) };
      return out;
    });
    const t0 = words[0]?.t0 ?? this.tl.toSession(0);
    const t1 = words[words.length - 1]?.t1 ?? t0;
    return { id: s.id, text: s.text, words, final, t0, t1 };
  }

  /** Returns false for a malformed frame. */
  frame(bytes: Uint8Array): boolean {
    const f = decodeAudioFrame(bytes);
    if (!f) return false;
    this.lastSeq = f.seq;
    this.frames++;
    const offsetMs = this.tl.add(f.t, f.pcm.length);
    writeSync(this.times, `[${offsetMs},${f.t},${f.seq}]\n`);
    this.wav.write(f.pcm);
    this.stream.write(f.pcm);
    return true;
  }

  async close(): Promise<void> {
    this.wav.close();
    closeSync(this.times);
    await this.stream.end();
  }
}
