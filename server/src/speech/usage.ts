// Keeps how much audio Deepgram was sent, day by day, so LivePad can say how fast the credit goes
// Deepgram's own billing figures need a key with billing rights, which a speech key does not
// have, so this is LivePad's count at list price. One small JSON file: { days: { "2026-12-13": seconds } }.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../config.js";

export interface SpeechUsageOptions {
  file: string;
  audPerHour: number;
  /** what the account started with, in AUD */
  creditAud: number;
  now?: () => number;
  /** the credit fell to half, a fifth or a twentieth: percent left */
  onLow?: (percentLeft: number) => void;
}

export interface SpeechUsageSummary {
  since: string | null;
  todayHours: number;
  monthHours: number;
  monthAud: number;
  totalHours: number;
  totalAud: number;
  /** average over the last 14 days, or since the first day of use when that is shorter */
  hoursPerDay: number;
  creditAud: number;
  creditLeftAud: number;
  /** at hoursPerDay; null before any use */
  daysLeft: number | null;
}

const STEPS = [0.5, 0.2, 0.05];
const DAY = 86_400_000;
const r2 = (x: number) => Math.round(x * 100) / 100;

function dayKey(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export class SpeechUsage {
  constructor(readonly o: SpeechUsageOptions) {}

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private days(): Record<string, number> {
    if (!existsSync(this.o.file)) return {};
    try {
      return (JSON.parse(readFileSync(this.o.file, "utf8")) as { days?: Record<string, number> }).days ?? {};
    } catch {
      return {};
    }
  }

  private aud(seconds: number): number {
    return (seconds / 3600) * this.o.audPerHour;
  }

  add(seconds: number): void {
    if (!(seconds > 0)) return;
    const days = this.days();
    const sum = () => Object.values(days).reduce((a, b) => a + b, 0);
    const left = () => 1 - this.aud(sum()) / this.o.creditAud;
    const before = left();
    const k = dayKey(this.now());
    days[k] = Math.round(((days[k] ?? 0) + seconds) * 10) / 10;
    writeFileSync(`${this.o.file}.tmp`, JSON.stringify({ days }));
    renameSync(`${this.o.file}.tmp`, this.o.file);
    const after = left();
    if (STEPS.some((s) => before > s + 1e-9 && after <= s + 1e-9)) this.o.onLow?.(Math.max(0, Math.round(after * 100)));
  }

  summary(): SpeechUsageSummary {
    const days = this.days();
    const keys = Object.keys(days).sort();
    const today = dayKey(this.now());
    const sum = (f: (k: string) => boolean) => keys.filter(f).reduce((a, k) => a + days[k]!, 0);
    const total = sum(() => true);
    const first = keys[0] ?? null;
    const age = first ? Math.round((new Date(`${today}T12:00:00`).getTime() - new Date(`${first}T12:00:00`).getTime()) / DAY) + 1 : 0;
    const span = Math.max(1, Math.min(14, age));
    const from = dayKey(this.now() - (span - 1) * DAY);
    const perDay = sum((k) => k >= from) / span;
    const left = Math.max(0, this.o.creditAud - this.aud(total));
    return {
      since: first,
      todayHours: r2((days[today] ?? 0) / 3600),
      monthHours: r2(sum((k) => k.slice(0, 7) === today.slice(0, 7)) / 3600),
      monthAud: r2(this.aud(sum((k) => k.slice(0, 7) === today.slice(0, 7)))),
      totalHours: r2(total / 3600),
      totalAud: r2(this.aud(total)),
      hoursPerDay: r2(perDay / 3600),
      creditAud: r2(this.o.creditAud),
      creditLeftAud: r2(left),
      daysLeft: !first ? null : left === 0 ? 0 : perDay > 0 ? Math.floor(left / this.aud(perDay)) : null,
    };
  }
}

/** The record of this server's data folder. Every reader and writer goes through the file, so there is one count. */
export function speechUsage(cfg: Config, onLow?: (percentLeft: number) => void): SpeechUsage {
  return new SpeechUsage({
    file: join(cfg.dataDir, "speech-usage.json"),
    audPerHour: cfg.stt.deepgram.audPerHour,
    creditAud: cfg.stt.deepgramCreditAud,
    ...(onLow ? { onLow } : {}),
  });
}
