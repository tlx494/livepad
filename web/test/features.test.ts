import { describe, expect, it } from "vitest";
import type { Intent, Round, Segment, Stroke } from "../../shared/src/protocol.js";
import { badgeMap, sessionStart, timecode } from "../src/logic/badges.js";
import { dateTitle, daysLeft, deleteOrder, galleryGroups, projectNames } from "../src/logic/gallery.js";
import { historyRounds, mergeRounds } from "../src/logic/history.js";
import { offlineReason } from "../src/logic/offline.js";
import { PROGRESS_TTL_MS, ProgressSender, ProgressStrokes } from "../src/logic/progress.js";
import { isTextTarget, shortcutFor, stepPage, type KeyLike } from "../src/logic/shortcuts.js";
import { throttle, type Timers } from "../src/logic/throttle.js";

const stroke = (id: string, t: number, pts: [number, number][], pageId = "pg1"): Stroke => ({
  id,
  pageId,
  tool: "pen",
  color: "#000000",
  width: 4,
  points: pts.map(([x, y], i) => ({ x, y, p: 0.5, t: t + i * 10 })),
});
const seg = (id: string, t0: number, text = "words"): Segment => ({ id, text, words: [], final: true, t0, t1: t0 + 500 });
const intent = (id: string, kind: Intent["kind"], strokeIds: string[], segmentIds: string[]): Intent => ({ id, kind, strokeIds, segmentIds });

describe("badges", () => {
  const strokes = [stroke("a", 1000, [[100, 200], [150, 250]]), stroke("b", 5000, [[400, 50], [420, 80]]), stroke("c", 9000, [[600, 600], [700, 610]]), stroke("z", 100, [[0, 0]], "pg2")];
  const segments = [seg("s1", 900), seg("s2", 4800), seg("s3", 12000), seg("gone", 13000, "")];
  const intents = [
    intent("i3", "speech+pen", ["c"], ["s2"]), // shares s2 with i2
    intent("i2", "speech+pen", ["b"], ["s2"]),
    intent("i1", "speech+pen", ["a"], ["s1"]),
    intent("ipen", "pen-only", ["z"], []),
    intent("ispeech", "speech-only", [], ["s3"]),
  ];
  const m = badgeMap({ strokes, segments, intents }, "pg1");

  it("numbers speech+pen intents by their first stroke, at the bbox top-left", () => {
    expect(m.strokes.map((b) => [b.n, b.intentId, b.x, b.y])).toEqual([
      [1, "i1", 100, 200],
      [2, "i2", 400, 50],
      [3, "i3", 600, 600],
    ]);
  });
  it("a pen-only intent gets no number; a speech-only line gets an empty badge", () => {
    expect(m.strokes.some((b) => b.intentId === "ipen")).toBe(false);
    expect(m.segments.get("s3")).toEqual([]);
  });
  it("two intents sharing a segment put both numbers on that line", () => {
    expect(m.segments.get("s1")).toEqual([1]);
    expect(m.segments.get("s2")).toEqual([2, 3]);
  });
  it("hidden (emptied) segments get no badge", () => {
    expect(m.segments.has("gone")).toBe(false);
  });
  it("only ink on the given page counts", () => {
    const m2 = badgeMap({ strokes, segments, intents: [intent("x", "speech+pen", ["z"], ["s1"])] }, "pg1");
    expect(m2.strokes).toEqual([]);
  });
  it("timecode is m:ss from the session's first event", () => {
    expect(sessionStart({ strokes, segments })).toBe(100);
    expect(sessionStart({ strokes: [], segments: [] })).toBeUndefined();
    expect(timecode(100, 100)).toBe("0:00");
    expect(timecode(47_100, 100)).toBe("0:47");
    expect(timecode(65_100, 100)).toBe("1:05");
    expect(timecode(3_725_100, 100)).toBe("62:05");
    expect(timecode(50, 100)).toBe("0:00");
  });
});

