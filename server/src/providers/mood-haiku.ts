// The mood reading on Claude Haiku (round 5 G): looks at the page, the ink and the words, and says
// what it feels like, which sliders matter most for this picture and what else could be one.
// A small call beside the director that never holds up an option. What of its answer reaches the
// row is decided by live/steer.ts, not here.
import Anthropic from "@anthropic-ai/sdk";
import type { HaikuSettings } from "./director-haiku.js";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod/v4";
import { readJson } from "./json.js";
import { toJpeg } from "./runpod-composite.js";
import type { MoodInput, MoodReader, MoodReading } from "./types.js";

export const MOOD_SYSTEM = `You read the mood of a picture somebody is making and offer sliders to change it. You get the page (pen marks, maybe over a finished picture) and what he said. An image model will paint whatever he sets, so a slider is only any good if its two ends look different at a glance.

First feel it: what does this look like and what is it like to be there? Then pick the three or four dimensions that matter most for this picture, the ones he would want to push next.

A slider has two ends, low and high:
- One plain word each, two at most. Everyday words a person would say out loud. Opposites that cannot both be true.
- Things an image model can show: light, weather, colour, faces and poses, how full or empty, how old or new, how real or drawn, how big the world is around the subject. Not ideas it cannot paint (simple/complex meaning, fast/slow, important, balanced, professional).
- Fitted to this picture where that says more than a general word: a haunted house "eerie" to "cosy"; a landing page "playful" to "serious"; a robot "battered" to "brand new"; a face "sleepy" to "wild". General ones are fine when they matter most: "calm" to "stormy", "day" to "night".
- The page is often only a sketch, and it is always painted into a finished picture afterwards. So never offer a slider about how finished it is (sketch to finished, rough to polished, pen to paint, blank to detailed, black and white to colour); ask what the finished picture should feel like.
- At least one slider is about feeling, one about light or colour, and one about style or material.
- No two sliders about the same thing, in the row or the menu, even in other words ("calm/tense" and "relaxed/stressed" are the same; so are "dark/bright" and "gloomy/sunny").
- value: where the page stands now, 0 all the way low, 100 all the way high. A plain doodle with no mood of its own stands near the middle.

Keeping the row steady:
- The sliders shown now come with ids. Return each of them with its id, its same two ends and a fresh value. Those marked fixed are his: return them unchanged.
- Replace one only when the picture has become about something else and another slider clearly says more; then leave that one out and add the new one with an empty id. Most of the time replace none.

menu: six to eight further sliders for this picture, a varied set, none like those in the row.
mood: what you see and feel, at most 8 plain words, no full stop ("warm, sleepy, a little lonely").

Answer with one JSON object and nothing else:
{"mood": "...", "sliders": [{"id": "sl_1", "low": "...", "high": "...", "value": 40}], "menu": [{"low": "...", "high": "..."}]}`;

export const CUSTOM_SYSTEM = `Somebody is making a picture and typed a slider of his own. Give it two ends. high: what he asked for, in one or two plain words, kept as close to his own as you can ("more like a 70s poster" is "70s poster"). low: its opposite or its absence for this picture, one or two plain words, something an image model can show ("plain photo"). If he typed both ends himself, use his in his order. value: where the page stands now, 0 low to 100 high.
Answer with one JSON object and nothing else: {"low": "...", "high": "...", "value": 10}`;

// Bound to a schema: in plain JSON about one reading in ten could not be parsed, and nobody waits for this call.
const Row = z.object({ id: z.string(), low: z.string(), high: z.string(), value: z.number() });
const MoodJson = z.object({ mood: z.string(), sliders: z.array(Row), menu: z.array(z.object({ low: z.string(), high: z.string() })) });
const CustomJson = z.object({ low: z.string(), high: z.string(), value: z.number() });

export type MoodCall = (body: Anthropic.MessageCreateParamsNonStreaming, signal: AbortSignal) => Promise<Pick<Anthropic.Message, "content"> & { usage: Anthropic.Usage }>;

export function moodText(input: MoodInput): string {
  const L: string[] = [];
  if (input.brief) L.push(`What the page is: ${input.brief}`);
  L.push(input.words.length ? `He said: ${input.words.join(" ").slice(-1200)}` : "He has said nothing.");
  if (input.sliders.length) {
    L.push("Sliders shown now:");
    for (const s of input.sliders) L.push(`  ${s.id}: ${s.low} to ${s.high}, at ${s.value}${s.fixed ? " (fixed)" : ""}`);
  } else L.push("No sliders yet: choose four.");
  if (input.menu.length) L.push(`Menu now: ${input.menu.map((m) => `${m.low}/${m.high}`).join(", ")}`);
  return L.join("\n");
}

