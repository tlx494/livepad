// The engine choice for a mic run: Deepgram when ~/.config/livepad/deepgram.env holds a key
// that works, otherwise this computer's own engine (the Apple sidecar on a Mac, nothing on
// Windows and Linux). The key is read at each mic run, so adding one needs no restart.
// A run that loses Deepgram carries on in the local engine from the first word without a
// final, and the person gets one line about it. Without a local engine the audio waits for
// Deepgram to come back.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Stt, SttCallbacks, SttSegment, SttStartOptions, SttStream } from "../providers/types.js";
import { strings } from "../strings.js";
import { DeepgramStream, type DeepgramOptions, type Trouble } from "./deepgram.js";

/** DEEPGRAM_API_KEY from <configDir>/deepgram.env; undefined when there is none. */
export function readDeepgramKey(configDir: string): string | undefined {
  const file = join(configDir, "deepgram.env");
  if (!existsSync(file)) return undefined;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  const m = /^[ \t]*(?:export[ \t]+)?DEEPGRAM_API_KEY[ \t]*=[ \t]*(.*)$/m.exec(text);
  return m?.[1]!.trim().replace(/^(["'])(.*)\1$/, "$2") || undefined;
}

export interface CloudSttOptions {
  configDir: string;
  /** the engine without Deepgram; name "none" when this computer has none */
  local: Stt;
  deepgram: Omit<DeepgramOptions, "apiKey" | "onTrouble" | "log">;
  log?: (m: string) => void;
  now?: () => number;
}

type Reason = Trouble | "missing";

/** A key Deepgram refused is asked about again after this long (it may have been given more rights). */
const REFUSED_FOR_MS = 10 * 60000;
/** Deepgram that did not answer counts as down for this long, or until it works again. */
const DOWN_FOR_MS = 60000;

export class CloudStt implements Stt {
  /** reasons already told, until Deepgram works again */
  private told = new Set<Reason>();
  private refused: { key: string; until: number } | undefined;
  private downUntil = -Infinity;
  private listeners: ((ok: boolean) => void)[] = [];
  private last: boolean | undefined;

  constructor(private o: CloudSttOptions) {
    o.local.onAvailable?.(() => this.check());
  }

  /** The engine the next mic run starts with; "none" = no speech on this computer. */
  get name(): string {
    const key = this.key();
    return key ? "deepgram" : this.hasLocal ? this.o.local.name : "none";
  }

  /** True while a run started now would give words: an engine of this computer's own, or a Deepgram that answers. */
  get available(): boolean {
    return this.hasLocal || (!!this.key() && this.now() >= this.downUntil);
  }

  onAvailable(cb: (ok: boolean) => void): void {
    this.last ??= this.available;
    this.listeners.push(cb);
  }

  /** Tell the listeners if speech came or went. */
  private check(): void {
    const ok = this.available;
    if (ok === this.last) return;
    this.last = ok;
    for (const cb of this.listeners) cb(ok);
  }

  /** The key, unless Deepgram refused it a moment ago. */
  private key(): string | undefined {
    const k = readDeepgramKey(this.o.configDir);
    return k && !this.isRefused(k) ? k : undefined;
  }

  private isRefused(key: string): boolean {
    return this.refused?.key === key && this.now() < this.refused.until;
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private get hasLocal(): boolean {
    return this.o.local.name !== "none" && this.o.local.available !== false;
  }

  private tell(cb: SttCallbacks, r: Reason): void {
    this.o.log?.(`speech: Deepgram ${r}; ${this.hasLocal ? `using ${this.o.local.name}` : r === "unreachable" ? "keeping the audio until it is back" : "no other engine here"}`);
    if (this.told.has(r)) return;
    this.told.add(r);
    cb.onNotice?.(noticeFor(r, this.hasLocal));
  }

  start(cb: SttCallbacks, opts: SttStartOptions = {}): SttStream {
    const key = readDeepgramKey(this.o.configDir);
    if (!key) {
      this.tell(cb, "missing");
      return this.o.local.start(cb, opts);
    }
    if (this.isRefused(key)) return this.o.local.start(cb, opts);
    this.refused = undefined;
    return new CloudRun(
      { ...this.o.deepgram, apiKey: key, ...(this.o.log ? { log: this.o.log } : {}) },
      this.o.local,
      cb,
      opts,
      (r) => {
        const ms = r === "unreachable" ? DOWN_FOR_MS : REFUSED_FOR_MS;
        // a refusal (key, credit, request) skips Deepgram for a while; silence is tried again at every run
        if (r === "unreachable") this.downUntil = this.now() + ms;
        else this.refused = { key, until: this.now() + ms };
        setTimeout(() => this.check(), ms + 5).unref();
        this.tell(cb, r);
        this.check();
        return this.hasLocal;
      },
      () => {
        this.told.clear();
        this.downUntil = -Infinity;
        this.check();
      },
    );
  }
}

export function noticeFor(r: Reason, hasLocal: boolean): string {
  switch (r) {
    case "missing":
      return hasLocal ? strings.speechNoKey : strings.speechNoKeyOff;
    case "rejected":
      return hasLocal ? strings.speechKeyRefused : strings.speechKeyRefusedOff;
    case "credit":
      return hasLocal ? strings.speechNoCredit : strings.speechNoCreditOff;
    case "refused":
      return hasLocal ? strings.speechRefused : strings.speechRefusedOff;
    case "unreachable":
      return hasLocal ? strings.speechUnreachable : strings.speechWaiting;
  }
}

/** One mic run: Deepgram first, the local engine from where Deepgram stopped if it must. */
class CloudRun implements SttStream {
  private cloud: DeepgramStream;
  private local: SttStream | undefined;

  constructor(
    o: DeepgramOptions,
    private fallback: Stt,
    private cb: SttCallbacks,
    private opts: SttStartOptions,
    /** tells the person; true = move this run to the local engine */
    onTrouble: (t: Trouble) => boolean,
    onWorks: () => void,
  ) {
    let works = false;
    this.cloud = new DeepgramStream(
      { ...o, onTrouble: (t) => onTrouble(t) && this.takeOver() },
      {
        ...cb,
        onFinal: (s) => {
          if (!works) onWorks();
          works = true;
          cb.onFinal(s);
        },
      },
      opts,
    );
  }

  get ready(): boolean {
    return this.local ? (this.local.ready ?? true) : this.cloud.ready;
  }

  private takeOver(): void {
    const h = this.cloud.handOver();
    const ids = new Map<string, string>();
    let carry = h.carryId;
    const map = (s: SttSegment): SttSegment => {
      if (carry && !ids.has(s.id)) {
        ids.set(s.id, carry);
        carry = undefined;
      }
      return { ...s, id: ids.get(s.id) ?? s.id, words: s.words.map((w) => ({ ...w, t0: Math.round(w.t0 + h.offsetMs), t1: Math.round(w.t1 + h.offsetMs) })) };
    };
    this.local = this.fallback.start({ ...this.cb, onPartial: (s) => this.cb.onPartial(map(s)), onFinal: (s) => this.cb.onFinal(map(s)) }, this.opts);
    for (const pcm of h.audio) this.local.write(pcm);
  }

  write(pcm: Int16Array): void {
    (this.local ?? this.cloud).write(pcm);
  }

  async end(): Promise<void> {
    if (!this.local) await this.cloud.end();
    await this.local?.end();
  }
}
