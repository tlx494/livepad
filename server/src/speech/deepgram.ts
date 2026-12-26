// One mic run on Deepgram Nova-3 (wss /v1/listen). Audio goes out as 16 kHz PCM, interim
// results come back as partials, and is_final pieces are joined until the pause (speech_final,
// UtteranceEnd or Finalize) into one final segment with word times on the run's own clock.
//
// Recovery follows developers.deepgram.com/docs/recovering-from-connection-errors-and-timeouts-...:
// audio is kept until a final covers it ("confirmed"), a ping watchdog finds silent drops, a new
// connection replays from the confirmed position at no more than 1.25x real time, and its word
// times are shifted by that position. When the line stays down for giveUpMs, or Deepgram refuses,
// `onTrouble` fires once and the owner (cloud-stt.ts) may take the rest of the run with handOver().
//
// Never logged: the key, and the address (it carries the project's names).
import WebSocket from "ws";
import { AUDIO_SAMPLE_RATE, type Word } from "../../../shared/src/protocol.js";
import { newId } from "../ids.js";
import { correctText, correctWords } from "../providers/stt-glossary.js";
import type { SttCallbacks, SttContext, SttStartOptions, SttStream } from "../providers/types.js";
import { KEYTERM_TOKENS, limitKeyterms, listenUrl, parseDeepgram, type ListenOptions } from "./deepgram-protocol.js";

/** rejected: the key; credit: the balance; refused: the request; unreachable: the network or the service */
export type Trouble = "rejected" | "credit" | "refused" | "unreachable";

export interface DeepgramOptions extends ListenOptions {
  apiKey: string;
  /** list price of one hour of audio with keyterms, in AUD */
  audPerHour: number;
  onTrouble?: (t: Trouble) => void;
  /** audio sent and billed, in seconds (the usage record) */
  onBilled?: (seconds: number) => void;
  log?: (m: string) => void;
  /** backlog is sent at most this many times faster than real time (Deepgram's limit is 1.25) */
  replayRate?: number;
  /** audio that may go out at once before the rate applies */
  burstMs?: number;
  connectTimeoutMs?: number;
  pingMs?: number;
  /** no frame of any kind for this long = a dead line */
  watchdogMs?: number;
  /** first wait between attempts; doubles up to 5 s */
  retryMs?: number;
  /** down for this long = unreachable */
  giveUpMs?: number;
  /** no audio for this long: send KeepAlive (Deepgram closes after about 12 s of nothing) */
  keepAliveMs?: number;
  /** no audio for this long with words in flight: ask for their final */
  finalizeIdleMs?: number;
  /** a talk without a pause becomes a final at the next piece after this */
  maxSegmentMs?: number;
  /** names and packets are read again this often */
  contextMs?: number;
  /** end(): how long the last words may take beyond sending the audio itself */
  endWaitMs?: number;
  /** unsent audio kept while the line is down */
  maxBufferMs?: number;
  tickMs?: number;
}

const DEFAULTS = {
  replayRate: 1.25,
  burstMs: 1000,
  connectTimeoutMs: 5000,
  pingMs: 1000,
  watchdogMs: 3000,
  retryMs: 250,
  giveUpMs: 8000,
  keepAliveMs: 4000,
  finalizeIdleMs: 1500,
  maxSegmentMs: 12000,
  contextMs: 3000,
  endWaitMs: 8000,
  maxBufferMs: 10 * 60000,
  tickMs: 100,
};

export interface HandOver {
  /** where in the run the audio starts */
  offsetMs: number;
  /** audio no final covers yet, in order */
  audio: Int16Array[];
  /** id of a partial still on screen; the next engine's first segment should replace it */
  carryId?: string;
}

interface Chunk {
  start: number; // sample offset in the run
  pcm: Int16Array;
}

interface Conn {
  ws: WebSocket;
  open: boolean;
  openedAt: number;
  /** run position (samples) of this connection's time zero */
  base: number;
  keyterms: string[];
  configuring: boolean;
  lastRx: number;
  lastPing: number;
  lastTx: number;
  closing: boolean;
  finalizedAt: number;
}

