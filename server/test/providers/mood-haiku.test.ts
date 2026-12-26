// The mood reading's model call with recorded replies: no network.
import type Anthropic from "@anthropic-ai/sdk";
import { createCanvas } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { HAIKU_DEFAULTS } from "../../src/providers/director-haiku.js";
import { HaikuMood, readMood } from "../../src/providers/mood-haiku.js";

const snapshotPng = createCanvas(40, 30).toBuffer("image/png");
const usage = { input_tokens: 1000, output_tokens: 200 } as Anthropic.Usage;
const input = { snapshotPng, words: ["a tired robot"], brief: "a robot", sliders: [{ id: "sl_1", low: "calm", high: "tense", value: 70, fixed: true }], menu: [{ low: "old", high: "new" }] };
const answering = (text: string, seen: Anthropic.MessageCreateParamsNonStreaming[] = []) =>
  new HaikuMood({ ...HAIKU_DEFAULTS, apiKey: "k" }, async (b) => (seen.push(b), { content: [{ type: "text", text }], stop_reason: "end_turn", usage }) as never);

describe("HaikuMood", () => {
  it("sends the page, his words and the row, and returns the reading with its price", async () => {
    const seen: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const r = await answering('{"mood":"weary","sliders":[{"id":"","low":"tired","high":"lively","value":20}],"menu":[{"low":"rusty","high":"shiny"}]}', seen).read(input);
    expect(r).toMatchObject({ mood: "weary", sliders: [{ low: "tired", high: "lively", value: 20 }], menu: [{ low: "rusty", high: "shiny" }] });
    expect(r.sliders[0]).not.toHaveProperty("id");
    expect(r.costAud).toBeCloseTo(((1000 * 0.1 + 200 * 0.5) / 1e6) * 1.5162, 9);
    const text = JSON.stringify(seen[0]!.messages);
    for (const w of ["a tired robot", "sl_1", "calm", "tense", "70"]) expect(text).toContain(w);
  });
  it("a bad row is dropped; an answer with nothing in it is an error that still carries its price", async () => {
    expect(readMood('{"mood":"x","sliders":[{"low":"calm"},{"low":"old","high":"new","value":"30"}],"menu":[]}').sliders).toHaveLength(1);
    await expect(answering("sorry").read(input)).rejects.toMatchObject({ costAud: expect.any(Number) });
    await expect(answering('{"mood":"x","sliders":[],"menu":[]}').read(input)).rejects.toThrow(/no sliders/);
  });
  it("a slider about how finished the drawing is never reaches the row", () => {
    const r = readMood('{"mood":"x","sliders":[{"low":"sketchy","high":"polished","value":20},{"low":"calm","high":"wild","value":20}],"menu":[{"low":"pencil sketch","high":"painted"}]}');
    expect([r.sliders.map((x) => x.low), r.menu]).toEqual([["calm"], []]);
  });
  it("two ends for a slider in his words; an answer without two ends is an error", async () => {
    expect(await answering('{"low":"plain","high":"70s poster","value":10}').custom("like a 70s poster", input)).toMatchObject({ low: "plain", high: "70s poster", value: 10 });
    await expect(answering('{"low":"plain","high":"","value":10}').custom("x", input)).rejects.toThrow(/two ends/);
  });
});
