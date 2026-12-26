import { afterEach, describe, expect, it, vi } from "vitest";
import { LIVE_INK_TTL_MS, LiveInk, type ProgressIn } from "../../src/net/live-ink.js";

const prog = (id: string, xs: number[], pageId = "pg_1"): ProgressIn => ({
  id,
  pageId,
  tool: "pen",
  color: "#111111",
  width: 3,
  points: xs.map((x, i) => ({ x, y: x, p: 0.5, t: i })),
});

describe("LiveInk", () => {
  afterEach(() => vi.useRealTimers());

  it("accumulates the points of each stroke id per session and page", () => {
    const ink = new LiveInk(() => 0);
    ink.progress("ses_a", prog("st_1", [1, 2]), "c1");
    ink.progress("ses_a", prog("st_1", [3]), "c1");
    ink.progress("ses_a", prog("st_2", [9], "pg_2"));
    ink.progress("ses_b", prog("st_1", [5]));
    const a = ink.visible("ses_a", "pg_1");
    expect(a).toHaveLength(1);
    expect(a[0]!.points.map((p) => p.x)).toEqual([1, 2, 3]);
    expect(a[0]!.by).toBe("c1");
    expect(ink.visible("ses_a", "pg_2")).toHaveLength(1);
    expect(ink.visible("ses_b", "pg_1")[0]!.points).toHaveLength(1);
    ink.close();
  });

  it("drops a stroke when its stroke.add arrives and ignores late progress for it", () => {
    const ink = new LiveInk(() => 0);
    const changes: string[] = [];
    ink.on("change", (s: string, p: string) => changes.push(`${s}/${p}`));
    ink.progress("ses_a", prog("st_1", [1]));
    ink.finish("ses_a", "st_1");
    expect(ink.visible("ses_a", "pg_1")).toEqual([]);
    ink.progress("ses_a", prog("st_1", [2]));
    expect(ink.visible("ses_a", "pg_1")).toEqual([]);
    expect(changes).toEqual(["ses_a/pg_1", "ses_a/pg_1"]);
    ink.close();
  });

  it("drops a stroke after 5 s without an update, and keeps one still updating", () => {
    let t = 0;
    const ink = new LiveInk(() => t);
    ink.progress("ses_a", prog("st_1", [1]));
    ink.progress("ses_a", prog("st_2", [1]));
    t = 4000;
    ink.progress("ses_a", prog("st_2", [2]));
    t = LIVE_INK_TTL_MS;
    expect(ink.visible("ses_a", "pg_1").map((s) => s.id)).toEqual(["st_2"]);
    t = 4000 + LIVE_INK_TTL_MS;
    expect(ink.visible("ses_a", "pg_1")).toEqual([]);
    ink.close();
  });

  it("expires by itself on a timer and says which page changed", () => {
    vi.useFakeTimers();
    const ink = new LiveInk(() => Date.now());
    const changes: string[] = [];
    ink.progress("ses_a", prog("st_1", [1]));
    ink.on("change", (s: string, p: string) => changes.push(`${s}/${p}`));
    vi.advanceTimersByTime(LIVE_INK_TTL_MS - 100);
    expect(changes).toEqual([]);
    vi.advanceTimersByTime(200);
    expect(changes).toEqual(["ses_a/pg_1"]);
    ink.close();
  });

  it("version changes with every new point", () => {
    const ink = new LiveInk(() => 0);
    const v0 = ink.version("ses_a", "pg_1");
    ink.progress("ses_a", prog("st_1", [1]));
    const v1 = ink.version("ses_a", "pg_1");
    ink.progress("ses_a", prog("st_1", [2]));
    expect(new Set([v0, v1, ink.version("ses_a", "pg_1")]).size).toBe(3);
    ink.close();
  });
});