const RATE = AUDIO_SAMPLE_RATE;
const toMs = (samples: number) => (samples * 1000) / RATE;
const toSamples = (ms: number) => Math.round((ms * RATE) / 1000);
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export class DeepgramStream implements SttStream {
  private o: DeepgramOptions & typeof DEFAULTS;
  private conn: Conn | undefined;
  private chunks: Chunk[] = [];
  private total = 0;
  private confirmed = 0;
  private sendPos = 0;
  private allowance: number;
  private allowanceAt = Date.now();
  private lastWrite = Date.now();

  private parts: Word[] = [];
  private interim: Word[] = [];
  private segId = newId("seg");
  private shown = false;

  private context: SttContext;
  private contextAt = Date.now();
  private tokenBudget = KEYTERM_TOKENS;

  private downSince: number | undefined;
  private attempts = 0;
  private retry: NodeJS.Timeout | undefined;
  private troubled = false;
  private timer: NodeJS.Timeout;
  private tickAt = Date.now();
  private ended = false;
  private done = false;
  private finished: Promise<void>;
  private resolveFinished!: () => void;
  private endBy = Infinity;
  private unbilled = 0;
  private everOpen = false;

  constructor(
    o: DeepgramOptions,
    private cb: SttCallbacks,
    private opts: SttStartOptions = {},
  ) {
    const given = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as unknown as DeepgramOptions;
    this.o = { ...DEFAULTS, ...given };
    this.allowance = toSamples(this.o.burstMs);
    this.context = this.readContext();
    this.finished = new Promise((ok) => (this.resolveFinished = ok));
    this.timer = setInterval(() => this.tick(), this.o.tickMs);
    this.connect();
  }

  get ready(): boolean {
    return !!this.conn?.open;
  }

  private log(m: string): void {
    this.o.log?.(`deepgram: ${m.split(this.o.apiKey).join("[key]")}`);
  }

  private readContext(): SttContext {
    try {
      const c = this.opts.live?.();
      if (c) return c;
    } catch (e) {
      this.log(`names not read: ${(e as Error).message}`);
      if (this.context) return this.context;
    }
    return { hints: this.opts.hints ?? [], keyterms: this.opts.hints ?? [] };
  }

  // ---- connection ----

  private connect(): void {
    if (this.done || this.conn) return;
    const keyterms = limitKeyterms(this.context.keyterms, this.tokenBudget);
    let ws: WebSocket;
    try {
      ws = new WebSocket(listenUrl(this.o, keyterms), {
        headers: { Authorization: `Token ${this.o.apiKey}` },
        handshakeTimeout: this.o.connectTimeoutMs,
        perMessageDeflate: false,
      });
    } catch {
      // ws refuses a header with characters no key has; the owner is still being built, so later
      queueMicrotask(() => this.trouble("rejected"));
      return;
    }
    const now = Date.now();
    this.downSince ??= now;
    this.attempts++;
    const c: Conn = { ws, open: false, openedAt: 0, base: this.confirmed, keyterms, configuring: false, lastRx: now, lastPing: now, lastTx: now, closing: false, finalizedAt: -1 };
    this.conn = c;
    const mine = () => this.conn === c;
    ws.on("open", () => {
      if (!mine()) return;
      c.open = true;
      c.openedAt = c.lastRx = c.lastTx = Date.now();
      this.sendPos = c.base;
      this.allowance = toSamples(this.o.burstMs);
      this.allowanceAt = Date.now();
      this.log(`connected, ${c.keyterms.length} keyterms${this.everOpen ? `, replaying ${Math.round(toMs(this.total - c.base))} ms` : ""}`);
      this.everOpen = true;
      this.cb.onReady?.();
      this.pump();
    });
    ws.on("unexpected-response", (req, res) => {
      const status = res.statusCode ?? 0;
      const why = String(res.headers["dg-error"] ?? "").slice(0, 200);
      res.resume();
      req.destroy();
      if (mine()) this.refusedWith(c, status, why);
    });
    ws.on("pong", () => (c.lastRx = Date.now()));
    ws.on("message", (data, isBinary) => {
      c.lastRx = Date.now();
      if (!isBinary && mine()) this.message(c, String(data));
    });
    ws.on("error", (e) => mine() && this.lost(c, e.message));
    ws.on("close", (code, reason) => {
      if (!mine()) return;
      if (c.closing && code === 1000) this.finish();
      else this.lost(c, `closed ${code} ${String(reason).slice(0, 120)}`);
    });
  }

  private drop(c: Conn): void {
    if (this.conn === c) this.conn = undefined;
    c.ws.removeAllListeners();
    c.ws.on("error", () => {}); // terminating a socket that is still connecting reports an error
    c.ws.terminate();
  }

  private refusedWith(c: Conn, status: number, why: string): void {
    this.drop(c);
    if (status === 400 && /keyterm limit/i.test(why) && this.tokenBudget > 1) {
      this.tokenBudget = Math.floor(this.tokenBudget / 2);
      this.log(`keyterm list too long, trying ${this.tokenBudget} tokens`);
      return this.connect();
    }
    this.log(`refused with HTTP ${status} ${why}`);
    if (status === 401 || status === 403) return this.trouble("rejected");
    if (status === 402) return this.trouble("credit");
    if (status >= 400 && status < 500 && status !== 408 && status !== 429) return this.trouble("refused");
    this.again();
  }

  private lost(c: Conn, why: string): void {
    this.drop(c);
    this.log(`line lost (${why})`);
    this.downSince ??= Date.now();
    this.again();
  }

  private again(): void {
    if (this.done || this.retry) return;
    const wait = Math.min(5000, this.o.retryMs * 2 ** Math.min(10, Math.max(0, this.attempts - 1))) * (0.8 + Math.random() * 0.4);
    this.retry = setTimeout(() => {
      this.retry = undefined;
      this.connect();
    }, wait);
  }

  private trouble(t: Trouble): void {
    if (this.done) return;
    const final = t !== "unreachable";
    if (!this.troubled) {
      this.troubled = true;
      this.o.onTrouble?.(t);
    }
    // nobody took over: a refusal does not get better by asking again
    if (final && !this.done) this.finish();
  }

  // ---- clock: watchdog, keep-alive, keyterms, pacing, deadlines ----

  private tick(): void {
    const now = Date.now();
    const late = now - this.tickAt > Math.max(500, this.o.tickMs * 5);
    this.tickAt = now;
    if (this.done) return;
    if (now > this.endBy) {
      this.log("no answer at the end of the run");
      return this.finish();
    }
    if (this.downSince !== undefined && !this.troubled && now - this.downSince > this.o.giveUpMs) this.trouble("unreachable");
    if (now - this.contextAt >= this.o.contextMs) {
      this.contextAt = now;
      this.context = this.readContext();
    }
    const c = this.conn;
    if (!c?.open) return;
    // this process was busy or asleep: the silence was ours
    if (late) c.lastRx = now;
    if (now - c.lastRx > this.o.watchdogMs) return this.lost(c, `nothing heard for ${now - c.lastRx} ms`);
    if (now - c.lastPing >= this.o.pingMs) {
      c.lastPing = now;
      c.ws.ping();
    }
    if (now - c.openedAt > this.o.watchdogMs) this.works();
    this.pump();
    if (c.closing) return;
    this.configure(c);
    if (now - c.lastTx >= this.o.keepAliveMs) this.control(c, { type: "KeepAlive" });
    const inFlight = this.parts.length > 0 || this.interim.length > 0;
    if (inFlight && this.sendPos === this.total && now - this.lastWrite >= this.o.finalizeIdleMs && c.finalizedAt !== this.total) {
      c.finalizedAt = this.total;
      this.control(c, { type: "Finalize" });
    }
  }

  private control(c: Conn, m: { type: string; keyterms?: string[] }): void {
    c.lastTx = Date.now();
    c.ws.send(JSON.stringify(m));
  }

  /** One Configure at a time; the next waits for the answer. */
  private configure(c: Conn): void {
    if (c.configuring) return;
    const want = limitKeyterms(this.context.keyterms, this.tokenBudget);
    if (same(want, c.keyterms)) return;
    c.keyterms = want;
    c.configuring = true;
    this.log(`${want.length} keyterms now`);
    this.control(c, { type: "Configure", keyterms: want });
  }

  // ---- audio out ----

  write(pcm: Int16Array): void {
    if (this.ended || this.done || !pcm.length) return;
    this.chunks.push({ start: this.total, pcm: pcm.slice() });
    this.total += pcm.length;
    this.lastWrite = Date.now();
    const over = this.total - this.confirmed - toSamples(this.o.maxBufferMs);
    if (over > 0 && !this.conn?.open) {
      this.confirmed += over;
      this.trim();
    }
    this.pump();
  }

  private pump(): void {
    const c = this.conn;
    if (!c?.open || c.closing) return;
    const now = Date.now();
    this.allowance = Math.min(toSamples(this.o.burstMs), this.allowance + toSamples((now - this.allowanceAt) * this.o.replayRate));
    this.allowanceAt = now;
    let i = Math.max(0, this.chunks.length - 1);
    while (i > 0 && this.chunks[i]!.start > this.sendPos) i--;
    for (; i < this.chunks.length && this.allowance > 0; i++) {
      const ch = this.chunks[i]!;
      const pcm = this.sendPos > ch.start ? ch.pcm.subarray(this.sendPos - ch.start) : ch.pcm;
      if (!pcm.length) continue;
      c.ws.send(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
      c.lastTx = now;
      this.sendPos = ch.start + ch.pcm.length;
      this.allowance -= pcm.length;
      this.bill(pcm.length);
    }
    if (this.ended && this.sendPos >= this.total) {
      c.closing = true;
      this.control(c, { type: "CloseStream" });
    }
  }

  private bill(samples: number): void {
    this.unbilled += samples;
    if (this.unbilled >= 60 * RATE) this.settle();
  }

  private settle(): void {
    if (!this.unbilled) return;
    this.cb.onCost?.((this.unbilled / RATE / 3600) * this.o.audPerHour);
    this.o.onBilled?.(this.unbilled / RATE);
    this.unbilled = 0;
  }

  private trim(): void {
    while (this.chunks.length && this.chunks[0]!.start + this.chunks[0]!.pcm.length <= this.confirmed) this.chunks.shift();
  }

  // ---- words in ----

  /** The line works: it answered about audio, or stayed up a while. An open socket alone does not prove it. */
  private works(): void {
    this.downSince = undefined;
    this.attempts = 0;
    this.troubled = false;
  }

  private message(c: Conn, text: string): void {
    const m = parseDeepgram(text);
    if (!m) return;
    switch (m.kind) {
      case "results": {
        this.works();
        const shift = toMs(c.base);
        const from = toMs(this.confirmed);
        const words = m.words.map((w) => ({ w: w.w, t0: Math.round(w.t0 + shift), t1: Math.round(w.t1 + shift) })).filter((w) => w.t1 > from);
        if (!m.isFinal) {
          this.interim = words;
          this.partial();
          return;
        }
        this.interim = [];
        this.parts.push(...words);
        this.confirmed = Math.min(this.total, Math.max(this.confirmed, c.base + toSamples(m.endMs)));
        this.trim();
        if (m.speechFinal || m.fromFinalize || this.longEnough()) this.emit();
        else if (words.length) this.partial();
        return;
      }
      case "utteranceEnd":
        return this.emit();
      case "configured":
        c.configuring = false;
        return;
      case "configureFailed":
        c.configuring = false;
        this.log(`keyterms not changed: ${m.code}`);
        // c.keyterms keeps what was asked for, so only a shorter budget or a new list is sent again
        if (m.code === "CONFIGURE_KEYTERM_LIMIT_EXCEEDED" && this.tokenBudget > 1) this.tokenBudget = Math.floor(this.tokenBudget / 2);
        return;
      case "error":
        this.log(`error: ${m.text.slice(0, 200)}`);
        return;
      case "metadata":
        return;
    }
  }

  private longEnough(): boolean {
    const a = this.parts[0];
    const z = this.parts[this.parts.length - 1];
    if (!a || !z) return false;
    const span = z.t1 - a.t0;
    return span >= this.o.maxSegmentMs || (span >= this.o.maxSegmentMs / 2 && /[.?!]$/.test(z.w));
  }

  private partial(): void {
    const words = [...this.parts, ...this.interim];
    if (!words.length) return;
    this.shown = true;
    this.cb.onPartial({ id: this.segId, text: correctText(words.map((w) => w.w).join(" "), this.context.hints), words: [], final: false });
  }

  private emit(): void {
    if (!this.parts.length) return;
    const words = correctWords(this.parts, this.context.hints);
    this.parts = [];
    const id = this.segId;
    this.segId = newId("seg");
    this.shown = false;
    this.cb.onFinal({ id, text: words.map((w) => w.w).join(" "), words, final: true });
  }

  // ---- the end ----

  private stop(): void {
    this.done = true;
    clearInterval(this.timer);
    if (this.retry) clearTimeout(this.retry);
    if (this.conn) this.drop(this.conn);
    this.settle();
    this.resolveFinished();
  }

  private finish(): void {
    if (this.done) return;
    // words Deepgram never called final are better than nothing
    this.parts.push(...this.interim);
    this.interim = [];
    this.emit();
    this.chunks = [];
    this.stop();
  }

  /** Stop here and give the rest of the run to another engine. */
  handOver(): HandOver {
    const audio = this.chunks.map((c) => (c.start < this.confirmed ? c.pcm.subarray(this.confirmed - c.start) : c.pcm)).filter((p) => p.length);
    const offsetMs = toMs(this.confirmed);
    const carry = this.parts.length === 0 && this.shown ? this.segId : undefined;
    this.interim = [];
    this.emit();
    this.chunks = [];
    this.stop();
    return carry ? { offsetMs, audio, carryId: carry } : { offsetMs, audio };
  }

  async end(): Promise<void> {
    if (!this.ended) {
      this.ended = true;
      const unsent = toMs(this.total - (this.conn?.open ? this.sendPos : this.confirmed));
      this.endBy = Date.now() + unsent / this.o.replayRate + this.o.endWaitMs;
      if (this.total === 0) this.finish();
      else this.pump();
    }
    await this.finished;
  }
}
