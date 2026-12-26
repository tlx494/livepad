import { describe, expect, it } from "vitest";
import { defaultConfig } from "../../src/config.js";
import { fuse, groupStrokes, segmentWords, splitUtterances } from "../../src/fusion/fusion.js";
import { circle, lasso, line, said } from "../helpers.js";

const cfg = defaultConfig({}).fusion;

describe("groupStrokes", () => {
  it("merges strokes close in time and space, splits on a pause or distance", () => {
    const a = line(100, 100, 150, 100, 0, 300);
    const b = line(155, 100, 200, 120, 800, 1100); // 500 ms later, 5 units away
    const c = line(170, 110, 180, 200, 4000, 4300); // 2.9 s later: new group
    const c2 = line(260, 200, 300, 220, 4900, 5000); // 0.6 s later but 80 units away (> max(40, half diag)): new group
    const d = line(800, 800, 900, 900, 5600, 5900); // soon after, far away
    const g = groupStrokes([d, c2, c, a, b], cfg);
    expect(g.map((x) => x.strokeIds)).toEqual([[a.id, b.id], [c.id], [c2.id], [d.id]]);
    expect(g.map((x) => x.n)).toEqual([1, 2, 3, 4]);
    expect(g[0]!.bbox).toEqual([100, 100, 200, 120]);
    expect(g[0]!.t0).toBe(0);
    expect(g[0]!.t1).toBe(1100);
  });
});

describe("utterances", () => {
  it("split a segment at long pauses", () => {
    const s = said("seg", "make it red", 0);
    s.words.push({ w: "and", t0: 3000, t1: 3200 }, { w: "bigger", t0: 3260, t1: 3600 });
    s.text += " and bigger";
    const u = splitUtterances([s], cfg);
    expect(u.map((x) => x.text)).toEqual(["make it red", "and bigger"]);
    expect(u.map((x) => x.id)).toEqual(["seg#0", "seg#1"]);
  });
  it("edited text keeps word times when the word count matches", () => {
    const s = { ...said("seg", "a big toothy grim", 1000), text: "a big toothy grin", edited: true };
    const w = segmentWords(s);
    expect(w.map((x) => x.w)).toEqual(["a", "big", "toothy", "grin"]);
    expect(w[3]!.t0).toBe(s.words[3]!.t0);
  });
  it("edited text with a different word count spreads words over the segment", () => {
    const s = { ...said("seg", "big grin", 1000), text: "a really big toothy grin", edited: true };
    const w = segmentWords(s);
    expect(w).toHaveLength(5);
    expect(w[0]!.t0).toBe(s.t0);
    expect(w[4]!.t1).toBe(s.t1);
  });
  it("partial segments are ignored", () => {
    const s = { ...said("p", "make the", 0), final: false };
    expect(splitUtterances([s], cfg)).toEqual([]);
  });
});

describe("cleaned segments (round 3 C)", () => {
  // raw words: the false start "the tree, no wait," at 0..1.1 s, a pause, then "the house should be red" from 5 s
  const raw = () => {
    const a = said("seg", "the tree, no wait,", 0);
    const b = said("x", "the house should be red", 5000);
    return { ...a, text: "the house should be red", words: [...a.words, ...b.words], t1: b.t1 };
  };
  it("segmentWords keeps the raw times of kept words and drops removed ones", () => {
    const s = raw();
    const w = segmentWords(s);
    expect(w.map((x) => x.w)).toEqual(["the", "house", "should", "be", "red"]);
    expect(w[0]!.t0).toBe(5000);
    expect(w[1]!.t0).toBe(s.words[5]!.t0);
  });
  it("a self-correction keeps the later copy of a repeated word", () => {
    const s = { ...said("seg", "Ableton Live, sorry, Ableton Link", 0), text: "Ableton Link" };
    const w = segmentWords(s);
    expect(w.map((x) => x.t0)).toEqual([s.words[3]!.t0, s.words[4]!.t0]);
  });
  it("words removed by cleanup do not bind to strokes", () => {
    const early = line(100, 100, 200, 100, -1500, -1200); // drawn while the false start was coming
    const late = line(600, 600, 700, 700, 4800, 5600); // drawn with "the house should be red"
    const { intents } = fuse({ strokes: [early, late], selections: [], segments: [raw()] }, cfg);
    const speech = intents.filter((i) => i.segmentIds.length > 0);
    expect(speech).toHaveLength(1);
    expect(speech[0]!.strokeIds).toEqual([late.id]);
    expect(intents.find((i) => i.strokeIds.includes(early.id))!.kind).toBe("pen-only");
    // without cleanup the false start would have bound to the early stroke
    const uncleaned = { ...raw(), text: raw().words.map((x) => x.w).join(" ") };
    const before = fuse({ strokes: [early, late], selections: [], segments: [uncleaned] }, cfg).intents;
    expect(before.find((i) => i.strokeIds.includes(early.id))!.segmentIds).toEqual(["seg"]);
  });
});

