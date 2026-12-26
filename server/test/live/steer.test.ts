import { describe, expect, it } from "vitest";
import type { Slider, Steer } from "../../../shared/src/protocol.js";
import { newSteer } from "../../../shared/src/steer.js";
import { addCustom, asks, autoChange, cleanEnd, mergeReading, near, onPick } from "../../src/live/steer.js";

const sl = (id: string, low: string, high: string, over: Partial<Slider> = {}): Slider => ({ id, low, high, value: 40, read: 40, touched: false, locked: false, ...over });
const row = (sliders: Slider[], over: Partial<Steer> = {}): Steer => ({ ...newSteer("pg_1"), mood: "warm, sleepy", sliders, ...over });
const ids = () => {
  let n = 0;
  return () => `sl_new${++n}`;
};
const opt = () => ({ newId: ids() });

describe("what the AI may change", () => {
  const reading = (sliders: { id?: string; low: string; high: string; value: number }[], menu: { low: string; high: string }[] = []) => ({ mood: "quiet, cold", sliders, menu });

  it("the first reading fills the row with at most four", () => {
    const r = mergeReading(newSteer("pg_1"), reading(["red|blue", "soft|hard", "wet|dry", "near|distant", "up|down"].map((p) => ({ low: p.split("|")[0]!, high: p.split("|")[1]!, value: 20 }))), opt());
    expect(r.sliders).toHaveLength(4);
    expect(r.sliders[0]).toMatchObject({ value: 20, read: 20, touched: false });
    expect(r.mood).toBe("quiet, cold");
  });
  it("an answer with a menu and no row still fills the row", () => {
    const r = mergeReading(newSteer("pg_1"), reading([], [{ low: "calm", high: "tense" }, { low: "old", high: "new" }]), opt());
    expect(r.sliders.map((x) => x.low)).toEqual(["calm", "old"]);
    expect(r.menu).toEqual([]);
  });
  it("never moves or renames a locked or a touched slider, whatever it answers", () => {
    const st = row([sl("a", "calm", "tense", { locked: true, value: 12 }), sl("b", "soft", "harsh", { touched: true, value: 90 })]);
    const r = mergeReading(st, reading([{ id: "a", low: "silly", high: "grave", value: 99 }, { id: "b", low: "soft", high: "harsh", value: 3 }]), { ...opt(), swaps: 9 });
    expect(r.sliders).toEqual(st.sliders);
  });
  it("re-reads an untouched one in place, keeps its id, and ignores a wobble", () => {
    const st = row([sl("a", "calm", "tense"), sl("b", "soft", "harsh")]);
    const r = mergeReading(st, reading([{ id: "a", low: "calm", high: "tense", value: 70 }, { id: "b", low: "soft", high: "harsh", value: 42 }]), opt());
    expect(r.sliders.map((x) => [x.id, x.value, x.read])).toEqual([["a", 70, 70], ["b", 40, 40]]);
  });
  it("does not rename under the same id", () => {
    const r = mergeReading(row([sl("a", "calm", "tense")]), reading([{ id: "a", low: "peaceful", high: "stormy", value: 70 }]), opt());
    expect(r.sliders[0]).toMatchObject({ id: "a", low: "calm", high: "tense" });
  });
  it("replaces at most one a reading; the old one goes to the menu", () => {
    const st = row([sl("a", "calm", "tense"), sl("b", "soft", "harsh"), sl("c", "plain", "ornate")]);
    const r = mergeReading(st, reading([{ low: "eerie", high: "cosy", value: 10 }, { low: "wild", high: "tidy", value: 10 }, { low: "cold", high: "sunlit", value: 1 }]), opt());
    expect(r.sliders.map((x) => x.low)).toEqual(["eerie", "soft", "plain"]);
    expect(r.menu.some((m) => m.id === "a")).toBe(true);
  });
  it("lets no near duplicate in, cuts ends to two words, and drops a pair with an empty end", () => {
    const st = row([sl("a", "calm", "tense", { locked: true }), sl("b", "soft", "harsh")]);
    const r = mergeReading(st, reading([{ low: "calmer", high: "wild", value: 5 }, { low: "", high: "x", value: 5 }], [{ low: "Tense", high: "loose" }, { low: "very old fashioned", high: "modern" }, { low: "old", high: "futuristic" }]), opt());
    expect(r.sliders.map((x) => x.id)).toEqual(["a", "b"]);
    expect(r.menu.map((m) => m.low)).toEqual(["very old"]); // "old" says the same again
  });
  it("does not bring back one he took out, but keeps it on offer", () => {
    const st = row([sl("b", "soft", "harsh")], { menu: [{ id: "a", low: "calm", high: "tense" }] });
    const r = mergeReading(st, reading([{ low: "calm", high: "tense", value: 5 }]), { ...opt(), removed: [{ low: "calm", high: "tense" }] });
    expect(r.sliders.map((x) => x.id)).toEqual(["b"]);
    expect(r.menu.map((x) => x.id)).toEqual(["a"]);
  });
  it("sets the amount unless it is locked or his for this round", () => {
    const st = row([], { change: { value: 30, locked: false, auto: 60 } });
    expect(autoChange(st, 88).change).toEqual({ value: 88, locked: false, auto: 88 });
    expect(autoChange(st, 88, true).change).toEqual({ value: 30, locked: false, auto: 88 });
    expect(autoChange({ ...st, change: { ...st.change, locked: true } }, 88).change.value).toBe(30);
  });
});

describe("picks, custom sliders and words", () => {
  it("after a pick the effect is in the picture: every slider starts from where it stands", () => {
    const r = onPick(row([sl("a", "calm", "tense", { value: 90, touched: true }), sl("b", "soft", "harsh", { value: 80, touched: true, locked: true })]));
    expect(r.sliders.map((x) => [x.value, x.read, x.touched, x.locked])).toEqual([[90, 90, false, false], [80, 80, true, true]]);
    expect(asks(r.sliders).map((x) => x.say)).toEqual(["stay harsh"]);
  });
  it("his own slider comes in with the AI's two ends, and a full row makes room among the untouched", () => {
    const st = row(["a", "b", "c", "d", "e"].map((x) => sl(x, `${x}lowest`, `${x}highest`, { touched: x !== "c" })));
    const r = addCustom(st, "sl_mine", { low: "plain", high: "70s poster", value: 10 });
    expect(r.sliders.map((x) => x.id)).toEqual(["a", "b", "sl_mine", "d", "e"]);
    expect(r.sliders[2]).toMatchObject({ high: "70s poster", custom: true });
  });
  it("says how strongly: the further from the reading, the stronger", () => {
    const say = (value: number) => asks([sl("a", "calm", "tense", { value, read: 50, touched: true })])[0]!.say;
    expect(say(60)).toMatch(/^slightly more tense/);
    expect(say(80)).toMatch(/^clearly more tense/);
    expect(say(5)).toMatch(/^much more calm, as calm as it can be/);
    expect(say(50)).toBe("stay halfway between calm and tense");
    expect(asks([sl("a", "calm", "tense")])).toEqual([]);
  });
  it("helpers", () => {
    expect([cleanEnd("Calm."), cleanEnd("70s poster"), cleanEnd(" ?! "), cleanEnd("black and white")]).toEqual(["calm", "70s poster", undefined, "black"]);
    expect(near({ low: "calm", high: "tense" }, { low: "tense", high: "relaxed" })).toBe(true);
    expect(near({ low: "calm", high: "tense" }, { low: "warm", high: "cold" })).toBe(false);
  });
});