describe("gallery", () => {
  const list = [
    { id: "a", title: "A", project: "market", changedAt: 10 },
    { id: "b", title: "B", changedAt: 50 },
    { id: "c", title: "C", project: "market", changedAt: 30 },
    { id: "d", title: "D", project: "web", changedAt: 20 },
    { id: "e", title: "E", project: "", changedAt: 5 },
  ];
  it("groups by project, the most recent group first, newest first inside, current marked", () => {
    const g = galleryGroups(list, "c");
    expect(g.map((x) => x.project)).toEqual([null, "market", "web"]);
    expect(g[0]!.sessions.map((s) => s.id)).toEqual(["b", "e"]);
    expect(g[1]!.sessions.map((s) => [s.id, s.current])).toEqual([
      ["c", true],
      ["a", false],
    ]);
  });
  it("lists project names once, sorted", () => {
    expect(projectNames(list)).toEqual(["market", "web"]);
  });
  it("sorts by name with numbers in order, designs with no project last", () => {
    const named = [{ id: "1", title: "Room 10", changedAt: 1 }, { id: "2", title: "Room 2", changedAt: 9 }, { id: "3", title: "Zed", project: "b", changedAt: 3 }];
    const g = galleryGroups(named, undefined, "name");
    expect(g.map((x) => x.project)).toEqual(["b", null]);
    expect(g[1]!.sessions.map((s) => s.id)).toEqual(["2", "1"]);
  });
  it("searches title and project, every word, any case", () => {
    const l = [{ id: "1", title: "Login screen", project: "Steady", changedAt: 1 }, { id: "2", title: "Map", changedAt: 2 }];
    expect(galleryGroups(l, undefined, "changed", "steady LOG").flatMap((g) => g.sessions.map((s) => s.id))).toEqual(["1"]);
    expect(galleryGroups(l, undefined, "changed", "steady map")).toEqual([]);
    expect(galleryGroups(l, undefined, "changed", "  ")).toHaveLength(2);
  });
  it("a new design is called by its date, never Untitled", () => {
    expect(dateTitle(new Date(2026, 11, 14, 9, 5), "en-AU")).toMatch(/14 Dec.*9:05/);
  });
  it("days left round up and never go below none", () => {
    expect(daysLeft(86_400_000 * 2 + 1, 0)).toBe(3);
    expect(daysLeft(0, 5)).toBe(0);
  });
  it("the open design is deleted last", () => {
    expect(deleteOrder(["a", "b", "c"], "b")).toEqual(["a", "c", "b"]);
    expect(deleteOrder(["a"], "z")).toEqual(["a"]);
  });
});

describe("history", () => {
  const opt = (id: string, slot: number, status: "ready" | "pending" | "failed" = "ready") => ({ id, roundId: "r", slot, status, source: "gen" as const, ...(status === "ready" ? { image: `gens/${id}.jpg` } : {}) });
  const rounds: Round[] = [
    { id: "r1", pageId: "p", mode: "live", t: 100, options: [opt("o2", 1), opt("o1", 0)] },
    { id: "r2", pageId: "p", mode: "refine", t: 300, options: [opt("o3", 0)] },
    { id: "r3", pageId: "p", mode: "live", t: 200, options: [opt("o4", 0, "failed")] },
  ];
  it("newest first, ready options by slot, picked marked, empty rounds dropped", () => {
    const h = historyRounds(rounds, "o2");
    expect(h.map((r) => r.id)).toEqual(["r2", "r1"]);
    expect(h[1]!.options.map((o) => [o.id, o.picked])).toEqual([
      ["o1", false],
      ["o2", true],
    ]);
  });
  it("merges fetched rounds with held ones without duplicates", () => {
    const pendingCopy: Round = { id: "r1", pageId: "p", mode: "live", t: 100, options: [opt("o1", 0, "pending")] };
    const m = mergeRounds([pendingCopy], rounds);
    expect(m.map((r) => r.id)).toEqual(["r2", "r3", "r1"]);
    expect(m[2]!.options.length).toBe(2);
  });
});

