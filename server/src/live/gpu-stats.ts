// What the server remembers about the GPU worker between restarts, in <dataDir>/gpu-stats.json:
// - the last 10 cold starts (ms from "warming" to "ready"), for the etaMs sent with gpu: warming;
// - per day, how many speculative warm-ups (warm on open) no round followed. After
//   MAX_UNFOLLOWED of them in a day, warm on open stops until the next day; the first-input
//   warm-up still runs.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const KEEP_COLD_STARTS = 10;
export const MAX_UNFOLLOWED = 5;
/** A "warming" shorter than this found the worker already up (e.g. after a server restart): not a cold start. */
export const MIN_COLD_START_MS = 5000;

interface StatsFile {
  coldStartsMs: number[];
  speculative: { day: string; unfollowed: number };
}

export function median(xs: number[]): number | undefined {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

/** Time left while warming: the median cold start minus the time already waited, never negative. */
export function etaMs(coldStartsMs: number[], waitedMs: number): number | undefined {
  const m = median(coldStartsMs);
  return m === undefined ? undefined : Math.max(0, Math.round(m - waitedMs));
}

/** Local calendar day, e.g. 2026-12-11 (the cap resets at local midnight). */
export function localDay(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export class GpuStats {
  private data: StatsFile;

  constructor(
    private file: string,
    private now: () => number = Date.now,
  ) {
    this.data = { coldStartsMs: [], speculative: { day: "", unfollowed: 0 } };
    if (existsSync(file)) {
      try {
        const d = JSON.parse(readFileSync(file, "utf8")) as Partial<StatsFile>;
        if (Array.isArray(d.coldStartsMs)) this.data.coldStartsMs = d.coldStartsMs.filter((x) => typeof x === "number" && x > 0).slice(-KEEP_COLD_STARTS);
        if (d.speculative && typeof d.speculative.day === "string" && typeof d.speculative.unfollowed === "number") this.data.speculative = { ...d.speculative };
      } catch {
        // a damaged file starts over
      }
    }
  }

  get coldStartsMs(): number[] {
    return [...this.data.coldStartsMs];
  }

  addColdStart(ms: number): void {
    if (!(ms >= MIN_COLD_START_MS)) return;
    this.data.coldStartsMs = [...this.data.coldStartsMs, Math.round(ms)].slice(-KEEP_COLD_STARTS);
    this.save();
  }

  eta(waitedMs: number): number | undefined {
    return etaMs(this.data.coldStartsMs, waitedMs);
  }

  /** Speculative warm-ups today that no round followed. */
  unfollowedToday(): number {
    return this.data.speculative.day === localDay(this.now()) ? this.data.speculative.unfollowed : 0;
  }

  /** May warm on open still fire today? */
  speculativeAllowed(): boolean {
    return this.unfollowedToday() < MAX_UNFOLLOWED;
  }

  addUnfollowed(): void {
    const day = localDay(this.now());
    this.data.speculative = { day, unfollowed: (this.data.speculative.day === day ? this.data.speculative.unfollowed : 0) + 1 };
    this.save();
  }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data, null, 1) + "\n");
    renameSync(`${this.file}.tmp`, this.file);
  }
}