const str = (x: unknown) => (typeof x === "string" ? x : "");
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? Math.max(0, Math.min(100, Math.round(x))) : 50);

/** How finished the drawing is: every option is finished anyway, so such a slider does nothing. Told not to, Haiku still offers it. */
const FINISH = /\b(sketch\w*|pencil|unfinished|wireframe|rough)\b/i;

/** Read leniently: a bad row is dropped, only an answer with nothing in it is an error. */
export function readMood(text: string): MoodReading {
  const j = readJson(text) as { mood?: unknown; sliders?: unknown; menu?: unknown } | undefined;
  if (!j) throw new Error("the mood reading is not JSON");
  const rows = (x: unknown) => (Array.isArray(x) ? (x as Record<string, unknown>[]) : []).filter((r) => r && str(r.low).trim() && str(r.high).trim() && !FINISH.test(`${str(r.low)} ${str(r.high)}`));
  const sliders = rows(j.sliders).map((r) => ({ ...(str(r.id) ? { id: str(r.id) } : {}), low: str(r.low), high: str(r.high), value: num(r.value) }));
  const menu = rows(j.menu).map((r) => ({ low: str(r.low), high: str(r.high) }));
  if (!sliders.length && !menu.length) throw new Error("the mood reading has no sliders");
  return { mood: str(j.mood), sliders, menu };
}

export class HaikuMood implements MoodReader {
  readonly name = "haiku";
  private call: MoodCall;

  constructor(
    private s: HaikuSettings,
    call?: MoodCall,
    private timeoutMs = 10_000,
  ) {
    if (call) this.call = call;
    else {
      const client = new Anthropic({ apiKey: s.apiKey, maxRetries: 1 });
      this.call = (body, signal) => client.messages.create(body, { signal });
    }
  }

  private costAud(u: Anthropic.Usage): number {
    const p = this.s.usdPerMTok;
    return ((u.input_tokens * p.input + (u.cache_read_input_tokens ?? 0) * p.input * 0.1 + (u.cache_creation_input_tokens ?? 0) * p.input * 1.25 + u.output_tokens * p.output) / 1e6) * this.s.usdToAud;
  }

  private async ask<T>(system: string, text: string, input: MoodInput, maxTokens: number, schema: z.ZodType, read: (t: string) => T): Promise<T & { costAud: number }> {
    const ac = new AbortController();
    const stop = () => ac.abort();
    input.signal?.addEventListener("abort", stop, { once: true });
    if (input.signal?.aborted) ac.abort();
    const timer = setTimeout(stop, this.timeoutMs);
    try {
      const img = await toJpeg(input.snapshotPng, 512, 78);
      const res = await this.call(
        {
          model: this.s.model,
          max_tokens: maxTokens,
          system: [{ type: "text", text: system, ...(this.s.cacheSystem ? { cache_control: { type: "ephemeral" as const } } : {}) }],
          thinking: { type: "disabled" },
          output_config: { effort: "low", format: zodOutputFormat(schema) },
          messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: img.toString("base64") } }, { type: "text", text }] }],
        },
        ac.signal,
      );
      const costAud = this.costAud(res.usage);
      try {
        return { ...read(res.content.map((b) => (b.type === "text" ? b.text : "")).join("")), costAud };
      } catch (e) {
        throw Object.assign(e as Error, { costAud });
      }
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", stop);
    }
  }

  read(input: MoodInput): Promise<MoodReading & { costAud: number }> {
    return this.ask(MOOD_SYSTEM, moodText(input), input, 900, MoodJson, readMood);
  }

  custom(text: string, input: MoodInput): Promise<{ low: string; high: string; value: number; costAud: number }> {
    return this.ask(CUSTOM_SYSTEM, `${moodText(input)}\n\nHe typed: ${text.slice(0, 200)}`, input, 150, CustomJson, (t) => {
      const j = readJson(t) as Record<string, unknown> | undefined;
      if (!j || !str(j.low).trim() || !str(j.high).trim()) throw new Error("no two ends in the answer");
      return { low: str(j.low), high: str(j.high), value: num(j.value) };
    });
  }
}