describe("shortcuts", () => {
  const k = (key: string, mods: Partial<KeyLike> = {}): KeyLike => ({ key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods });
  it("maps undo, redo, tools, width, pages, send and help", () => {
    expect(shortcutFor(k("z", { metaKey: true }), false)).toEqual({ kind: "undo" });
    expect(shortcutFor(k("Z", { metaKey: true, shiftKey: true }), false)).toEqual({ kind: "redo" });
    expect(shortcutFor(k("z", { ctrlKey: true }), false)).toEqual({ kind: "undo" });
    expect(shortcutFor(k("z", { ctrlKey: true, shiftKey: true }), false)).toEqual({ kind: "redo" });
    expect(shortcutFor(k("p"), false)).toEqual({ kind: "tool", tool: "pen" });
    expect(shortcutFor(k("H"), false)).toEqual({ kind: "tool", tool: "highlighter" });
    expect(shortcutFor(k("e"), false)).toEqual({ kind: "tool", tool: "eraser" });
    expect(shortcutFor(k("x"), false)).toEqual({ kind: "tool", tool: "examine" });
    expect(shortcutFor(k("["), false)).toEqual({ kind: "width", delta: -1 });
    expect(shortcutFor(k("]"), false)).toEqual({ kind: "width", delta: 1 });
    expect(shortcutFor(k("ArrowLeft"), false)).toEqual({ kind: "page", delta: -1 });
    expect(shortcutFor(k("ArrowRight"), false)).toEqual({ kind: "page", delta: 1 });
    expect(shortcutFor(k("Enter", { metaKey: true }), false)).toEqual({ kind: "send" });
    expect(shortcutFor(k("?", { shiftKey: true }), false)).toEqual({ kind: "help" });
  });
  it("plain Enter, cmd+P and alt+letters do nothing", () => {
    expect(shortcutFor(k("Enter"), false)).toBeNull();
    expect(shortcutFor(k("p", { metaKey: true }), false)).toBeNull();
    expect(shortcutFor(k("p", { altKey: true }), false)).toBeNull();
  });
  it("nothing fires while a text field has focus", () => {
    for (const key of ["z", "p", "[", "ArrowLeft", "?", "Enter"]) {
      expect(shortcutFor(k(key), true)).toBeNull();
      expect(shortcutFor(k(key, { metaKey: true }), true)).toBeNull();
    }
  });
  it("knows text targets", () => {
    expect(isTextTarget({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(isTextTarget({ tagName: "input" })).toBe(true);
    expect(isTextTarget({ tagName: "INPUT", type: "range" })).toBe(false);
    expect(isTextTarget({ tagName: "TEXTAREA" })).toBe(true);
    expect(isTextTarget({ tagName: "SPAN", isContentEditable: true })).toBe(true);
    expect(isTextTarget({ tagName: "BUTTON" })).toBe(false);
    expect(isTextTarget(null)).toBe(false);
  });
  it("steps pages and stops at the ends", () => {
    expect(stepPage(["a", "b", "c"], "b", 1)).toBe("c");
    expect(stepPage(["a", "b", "c"], "c", 1)).toBeUndefined();
    expect(stepPage(["a", "b", "c"], "a", -1)).toBeUndefined();
  });
});

describe("progress strokes", () => {
  const msg = (id: string, n: number, pageId = "p") => ({ id, pageId, tool: "pen" as const, color: "#000000", width: 4, points: Array.from({ length: n }, (_, i) => ({ x: i, y: i, p: 0.5, t: i })) });
  it("accumulates points, is replaced by stroke.add and never comes back", () => {
    const ps = new ProgressStrokes();
    ps.apply(msg("s", 3), 0);
    ps.apply(msg("s", 2), 50);
    expect(ps.visible("p", 100)[0]!.points.length).toBe(5);
    ps.finish("s");
    expect(ps.visible("p", 100)).toEqual([]);
    ps.apply(msg("s", 2), 120); // a late progress after the add
    expect(ps.visible("p", 130)).toEqual([]);
  });
  it("drops a stroke after 5 s without an update", () => {
    const ps = new ProgressStrokes();
    ps.apply(msg("s", 1), 1000);
    expect(ps.visible("p", 1000 + PROGRESS_TTL_MS - 1).length).toBe(1);
    expect(ps.visible("p", 1000 + PROGRESS_TTL_MS).length).toBe(0);
    expect(ps.size).toBe(0);
  });
  it("shows only the current page", () => {
    const ps = new ProgressStrokes();
    ps.apply(msg("s", 1, "other"), 0);
    expect(ps.visible("p", 1)).toEqual([]);
  });
  it("the sender sends only new points, at most 20 a second", () => {
    const s = new ProgressSender(50);
    expect(s.take([1, 2], 0)).toEqual([1, 2]);
    expect(s.take([1, 2, 3], 20)).toBeNull();
    expect(s.take([1, 2, 3, 4], 50)).toEqual([3, 4]);
    expect(s.take([1, 2, 3, 4], 200)).toBeNull();
    s.reset();
    expect(s.take([9], 210)).toEqual([9]);
  });
});

describe("opacity throttle", () => {
  function fakeTimers() {
    let now = 0;
    let q: { at: number; fn: () => void; id: number }[] = [];
    let nextId = 1;
    const t: Timers & { advance(ms: number): void } = {
      now: () => now,
      setTimeout: (fn, ms) => {
        const id = nextId++;
        q.push({ at: now + ms, fn, id });
        return id;
      },
      clearTimeout: (h) => {
        q = q.filter((x) => x.id !== h);
      },
      advance(ms) {
        const end = now + ms;
        for (;;) {
          const due = q.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
          if (!due) break;
          q = q.filter((x) => x !== due);
          now = due.at;
          due.fn();
        }
        now = end;
      },
    };
    return t;
  }
  it("sends the first value at once, then at most one per interval, always the last", () => {
    const t = fakeTimers();
    const sent: number[] = [];
    const f = throttle((v: number) => sent.push(v), 150, t);
    f(0.1);
    f(0.2);
    f(0.3);
    expect(sent).toEqual([0.1]);
    t.advance(150);
    expect(sent).toEqual([0.1, 0.3]);
    t.advance(1000);
    f(0.9);
    expect(sent).toEqual([0.1, 0.3, 0.9]);
  });
});

describe("offline reason", () => {
  it("names the case and the changes waiting", () => {
    expect(offlineReason({ healthOk: false }, 3000, 1000, 2)).toEqual({ kind: "unreachable", retryInS: 2, pending: 2 });
    expect(offlineReason({ healthOk: true, authStatus: 401 }, 3000, 1000, 0)).toEqual({ kind: "refused", pending: 0 });
    expect(offlineReason({ healthOk: true, authStatus: 200 }, 1500, 1000, 1)).toEqual({ kind: "reconnecting", retryInS: 1, pending: 1 });
    expect(offlineReason(null, 0, 1000, 0)).toEqual({ kind: "reconnecting", retryInS: 0, pending: 0 });
  });
});

import { Api, HttpError, type NameEntry } from "../src/net/api.js";
import { addName, removeName, renameEntry, setLooks, setPicture } from "../src/logic/names.js";

/** In-memory stand-in for builder B's names routes (protocol.md v1.1, HTTP). */
function fakeNamesServer() {
  const store = new Map<string, NameEntry[]>();
  const images = new Map<string, number>();
  const calls: string[] = [];
  const fetcher = async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    calls.push(`${method} ${u.pathname}`);
    if (new Headers(init.headers).get("authorization") !== "Bearer tok") return new Response("no", { status: 401 });
    let m = /^\/api\/projects\/([^/]+)\/names$/.exec(u.pathname);
    if (m) {
      const p = decodeURIComponent(m[1]!);
      if (method === "PUT") store.set(p, (JSON.parse(String(init.body)) as { names: NameEntry[] }).names);
      return Response.json({ names: store.get(p) ?? [] });
    }
    m = /^\/api\/projects\/([^/]+)\/names\/([^/]+)\/image$/.exec(u.pathname);
    if (m && method === "POST") {
      const key = `${decodeURIComponent(m[1]!)}/${decodeURIComponent(m[2]!)}`;
      images.set(key, (init.body as Blob).size);
      return Response.json({ ok: true });
    }
    return new Response("nf", { status: 404 });
  };
  return { fetcher, store, images, calls };
}

describe("names editor", () => {
  it("adds, refuses blanks and duplicates, sets looks, renames, removes", () => {
    let l: NameEntry[] = [];
    l = addName(l, "  Old   Man ")!;
    expect(l).toEqual([{ name: "Old Man" }]);
    expect(addName(l, "old man")).toBeNull();
    expect(addName(l, "  ")).toBeNull();
    l = setLooks(l, "Old Man", " grey coat,  hat ");
    expect(l).toEqual([{ name: "Old Man", looks: "grey coat, hat" }]);
    l = setLooks(l, "Old Man", "");
    expect(l).toEqual([{ name: "Old Man" }]);
    l = setPicture(l, "Old Man", "names/old-man.png");
    expect(l[0]!.image).toBe("names/old-man.png");
    l = setPicture(l, "Old Man", undefined);
    expect(l[0]!.image).toBeUndefined();
    l = addName(l, "Dog")!;
    expect(renameEntry(l, "Dog", "old MAN")).toBeNull();
    l = renameEntry(l, "Dog", "Red dog")!;
    expect(l.map((x) => x.name)).toEqual(["Old Man", "Red dog"]);
    expect(removeName(l, "Old Man").map((x) => x.name)).toEqual(["Red dog"]);
  });
  it("round-trips names and a picture through the four routes", async () => {
    const f = fakeNamesServer();
    const api = new Api("http://mac", "tok", f.fetcher);
    expect(await api.names("market day")).toEqual([]);
    await api.putNames("market day", [{ name: "Old Man", looks: "grey coat" }]);
    await api.putNameImage("market day", "Old Man", new Blob([new Uint8Array(10)], { type: "image/png" }));
    expect(await api.names("market day")).toEqual([{ name: "Old Man", looks: "grey coat" }]);
    expect(f.images.get("market day/Old Man")).toBe(10);
    expect(f.calls).toContain("PUT /api/projects/market%20day/names");
    expect(api.nameImageUrl("p", "Old Man")).toBe("http://mac/api/projects/p/names/Old%20Man/image?token=tok");
  });
  it("throws HttpError with the status on a refusal", async () => {
    const api = new Api("http://mac", "bad", fakeNamesServer().fetcher);
    await expect(api.names("p")).rejects.toBeInstanceOf(HttpError);
    await expect(api.names("p")).rejects.toMatchObject({ status: 401 });
  });
});

describe("api client", () => {
  const fake = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status });
  it("validates the session list and settings, and builds image URLs", async () => {
    const good = [{ id: "s1", title: "A", changedAt: 2, createdAt: 1, pageCount: 3, thumb: "thumbs/p1-4.jpg" }];
    expect(await new Api("http://mac", "t", fake(good)).sessions()).toEqual(good);
    await expect(new Api("http://mac", "t", fake([{ id: 5 }])).sessions()).rejects.toThrow();
    const st = { options: 4, warmOnOpen: true, capSessionAud: 3, capDayAud: 8, penIdleMs: 1000, secondGpu: false };
    expect((await new Api("http://mac", "t", fake(st)).putSettings({ options: 4 })).options).toBe(4);
    const api = new Api("http://mac", "t k");
    expect(api.imageUrl("s1", "thumbs/p1-4.jpg")).toBe("http://mac/img/s1/thumbs/p1-4.jpg?token=t%20k");
    expect(api.imageUrl("s1", "/api/sessions/s1/pages/p1/thumb.jpg")).toBe("http://mac/api/sessions/s1/pages/p1/thumb.jpg?token=t%20k");
    expect(api.exportUrl("s1", "p1", "ink")).toBe("http://mac/api/sessions/s1/pages/p1/export.png?layers=ink&long=2048&token=t%20k");
  });
});
