import { describe, expect, it } from "vitest";
import { readJson } from "../../src/providers/cleanup-haiku.js";
import { applyChanges, diffRuns, editAddsNothing, needsCleanup, promptText, type CleanupRequest } from "../../src/speech/cleanup.js";

const req = (line: string, context: string[] = [], terms: string[] = []): CleanupRequest => ({
  context: context.map((c, i) => ({ segmentId: `c${i}`, words: c.split(" ") })),
  line: { segmentId: "new", words: line.split(" ") },
  terms,
});

describe("prompt", () => {
  it("labels earlier lines first, the new line last", () => {
    expect(promptText(req("sorry, Ableton Link", ["Ableton Live,"]))).toBe(
      "Earlier lines (said just before; change them only to finish a correction that starts there):\nL1: Ableton Live,\n\nNew line:\nL2: sorry, Ableton Link",
    );
  });
  it("has no context header without context", () => {
    expect(promptText(req("make it red"))).toBe("New line:\nL1: make it red");
  });
});

describe("diffRuns", () => {
  it("keeps the later copy of a repeated word", () => {
    expect(diffRuns("Ableton Live, sorry, Ableton Link".split(" "), ["Ableton", "Link"])).toEqual([{ old: ["Ableton", "Live,", "sorry,"], new: [] }]);
  });
  it("finds a replacement run", () => {
    expect(diffRuns("make the reed mentor taller".split(" "), "make the Reedmen taller".split(" "))).toEqual([{ old: ["reed", "mentor"], new: ["Reedmen"] }]);
  });
});

describe("applyChanges", () => {
  it("applies a self-correction", () => {
    const r = applyChanges(req("make it red, no, blue."), [{ line: "L1", text: "make it blue." }]);
    expect(r.changed.get("new")).toEqual(["make", "it", "blue."]);
    expect(r.rejected).toBeUndefined();
  });
  it("changes the earlier line too when a correction crosses a pause", () => {
    const r = applyChanges(req("sorry, Ableton Link", ["Ableton Live,"]), [
      { line: "L1", text: "" },
      { line: "L2", text: "Ableton Link" },
    ]);
    expect(r.changed.get("c0")).toEqual([]);
    expect(r.changed.get("new")).toEqual(["Ableton", "Link"]);
  });
  it("fixes a misheard project name", () => {
    const r = applyChanges(req("make the reed mentor taller", [], ["Reedmen"]), [{ line: "L1", text: "make the Reedmen taller" }]);
    expect(r.changed.get("new")).toEqual(["make", "the", "Reedmen", "taller"]);
  });
  it("drops a dangling comma", () => {
    const r = applyChanges(req("um, make it bigger"), [{ line: "L1", text: ", make it bigger" }]);
    expect(r.changed.get("new")).toEqual(["make", "it", "bigger"]);
  });
  it("drops the whole answer when any line adds content", () => {
    const r = applyChanges(req("sorry, blue", ["make it red,"]), [
      { line: "L1", text: "make it bright blue with stars" },
      { line: "L2", text: "" },
    ]);
    expect(r.changed.size).toBe(0);
    expect(r.rejected).toMatch(/adds content/);
  });
  it("refuses words moved to another line", () => {
    const r = applyChanges(req("I mean purple.", ["Make the sky orange."]), [
      { line: "L1", text: "Make the sky purple." },
      { line: "L2", text: "" },
    ]);
    expect(r.changed.size).toBe(0);
  });
  it("lets a project term stand in for a misheard word next to a deleted correction", () => {
    const r = applyChanges(req("Move the Neva to the left, sorry, to the right.", [], ["navbar"]), [{ line: "L1", text: "Move the navbar to the right." }]);
    expect(r.changed.get("new")).toEqual(["Move", "the", "navbar", "to", "the", "right."]);
  });
  it("refuses a name swapped in for words that do not sound like it", () => {
    expect(applyChanges(req("make the van longer", [], ["Reedmen"]), [{ line: "L1", text: "make the Reedmen longer" }]).changed.size).toBe(0);
  });
  it("refuses an unknown line label", () => {
    expect(applyChanges(req("um red"), [{ line: "L7", text: "red" }]).rejected).toMatch(/unknown/);
  });
  it("ignores a change of punctuation or case only", () => {
    expect(applyChanges(req("make it red"), [{ line: "L1", text: "Make it red." }]).changed.size).toBe(0);
  });
});

describe("editAddsNothing", () => {
  it("allows case, punctuation and near spellings", () => {
    expect(editAddsNothing(["live", "pad"], "LivePad")).toBe(true);
    expect(editAddsNothing(["jugling", "woman"], "Juggling Woman")).toBe(true);
    expect(editAddsNothing(["blue."], "Blue")).toBe(true);
  });
  it("refuses long deletions and new words", () => {
    expect(editAddsNothing("a b c d e f g h i j k l m".split(" "), "")).toBe(false);
    expect(editAddsNothing(["red"], "green")).toBe(false);
  });
});

describe("needsCleanup", () => {
  it("passes plain lines without a call", () => {
    for (const l of ["This should be much longer.", "A big toothy grin.", "Make the whole thing darker and moodier."]) expect(needsCleanup(req(l))).toBe(false);
    expect(needsCleanup(req("Meg Berry should ride next to the Reedmen.", [], ["Meg Berry", "Reedmen"]))).toBe(false);
  });
  it("flags cues, fillers, repeats, restarts and near-misses of terms", () => {
    expect(needsCleanup(req("Make it red, no, blue."))).toBe(true);
    expect(needsCleanup(req("Um, make it longer"))).toBe(true);
    expect(needsCleanup(req("the the apron"))).toBe(true);
    expect(needsCleanup(req("Make the, the lamp glow"))).toBe(true);
    expect(needsCleanup(req("make the reed mentor taller", [], ["Reedmen"]))).toBe(true);
    expect(needsCleanup(req("move the Neva left", [], ["navbar"]))).toBe(true);
    expect(needsCleanup(req("The Juggling Woman on the bench.", ["Could the Gardener, no wait?"]))).toBe(true);
    expect(needsCleanup(req("The Juggling Woman on the bench.", ["no shadows on the table"]))).toBe(false);
  });
});

describe("readJson", () => {
  it("reads the object out of a fenced reply, or gives undefined", () => {
    expect(readJson('```json\n{"changes":[]}\n```')).toEqual({ changes: [] });
    expect(readJson("no")).toBeUndefined();
    expect(readJson('{"changes":[{"line":"L1","text":"a {b} \\"c\\""}]}\nNote: {x}')).toEqual({ changes: [{ line: "L1", text: 'a {b} "c"' }] });
  });
});
