import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SpeechUsage } from "../../src/speech/usage.js";
import { tempDir } from "../tmp.js";

const at = (day: number, hour = 10) => new Date(2026, 11, day, hour).getTime();

function ledger(now: () => number, creditAud = 304) {
  return new SpeechUsage({ file: join(tempDir("lp-usage-"), "speech-usage.json"), audPerHour: 0.556, creditAud, now });
}

describe("SpeechUsage", () => {
  it("adds up billed time by day and survives a restart", () => {
    let t = at(13);
    const u = ledger(() => t);
    u.add(1800);
    u.add(1800);
    t = at(14);
    u.add(3600);
    const again = new SpeechUsage({ ...u.o });
    expect(again.summary()).toMatchObject({ todayHours: 1, totalHours: 2, totalAud: 1.11 });
    expect(Object.keys((JSON.parse(readFileSync(u.o.file, "utf8")) as { days: object }).days)).toEqual(["2026-12-13", "2026-12-14"]);
  });

  it("says how long the credit lasts at the recent rate", () => {
    let t = at(1);
    const u = ledger(() => t);
    for (let d = 1; d <= 10; d++) {
      t = at(d);
      u.add(3600);
    }
    const s = u.summary();
    expect(s.hoursPerDay).toBeCloseTo(1, 2);
    expect(s.creditLeftAud).toBeCloseTo(298.44, 1);
    expect(s.daysLeft).toBe(536);
  });

  it("makes no forecast before anything was used, and never goes under zero", () => {
    const u = ledger(() => at(13), 0.5);
    expect(u.summary()).toMatchObject({ totalHours: 0, daysLeft: null, since: null });
    u.add(3600 * 4);
    expect(u.summary()).toMatchObject({ creditLeftAud: 0, daysLeft: 0 });
  });

  it("tells once when the credit passes a half, a fifth and a twentieth", () => {
    const told: number[] = [];
    const u = new SpeechUsage({ file: join(tempDir("lp-usage-"), "u.json"), audPerHour: 1, creditAud: 10, now: () => at(13), onLow: (left) => told.push(left) });
    for (let i = 0; i < 10; i++) u.add(3600);
    expect(told).toEqual([50, 20, 0]);
  });
});
