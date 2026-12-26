import { describe, expect, it } from "vitest";
import type { Intent } from "../../../shared/src/protocol.js";
import { CLEANUP_SUFFIX, HAIKU_DEFAULTS, HaikuDirector, type DirectorCall, type DirectorRequest, capWords, completedPrompts, directorText, SYSTEM_PROMPT } from "../../src/providers/director-haiku.js";
import { closing } from "../../src/live/amount.js";
import { decode, encodePng, type Rgba } from "../../src/providers/runpod-composite.js";
import type { DirectorInput } from "../../src/providers/types.js";
import { said } from "../helpers.js";

const settings = { ...HAIKU_DEFAULTS, apiKey: "test" };

async function png(w: number, h: number): Promise<Buffer> {
  const img: Rgba = { width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(255) };
  return encodePng(img);
}

const intents: Intent[] = [
  { id: "in_a", kind: "speech+pen", strokeIds: ["s1"], segmentIds: ["g1"], summary: '"a big toothy grin" about group 1' },
  { id: "in_b", kind: "pen-only", strokeIds: ["s2"], segmentIds: [], summary: "group 2 drawn, nothing said" },
];

async function input(over: Partial<DirectorInput> = {}): Promise<DirectorInput> {
  const p = await png(1092, 800);
  return {
    mode: "live",
    snapshotPng: p,
    boxedPng: p,
    intents,
    intentsText: "I1 open speech+pen: ...\nI2 settled pen-only: ...",
    newSegments: [said("g1", "a big toothy grin", 1000)],
    n: 3,
    ...over,
  };
}

function reply(json: unknown, usage = { input_tokens: 1000, output_tokens: 300 }, stopReason = "end_turn"): DirectorCall {
  return async () => ({ text: JSON.stringify(json), usage, stopReason });
}

const good = {
  options: [{ prompt: "slot zero" }, { prompt: "slot one" }, { prompt: "slot two" }],
  title: "",
  brief: "A cartoon face, flat colour.",
  intents: [{ id: "I1", summary: "open mouth, many small teeth" }, { id: "I2", summary: "a hat" }],
};

describe("HaikuDirector request", () => {
  it("Haiku 5.5, effort low, small max_tokens, no sampling parameters, no prefill", async () => {
    let req: DirectorRequest | undefined;
    const d = new HaikuDirector(settings, async (r) => ((req = r), { text: JSON.stringify(good), usage: { input_tokens: 1, output_tokens: 1 }, stopReason: "end_turn" }));
    await d.direct(await input());
    expect(req!.model).toBe("claude-haiku-5-5");
    expect(req!.output_config).toEqual({ effort: "low" });
    expect(req!.max_tokens).toBeLessThanOrEqual(2000);
    for (const k of ["temperature", "top_p", "top_k"]) expect(req).not.toHaveProperty(k);
    expect(req!.thinking).toEqual({ type: "disabled" }); // round 5 G: thinking made one reply in thirty miss the 6 s limit
    expect(req!.messages).toHaveLength(1);
    expect(req!.messages[0]!.role).toBe("user");
    const sys = req!.system as { type: string; text: string; cache_control?: { type: string } }[];
    expect(sys).toHaveLength(1);
    expect(sys[0]!.text).toContain("Words override strokes only when they state a number or an explicit size");
    expect(sys[0]!.text).toContain("the server appends that sentence");
    // the system prompt is the same on every call and long enough to cache on Haiku 5.5 (512 tokens)
    expect(sys[0]!.cache_control).toEqual({ type: "ephemeral" });
    expect(SYSTEM_PROMPT.split(/\s+/).length).toBeGreaterThan(512 * 0.75);
  });

  it("sends the annotated snapshot as a 768 px JPEG, plus the crop when there is one", async () => {
    let req: DirectorRequest | undefined;
    const d = new HaikuDirector(settings, async (r) => ((req = r), { text: JSON.stringify(good), usage: { input_tokens: 1, output_tokens: 1 }, stopReason: "end_turn" }));
    await d.direct(await input({ cropPng: await png(300, 300), cropOf: "I2" }));
    const content = req!.messages[0]!.content as { type: string; source?: { media_type: string; data: string }; text?: string }[];
    const images = content.filter((c) => c.type === "image");
    expect(images).toHaveLength(2);
    expect(images[0]!.source!.media_type).toBe("image/jpeg");
    const big = await decode(Buffer.from(images[0]!.source!.data, "base64"));
    expect(Math.max(big.width, big.height)).toBe(768);
    expect(content.at(-1)!.text).toContain("close-up of I2");
  });

  it("text carries brief, glossary, previous slot prompts, pick and only the new words", async () => {
    const text = directorText(
      await input({
        brief: "A tall figure on a canal bank.",
        glossary: ["Reedmen", "Meg Berry"],
        slotPrompts: ["literal", "dusk light", "charcoal"],
        picked: { prompt: "the tall figure at dusk" },
        newSegments: [{ ...said("g2", "make the reed men taller", 5000), edited: true }],
      }),
    );
    expect(text).toContain("Page brief from the previous call: A tall figure on a canal bank.");
    expect(text).toContain("Reedmen, Meg Berry");
    expect(text).toContain("slot 1: dusk light");
    expect(text).toContain('Picked direction: "the tall figure at dusk"');
    expect(text).toContain('"make the reed men taller"');
    expect(text).toContain("[corrected by him]");
    expect(text).not.toContain("toothy");
  });
});