describe("fuse: synthetic timelines", () => {
  it("arm extension + 'this should be much longer' binds to the arm, not the figure", () => {
    // figure: head, body, two arms, legs drawn over 0..8 s
    const head = circle(500, 200, 40, 0, 900);
    const body = line(500, 240, 500, 420, 1300, 1700);
    const armL = line(500, 300, 430, 360, 2100, 2400);
    const armR = line(500, 300, 570, 360, 2700, 3000);
    const legs = line(500, 420, 460, 520, 3400, 3700);
    // 4 s later he extends the left arm while talking
    const ext = line(430, 360, 360, 420, 12000, 12800, { id: "st_arm" });
    const seg = said("seg_arm", "this should be much longer", 12300);
    const { intents, groups } = fuse({ strokes: [head, body, armL, armR, legs, ext], selections: [], segments: [seg] }, cfg);
    const sp = intents.filter((i) => i.kind === "speech+pen");
    expect(sp).toHaveLength(1);
    expect(sp[0]!.strokeIds).toEqual(["st_arm"]);
    expect(sp[0]!.segmentIds).toEqual(["seg_arm"]);
    expect(sp[0]!.bbox).toEqual([360, 360, 430, 420]);
    // figure strokes are not lost: they come back as pen-only
    const penOnly = intents.filter((i) => i.kind === "pen-only").flatMap((i) => i.strokeIds);
    expect(penOnly).toEqual(expect.arrayContaining([head.id, body.id, armL.id, armR.id, legs.id]));
    expect(groups.length).toBeGreaterThanOrEqual(2);
  });

  it("smile line + 'a big toothy grin' said just after pairs by look-back", () => {
    const head = circle(500, 300, 120, 0, 1500);
    const eyeL = line(460, 270, 465, 275, 2000, 2100);
    const eyeR = line(535, 270, 540, 275, 2300, 2400);
    const smile = line(450, 350, 550, 350, 6000, 6400, { id: "st_smile" });
    const seg = said("seg_grin", "a big toothy grin", 6900);
    const { intents } = fuse({ strokes: [head, eyeL, eyeR, smile], selections: [], segments: [seg] }, cfg);
    const sp = intents.find((i) => i.segmentIds.includes("seg_grin"))!;
    expect(sp.kind).toBe("speech+pen");
    expect(sp.strokeIds).toEqual(["st_smile"]);
    expect(sp.summary).toContain("a big toothy grin");
  });

  it("speech-only: words with no strokes", () => {
    const seg = said("seg_dark", "make the whole thing darker and moodier", 1000);
    const { intents } = fuse({ strokes: [], selections: [], segments: [seg] }, cfg);
    expect(intents).toHaveLength(1);
    expect(intents[0]!.kind).toBe("speech-only");
    expect(intents[0]!.strokeIds).toEqual([]);
    expect(intents[0]!.bbox).toBeUndefined();
  });

  it("pen-only: strokes with no speech give one intent per group", () => {
    const a = line(100, 100, 200, 100, 0, 400);
    const b = line(600, 600, 700, 700, 5000, 5400);
    const { intents } = fuse({ strokes: [a, b], selections: [], segments: [] }, cfg);
    expect(intents.map((i) => i.kind)).toEqual(["pen-only", "pen-only"]);
    expect(intents.map((i) => i.strokeIds)).toEqual([[a.id], [b.id]]);
  });

  it("Examine lasso + speech binds the selection and its box", () => {
    const face = circle(500, 300, 120, 0, 1500);
    const sel = lasso("sel_eyes", 440, 250, 560, 300, 20000, 20800);
    const seg = said("seg_eyes", "make the eyes glow red", 21500);
    const { intents } = fuse({ strokes: [face], selections: [sel], segments: [seg] }, cfg);
    const i = intents.find((x) => x.segmentIds.includes("seg_eyes"))!;
    expect(i.kind).toBe("speech+pen");
    expect(i.selectionId).toBe("sel_eyes");
    expect(i.strokeIds).toEqual([]);
    expect(i.bbox).toEqual([440, 250, 560, 300]);
  });

  it("leftover speech goes to a lasso closed within 10 s, unless strokes came after it", () => {
    const sel = lasso("sel_1", 0, 0, 100, 100, 1000, 1500);
    const late = said("seg_late", "more hair here", 9500);
    expect(fuse({ strokes: [], selections: [sel], segments: [late] }, cfg).intents[0]!.selectionId).toBe("sel_1");
    const tooLate = said("seg_late", "more hair here", 12000);
    expect(fuse({ strokes: [], selections: [sel], segments: [tooLate] }, cfg).intents[0]!.selectionId).toBeUndefined();
    const after = line(800, 800, 900, 900, 3000, 3300);
    const r = fuse({ strokes: [after], selections: [sel], segments: [late] }, cfg);
    expect(r.intents.find((i) => i.segmentIds.includes("seg_late"))!.selectionId).toBeUndefined();
  });

  it("deictic 'this' binds to the group drawn nearest the word when two groups are in the window", () => {
    const a = line(100, 100, 150, 150, 10000, 10400, { id: "st_a" });
    const b = line(800, 800, 850, 850, 11800, 12200, { id: "st_b" });
    // "make this blue": "this" lands at ~10.3 s, inside group a
    const seg = said("seg", "make this blue", 10000, 250, 60);
    const { intents } = fuse({ strokes: [a, b], selections: [], segments: [seg] }, cfg);
    const i = intents.find((x) => x.segmentIds.includes("seg"))!;
    expect(i.strokeIds).toEqual(["st_a"]);
    // b is not dropped: it becomes pen-only
    expect(intents.some((x) => x.kind === "pen-only" && x.strokeIds.includes("st_b"))).toBe(true);
  });

  it("sequential: speech 3.5 s after pen-up still pairs, 4.5 s after does not", () => {
    const a = line(100, 100, 150, 150, 0, 400, { id: "st_a" });
    const near = fuse({ strokes: [a], selections: [], segments: [said("seg", "much thicker", 3900)] }, cfg);
    expect(near.intents.map((i) => i.kind)).toEqual(["speech+pen"]);
    const far = fuse({ strokes: [a], selections: [], segments: [said("seg", "much thicker", 4900)] }, cfg);
    expect(far.intents.map((i) => i.kind).sort()).toEqual(["pen-only", "speech-only"]);
  });

  it("speech may lead the pen by up to 1 s, not more", () => {
    const seg = said("seg", "a tall chimney", 1000); // ends 1870
    const lead = line(100, 100, 100, 300, 2800, 3200, { id: "st_c" }); // starts 0.93 s after speech ends
    expect(fuse({ strokes: [lead], selections: [], segments: [seg] }, cfg).intents[0]!.kind).toBe("speech+pen");
    const late = line(100, 100, 100, 300, 3100, 3400);
    expect(fuse({ strokes: [late], selections: [], segments: [seg] }, cfg).intents.map((i) => i.kind).sort()).toEqual([
      "pen-only",
      "speech-only",
    ]);
  });

  it("timing binds without any deictic word: the group drawn while speaking wins", () => {
    const a = line(100, 100, 150, 150, 0, 400, { id: "st_a" });
    const b = line(800, 800, 850, 850, 1500, 2600, { id: "st_b" });
    const seg = said("seg", "make it bright red", 1600);
    const i = fuse({ strokes: [a, b], selections: [], segments: [seg] }, cfg).intents.find((x) => x.segmentIds.length)!;
    expect(i.strokeIds).toEqual(["st_b"]);
  });

  it("two deictics split an utterance across the groups drawn before each", () => {
    const a = line(100, 100, 150, 150, 0, 400, { id: "st_a" });
    const b = line(800, 800, 850, 850, 1500, 1900, { id: "st_b" });
    const seg = said("seg", "this longer and this red", 600, 250, 60); // "this" at 725 and 1655
    const i = fuse({ strokes: [a, b], selections: [], segments: [seg] }, cfg).intents.find((x) => x.segmentIds.length)!;
    expect(i.strokeIds).toEqual(["st_a", "st_b"]);
  });

  it("intents settle 4 s after their pen and speech end", () => {
    const smile = line(450, 350, 550, 350, 6000, 6400);
    const seg = said("seg_grin", "a big toothy grin", 6900); // ends 8050
    const open = fuse({ strokes: [smile], selections: [], segments: [seg], now: 10000 }, cfg);
    expect(open.settled.size).toBe(0);
    const done = fuse({ strokes: [smile], selections: [], segments: [seg], now: 12100 }, cfg);
    expect(done.settled.has("in_seg_grin")).toBe(true);
  });

  it("keeps only the newest maxIntents, ordered by time", () => {
    const strokes = Array.from({ length: 20 }, (_, k) => line(k * 40, 0, k * 40 + 10, 10, k * 5000, k * 5000 + 200));
    const { intents } = fuse({ strokes, selections: [], segments: [] }, { ...cfg, maxIntents: 5 });
    expect(intents).toHaveLength(5);
    expect(intents[4]!.strokeIds).toEqual([strokes[19]!.id]);
  });
});
