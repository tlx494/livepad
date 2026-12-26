// Speech-to-text through the Apple SpeechAnalyzer sidecar (stt/apple, binary
// livepad-stt). One sidecar process per mic run: PCM16 goes to its stdin,
// JSON lines come back on stdout. Word times from the sidecar are ms from the
// start of its own stdin; this provider adds the offset of each restart so the
// mic run always sees offsets into its whole audio stream.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import type { Word } from "../../../shared/src/protocol.js";
import { newId } from "../ids.js";
import { correctText, correctWords } from "./stt-glossary.js";
import type { Stt, SttCallbacks, SttStartOptions, SttStream } from "./types.js";

const RATE = 16000;

export type SidecarLine =
  | { type: "ready" }
  | { type: "partial"; text: string }
  | { type: "final"; text: string; words: Word[] }
  | { type: "error"; text: string };

function isWord(x: unknown): x is Word {
  const w = x as Word;
  return typeof w === "object" && w !== null && typeof w.w === "string" && Number.isFinite(w.t0) && Number.isFinite(w.t1);
}

export function parseSidecarLine(line: string): SidecarLine | null {
  let o: unknown;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  const m = o as { type?: unknown; text?: unknown; words?: unknown };
  if (typeof m !== "object" || m === null) return null;
  switch (m.type) {
    case "ready":
      return { type: "ready" };
    case "partial":
    case "error":
      return typeof m.text === "string" ? { type: m.type, text: m.text } : null;
    case "final":
      if (typeof m.text !== "string" || !Array.isArray(m.words) || !m.words.every(isWord)) return null;
      return { type: "final", text: m.text, words: m.words.map((w: Word) => ({ w: w.w, t0: w.t0, t1: w.t1 })) };
    default:
      return null;
  }
}

export interface AppleSttOptions {
  /** program and leading arguments, e.g. [".../livepad-stt"] */
  command: string[];
  locale?: string;
  module?: "speech" | "dictation";
  /** silence after speech that forces a final; 0 leaves it to the model */
  endpointMs?: number;
  /** with an endpoint: finalize this far past the end of speech */
  padMs?: number;
  /** restarts per mic run before giving up */
  maxRestarts?: number;
  restartDelayMs?: number;
  /** audio re-sent to a restarted sidecar, so a crash mid-word loses nothing */
  replayMs?: number;
  env?: NodeJS.ProcessEnv;
  /** after it gave up, the engine counts as unavailable for this long */
  failedForMs?: number;
  log?: (m: string) => void;
}

export class AppleStt implements Stt {
  readonly name = "apple";
  private failedUntil = -Infinity;
  private listeners: ((ok: boolean) => void)[] = [];
  constructor(private o: AppleSttOptions) {}

  /** False for a while after the sidecar gave up (crashed on every restart). */
  get available(): boolean {
    return Date.now() >= this.failedUntil;
  }

  onAvailable(cb: (ok: boolean) => void): void {
    this.listeners.push(cb);
  }

  private tell(): void {
    for (const cb of this.listeners) cb(this.available);
  }

  start(cb: SttCallbacks, opts: SttStartOptions = {}): SttStream {
    return new AppleSttStream(this.o, {
      ...cb,
      onReady: () => {
        if (!this.available) {
          this.failedUntil = -Infinity;
          this.tell();
        }
        cb.onReady?.();
      },
    }, opts, () => {
      const ms = this.o.failedForMs ?? 10 * 60000;
      this.failedUntil = Date.now() + ms;
      setTimeout(() => this.tell(), ms + 5).unref();
      this.tell();
    });
  }
}

interface Chunk {
  start: number; // sample offset in the mic run's stream
  pcm: Buffer;
}

class AppleSttStream implements SttStream {
  private child: ChildProcessWithoutNullStreams | null = null;
  private sent = 0; // samples written to this stream
  private base = 0; // stream offset (samples) of the current sidecar's first sample
  private history: Chunk[] = [];
  private restarts = 0;
  private ended = false;
  private failed = false;
  private segId = newId("seg");
  private lastFinalMs = -1;
  private exited: Promise<void> = Promise.resolve();
  private restartTimer: NodeJS.Timeout | null = null;
  private _ready = false;

  constructor(
    private o: AppleSttOptions,
    private cb: SttCallbacks,
    private opts: SttStartOptions,
    private gaveUp: () => void = () => {},
  ) {
    this.spawn();
  }

  private get hints(): string[] {
    return this.opts.hints ?? [];
  }

  get ready(): boolean {
    return this._ready;
  }