describe("HaikuDirector reply", () => {
  it("returns n prompts, the brief and intent summaries mapped back to ids", async () => {
    const d = new HaikuDirector(settings, reply(good));
    const out = await d.direct(await input());
    expect(out.prompts).toEqual(["slot zero", "slot one", "slot two"].map((p) => `${p}. ${CLEANUP_SUFFIX}`));
    for (const p of out.prompts) expect(p).toMatch(/keep the sketch's layout.*no sketch lines, boxes, labels or markup/i);
    expect(out.brief).toBe("A cartoon face, flat colour.");
    expect(out.intents!.map((i) => [i.id, i.summary])).toEqual([
      ["in_a", "open mouth, many small teeth"],
      ["in_b", "a hat"],
    ]);
  });

  it("caps words, cuts extra prompts and pads missing ones from slot 0", async () => {
    const long = Array.from({ length: 90 }, (_, i) => `w${i}`).join(" ");
    const d = new HaikuDirector(settings, reply({ ...good, brief: long, options: [{ prompt: long }] }));
    const out = await d.direct(await input({ n: 2 }));
    expect(out.prompts).toHaveLength(2);
    expect(out.prompts[0]!.split(" ")).toHaveLength(HAIKU_DEFAULTS.maxPromptWords + CLEANUP_SUFFIX.split(" ").length);
    expect(out.prompts[1]).toBe(out.prompts[0]);
    expect(out.brief!.split(" ")).toHaveLength(40);
    const d2 = new HaikuDirector(settings, reply(good));
    expect((await d2.direct(await input({ n: 1 }))).prompts).toEqual([`slot zero. ${CLEANUP_SUFFIX}`]);
  });

  it("costs tokens at the configured prices in AUD", async () => {
    const d = new HaikuDirector(settings, reply(good, { input_tokens: 1_000_000, output_tokens: 1_000_000 }));
    const out = await d.direct(await input());
    expect(out.costAud).toBeCloseTo((0.1 + 0.5) * 1.5162);
    expect(out.usage).toEqual({ inputTokens: 1_000_000, outputTokens: 1_000_000 });
  });

  it("rejects invalid JSON and replies cut off at max_tokens", async () => {
    await expect(new HaikuDirector(settings, async () => ({ text: "{", usage: { input_tokens: 1, output_tokens: 1 }, stopReason: "end_turn" })).direct(await input())).rejects.toThrow();
    await expect(new HaikuDirector(settings, reply({ ...good, brief: 1 })).direct(await input())).rejects.toThrow();
    await expect(new HaikuDirector(settings, reply(good, undefined, "max_tokens")).direct(await input())).rejects.toThrow(/max_tokens/);
  });

  it("times out at timeoutMs and honours the caller's abort", async () => {
    const hang: DirectorCall = (_r, o) => new Promise((_ok, fail) => o.signal.addEventListener("abort", () => fail(new Error("aborted"))));
    const d = new HaikuDirector({ ...settings, timeoutMs: 50 }, hang);
    await expect(d.direct(await input())).rejects.toThrow(/timed out after 50 ms/);
    const ac = new AbortController();
    const d2 = new HaikuDirector(settings, hang);
    const p = d2.direct(await input({ signal: ac.signal }));
    setTimeout(() => ac.abort(), 10);
    await expect(p).rejects.toThrow(/aborted/);
  });

  it("capWords keeps short text as is", () => {
    expect(capWords(" a b c ", 5)).toBe("a b c");
  });

  it("capWords cuts a long prompt at the last sentence end within the cap", () => {
    const s = "A stout woman in a green coat. Her arm reaches far to the left with a long wooden ladle and a warm light around the pot";
    expect(capWords(s, 12)).toBe("A stout woman in a green coat.");
  });

  it("capWords cuts at a later clause boundary too, without the comma", () => {
    const s = "A stout woman in a green coat, arm reaching far left, long wooden ladle held high over the steaming pot below";
    expect(capWords(s, 14)).toBe("A stout woman in a green coat, arm reaching far left");
  });

  it("capWords does not cut back to a stub; it drops a dangling connector instead", () => {
    const s = "Charcoal sketch. A tall man in a long coat standing beside a red dog with a wide hat and the moon above";
    // the only boundary keeps 2 of 15 words: too short, so cut at 15 and drop the trailing "with"
    expect(capWords(s, 15)).toBe("Charcoal sketch. A tall man in a long coat standing beside a red dog");
  });
});

describe("HaikuDirector round 2: stream, cache, names, text, title", () => {
  it("completedPrompts returns only prompts whose string is closed, in order", () => {
    expect(completedPrompts('{"options":[{"prompt":"a red ')).toEqual([]);
    expect(completedPrompts('{"options":[{"prompt":"a \\"red\\" hat"},{"prompt":"dusk')).toEqual(['a "red" hat']);
    expect(completedPrompts('{"options":[{"prompt":"one"},{"prompt":"two"}],"title":"x","brief":"b')).toEqual(["one", "two"]);
  });

  it("hands each slot's prompt over as the stream completes it, before the reply ends", async () => {
    const text = JSON.stringify(good);
    const seen: [number, string, number][] = [];
    let chunks = 0;
    const streamed: DirectorCall = async (_r, o) => {
      for (let i = 8; i <= text.length; i += 8) {
        chunks++;
        o.onText?.(text.slice(0, i));
      }
      o.onText?.(text);
      return { text, usage: { input_tokens: 1, output_tokens: 1 }, stopReason: "end_turn" };
    };
    const d = new HaikuDirector(settings, streamed);
    const out = await d.direct(await input({ onPrompt: (k, p) => seen.push([k, p, chunks]) }));
    expect(seen.map(([k, p]) => [k, p])).toEqual(out.prompts.map((p, k) => [k, p]));
    // slot 0 went out long before the last chunk
    expect(seen[0]![2]).toBeLessThan(chunks / 2);
  });

  it("prices cache reads at 0.1x and cache writes at 1.25x the input price, and reports them", async () => {
    const d = new HaikuDirector(settings, reply(good, { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000 } as never));
    const out = await d.direct(await input());
    expect(out.costAud).toBeCloseTo((0.01 + 0.125) * 1.5162);
    expect(out.usage).toMatchObject({ cacheReadTokens: 1_000_000, cacheWriteTokens: 1_000_000 });
  });

  it("names go in as 'Name = looks'; a name with no look is listed bare; the project is named", async () => {
    const text = directorText(await input({ project: "market-day", names: [{ name: "Reedmen", looks: "short round reed players with a straw basket for a hat" }, { name: "Gardener" }] }));
    expect(text).toContain("Project: market-day.");
    expect(text).toContain("  Reedmen = short round reed players with a straw basket for a hat");
    expect(text).toMatch(/^ {2}Gardener$/m);
    expect(SYSTEM_PROMPT).toMatch(/write that look into the prompt/);
    expect(SYSTEM_PROMPT).toMatch(/never invent a look/);
  });

  it("asks for grey bars instead of text in mockups and for no lettering elsewhere", () => {
    expect(SYSTEM_PROMPT).toMatch(/plain grey bars/);
    expect(SYSTEM_PROMPT).toMatch(/project website/);
    expect(SYSTEM_PROMPT).toMatch(/exact words he dictated/);
  });

  it("returns a short title on the first call and none when the model leaves it empty", async () => {
    const d = new HaikuDirector(settings, reply({ ...good, title: '"Paper lantern, night market"' }));
    expect((await d.direct(await input())).title).toBe("Paper lantern, night market");
    const d2 = new HaikuDirector(settings, reply(good));
    expect((await d2.direct(await input({ brief: "x" }))).title).toBeUndefined();
    expect(directorText(await input())).toContain("first call on this page");
  });
});

describe("round 5 G: the amount, the look and new marks on a picture", () => {
  const look = (text: string, seen: { messages: unknown; max_tokens: number }[] = []) =>
    new HaikuDirector(settings, reply(good), async (b) => (seen.push(b), { content: [{ type: "text", text } as never], stop_reason: "end_turn", usage: { input_tokens: 700, output_tokens: 60 } }));

  it("the look gives option 0's prompt and an amount; his own amount wins over the model's", async () => {
    const r = await look('{"change": 92, "prompt": "A grinning moon over a harbour"}').look(await input());
    expect(r.amount).toBe(92);
    expect(r.prompt).toBe(`A grinning moon over a harbour. ${closing(92)}`);
    expect(r.costAud).toBeGreaterThan(0);
    expect((await look('{"change": 92, "prompt": "x"}').look(await input({ amount: 12 }))).prompt).toBe(`x. ${closing(12)}`);
  });

  it("an answer without a prompt is an error that still carries its price", async () => {
    await expect(look('{"change": 50}').look(await input())).rejects.toMatchObject({ costAud: expect.any(Number) });
    await expect(look("no idea").look(await input())).rejects.toThrow(/no prompt/);
  });

  it("new ink over a picture goes along on its own, to the look and to the director", async () => {
    const seen: { messages: unknown; max_tokens: number }[] = [];
    const p = await png(400, 500);
    const on = await input({ underlayPng: p, inkPng: p });
    await look('{"change": 20, "prompt": "x"}', seen).look(on);
    await look('{"change": 20, "prompt": "x"}', seen).look(await input());
    const pictures = seen.map((b) => JSON.stringify(b.messages).split('"type":"image"').length - 1);
    expect(pictures).toEqual([2, 1]);
    expect(directorText(on)).toContain("with only those lines in black");
    expect(directorText(await input({ underlayPng: p }))).not.toContain("with only those lines in black");
  });

  it("with slot 0 made elsewhere the replies count from slot 1, and the amount comes before the first prompt", async () => {
    const order: string[] = [];
    const full = JSON.stringify({ change: 70, options: [{ prompt: "one" }, { prompt: "two" }], title: "", brief: "b", intents: [] });
    const d = new HaikuDirector(settings, async (_r, o) => {
      for (let i = 1; i <= full.length; i += 3) o.onText?.(full.slice(0, i));
      return { text: full, usage: { input_tokens: 1, output_tokens: 1 }, stopReason: "end_turn" };
    });
    const out = await d.direct(await input({ from: 1, onAmount: (a) => order.push(`amount ${a}`), onPrompt: (k) => order.push(`slot ${k}`) }));
    expect(order).toEqual(["amount 70", "slot 1", "slot 2"]);
    expect(out.prompts).toEqual(["", `one. ${closing(70)}`, `two. ${closing(70)}`]);
    expect(out.amount).toBe(70);
  });

  it("a reply that is one prompt short gets another picture, not the same one twice", async () => {
    const d = new HaikuDirector(settings, reply({ ...good, change: 90, options: [{ prompt: "a moon" }] }));
    const out = await d.direct(await input());
    expect(new Set(out.prompts).size).toBe(3);
  });

  it("a moved mood is not told to keep the light as it is", async () => {
    const p = await png(40, 50);
    const asks = [{ id: "sl_1", low: "cosy", high: "eerie", value: 90, say: "much more eerie" }] as never;
    const d = new HaikuDirector(settings, reply({ ...good, change: 20 }));
    expect((await d.direct(await input({ underlayPng: p }))).prompts[0]).toContain("colours and light, with");
    expect((await d.direct(await input({ underlayPng: p, asks }))).prompts[0]).toContain("follow the new mood");
  });
});
