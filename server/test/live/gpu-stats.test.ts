import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { etaMs, GpuStats, localDay, median } from "../../src/live/gpu-stats.js";
import { tempDir } from "../tmp.js";

describe("gpu stats", () => {
  it("median and eta: the median cold start minus the time waited, never negative", () => {
    expect(median([])).toBeUndefined();
    expect(median([30, 10, 20])).toBe(20);
    expect(median([10, 20, 30, 40])).toBe(25);
    expect(etaMs([], 1000)).toBeUndefined();
    expect(etaMs([20_000, 40_000, 30_000], 5000)).toBe(25_000);
    expect(etaMs([20_000], 26_000)).toBe(0);
  });

  it("keeps the last 10 cold starts across restarts", () => {
    const f = join(tempDir("livepad-gs-"), "gpu-stats.json");
    const a = new GpuStats(f);
    a.addColdStart(1200); // the worker was already up: not a cold start
    for (let i = 1; i <= 12; i++) a.addColdStart(i * 10_000);
    expect(a.coldStartsMs).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((x) => x * 10_000));
    expect(new GpuStats(f).coldStartsMs).toHaveLength(10);
    expect(JSON.parse(readFileSync(f, "utf8")).coldStartsMs).toHaveLength(10);
  });

  it("allows 5 unfollowed speculative warm-ups a day, persisted, reset the next day", () => {
    const f = join(tempDir("livepad-gs-"), "gpu-stats.json");
    let t = new Date(2026, 11, 11, 9).getTime();
    const a = new GpuStats(f, () => t);
    for (let i = 0; i < 4; i++) a.addUnfollowed();
    expect(a.speculativeAllowed()).toBe(true);
    a.addUnfollowed();
    expect(a.speculativeAllowed()).toBe(false);
    expect(new GpuStats(f, () => t).speculativeAllowed()).toBe(false);
    t = new Date(2026, 11, 12, 0, 5).getTime();
    expect(new GpuStats(f, () => t).speculativeAllowed()).toBe(true);
    expect(localDay(t)).toBe("2026-12-12");
  });

  it("a damaged file starts over", () => {
    const dir = tempDir("livepad-gs-");
    const f = join(dir, "gpu-stats.json");
    writeFileSync(f, "{oops");
    expect(new GpuStats(f).coldStartsMs).toEqual([]);
  });
});