  private args(): string[] {
    const a = ["--locale", this.o.locale ?? "en-AU", "--module", this.o.module ?? "speech", "--endpoint-ms", String(this.o.endpointMs ?? 0), "--pad-ms", String(this.o.padMs ?? 300)];
    const hints = (this.opts.hints ?? []).map((h) => h.replace(/,/g, " ").trim()).filter(Boolean);
    if (hints.length) a.push("--hints", hints.join(","));
    return a;
  }

  private log(m: string): void {
    this.o.log?.(`stt-apple: ${m}`);
  }

  private spawn(): void {
    const [cmd, ...lead] = this.o.command;
    if (!cmd) throw new Error("stt-apple: empty command");
    const child = spawn(cmd, [...lead, ...this.args()], { env: this.o.env ?? process.env, stdio: ["pipe", "pipe", "pipe"] });
    this.child = child;
    this._ready = false;
    const offsetMs = (this.base * 1000) / RATE;
    child.stdin.on("error", (e) => this.log(`stdin: ${e.message}`));
    createInterface({ input: child.stderr }).on("line", (l) => this.log(l));
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (l) => this.line(l, offsetMs));
    const closed = new Promise<void>((resolve) => lines.once("close", resolve));
    this.exited = new Promise<void>((resolve) => {
      child.once("close", (code, signal) => {
        void closed.then(() => {
          if (this.child === child) this.child = null;
          this.onExit(code, signal);
          resolve();
        });
      });
      child.once("error", (e) => {
        this.log(`spawn: ${e.message}`);
      });
    });
  }

  private line(l: string, offsetMs: number): void {
    const m = parseSidecarLine(l);
    if (!m) {
      if (l.trim()) this.log(`bad line: ${l.slice(0, 200)}`);
      return;
    }
    switch (m.type) {
      case "ready":
        this._ready = true;
        this.cb.onReady?.();
        return;
      case "error":
        this.cb.onError?.(new Error(m.text));
        return;
      case "partial":
        if (!m.text) return;
        this.cb.onPartial({ id: this.segId, text: correctText(m.text, this.hints), words: [], final: false });
        return;
      case "final": {
        const words = correctWords(m.words, this.hints)
          .map((w) => ({ w: w.w, t0: Math.round(w.t0 + offsetMs), t1: Math.round(w.t1 + offsetMs) }))
          // after a restart the replayed audio may yield words that were already final
          .filter((w) => w.t1 > this.lastFinalMs);
        if (!words.length) return;
        const text = words.map((w) => w.w).join(" ");
        this.lastFinalMs = Math.max(this.lastFinalMs, words[words.length - 1]!.t1);
        this.cb.onFinal({ id: this.segId, text, words, final: true });
        this.segId = newId("seg");
        return;
      }
    }
  }

  private onExit(code: number | null, signal: NodeJS.Signals | null): void {
    this._ready = false;
    if (this.ended) return;
    this.log(`sidecar exited (code ${code}, signal ${signal})`);
    if (this.restarts >= (this.o.maxRestarts ?? 5)) {
      this.failed = true;
      this.history = [];
      this.gaveUp();
      this.cb.onError?.(new Error(`speech-to-text stopped after ${this.restarts} restarts`));
      return;
    }
    this.restarts++;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.ended) return;
      this.respawn();
    }, this.o.restartDelayMs ?? 500);
  }

  private respawn(): void {
    const replay = Math.round(((this.o.replayMs ?? 3000) * RATE) / 1000);
    const from = Math.max(0, this.deadAt - replay);
    const keep = this.history.filter((c) => c.start + c.pcm.length / 2 > from);
    this.base = keep[0]?.start ?? this.sent;
    this.spawn();
    for (const c of keep) this.child!.stdin.write(c.pcm);
    this.trim();
  }

  private deadAt = 0;

  write(pcm: Int16Array): void {
    if (this.ended || this.failed) return;
    const buf = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    const chunk: Chunk = { start: this.sent, pcm: Buffer.from(buf) };
    this.sent += pcm.length;
    this.history.push(chunk);
    if (this.child && this.child.exitCode === null && !this.child.stdin.destroyed) {
      this.child.stdin.write(chunk.pcm);
      this.deadAt = this.sent;
      this.trim();
    }
  }

  /** keep only the replay window while a sidecar is alive */
  private trim(): void {
    const replay = Math.round(((this.o.replayMs ?? 3000) * RATE) / 1000);
    while (this.history.length > 1 && this.history[0]!.start + this.history[0]!.pcm.length / 2 <= this.sent - replay) this.history.shift();
    if (replay === 0) this.history = [];
  }

  async end(): Promise<void> {
    // a restart that is due must still run so the audio since the crash is transcribed
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
      this.respawn();
    }
    this.ended = true;
    const child = this.child;
    if (!child) return;
    child.stdin.end();
    const kill = setTimeout(() => child.kill("SIGKILL"), 15000);
    await this.exited;
    clearTimeout(kill);
  }
}
