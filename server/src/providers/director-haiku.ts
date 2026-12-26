// The director on Claude Haiku: reads the annotated snapshot, a close-up of
// the newest small mark, the intents and the words said since the previous
// call, and writes the page brief plus one image prompt per slot.
//
// - Structured JSON output (output_config.format), effort low, no sampling
//   parameters, no prefill, a small max_tokens, a 6 s timeout, the caller's
//   abort signal honoured.
// - Cost from the response's token usage and the prices in config.
// - The model call sits behind `DirectorCall`, so tests and the director eval
//   replay recorded responses offline.
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod/v4";
import { readKey } from "../keys/store.js";
import { readJson } from "./json.js";
import type { Intent, Segment } from "../../../shared/src/protocol.js";
import { band, close, closing, variation, type Band } from "../live/amount.js";
import { toJpeg } from "./runpod-composite.js";
import type { Director, DirectorInput, DirectorOutput, LookOutput } from "./types.js";

export interface HaikuSettings {
  apiKey: string;
  model: string;
  effort: "low" | "medium" | "high";
  /** "adaptive" (the model's default) or "off" (thinking disabled: allowed on Haiku 5.5 at effort high or below) */
  thinking: "adaptive" | "off";
  maxTokens: number;
  timeoutMs: number;
  /** long side of the annotated snapshot sent to the model */
  imageLongSide: number;
  cropLongSide: number;
  /** USD per million tokens */
  usdPerMTok: { input: number; output: number };
  usdToAud: number;
  /** word caps the prompt asks for (prompts before the server's cleanup sentence); longer text is cut */
  maxBriefWords: number;
  maxPromptWords: number;
  /** mark the system prompt for prompt caching */
  cacheSystem: boolean;
}

export const HAIKU_DEFAULTS: Omit<HaikuSettings, "apiKey"> = {
  model: "claude-haiku-5-5",
  effort: "low",
  // off since round 5 G: as good on the test pages, and the slowest replies went from over 6 s to 4.2 s
  thinking: "off",
  maxTokens: 1500,
  timeoutMs: 6000,
  imageLongSide: 768,
  cropLongSide: 512,
  // Claude Haiku 5.5 list price (prompts under 100K tokens), 2026-12
  usdPerMTok: { input: 0.1, output: 0.5 },
  usdToAud: 1.5162,
  maxBriefWords: 40,
  maxPromptWords: 70, // the director is asked for 50 and often writes more; the cap keeps the variation at the end (round 2)
  cacheSystem: true,
};

/** Settings with the key from <configDir>/anthropic.env (ANTHROPIC_API_KEY=...). */
export function loadHaikuSettings(configDir: string, over: Partial<HaikuSettings> = {}): HaikuSettings {
  const apiKey = readKey(configDir, "anthropic");
  if (!apiKey) throw new Error(`ANTHROPIC_API_KEY missing in ${join(configDir, "anthropic.env")}`);
  // LIVEPAD_DIRECTOR_CACHE=0 turns prompt caching off (A/B runs, round 2)
  return { ...HAIKU_DEFAULTS, apiKey, ...(process.env.LIVEPAD_DIRECTOR_CACHE === "0" ? { cacheSystem: false } : {}), ...(process.env.LIVEPAD_DIRECTOR_THINKING === "adaptive" ? { thinking: "adaptive" as const } : {}), ...over };
}

// Options come first: the reply is read as a stream and each slot's image job starts as soon as
// its prompt is complete (structured output keeps the schema's key order).
export const DirectorJson = z.object({
  /** how much to change: first, so each option can go out with the right references as its prompt completes */
  change: z.number(),
  options: z.array(z.object({ prompt: z.string() })),
  title: z.string(),
  brief: z.string(),
  intents: z.array(z.object({ id: z.string(), summary: z.string() })),
});
export type DirectorJson = z.infer<typeof DirectorJson>;

/** What one model call returns: the raw JSON text, token usage and why it stopped. */
export interface DirectorReply {
  text: string;
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
  stopReason: string | null;
  /** ms from the request to the first text delta, when streamed */
  firstTextMs?: number;
}

export type DirectorRequest = Anthropic.MessageCreateParamsNonStreaming;
export interface DirectorCallOpts {
  signal: AbortSignal;
  timeoutMs: number;
  /** the reply's text so far, after each streamed delta */
  onText?: (snapshot: string) => void;
}
export type DirectorCall = (req: DirectorRequest, opts: DirectorCallOpts) => Promise<DirectorReply>;

/** The real call through the official SDK, streamed so slots can start before the reply ends. */
export function anthropicCall(apiKey: string): DirectorCall {
  // one retry at most: a 6 s budget leaves no room for the SDK's default two
  const client = new Anthropic({ apiKey, maxRetries: 1 });
  return async (req, opts) => {
    const t0 = Date.now();
    let firstTextMs: number | undefined;
    const stream = client.messages.stream(
      { ...req, output_config: { ...req.output_config, format: zodOutputFormat(DirectorJson) } },
      { signal: opts.signal, timeout: opts.timeoutMs },
    );
    stream.on("text", (_delta, snapshot) => {
      firstTextMs ??= Date.now() - t0;
      opts.onText?.(snapshot);
    });
    const res = await stream.finalMessage();
    const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    const u = res.usage;
    return {
      text,
      usage: { input_tokens: u.input_tokens, output_tokens: u.output_tokens, cache_read_input_tokens: u.cache_read_input_tokens, cache_creation_input_tokens: u.cache_creation_input_tokens },
      stopReason: res.stop_reason,
      ...(firstTextMs !== undefined ? { firstTextMs } : {}),
    };
  };
}

/**
 * Prompts that are complete in a partial JSON reply, in order. Only whole string values of
 * "prompt" keys count (the options array comes first in the schema), so a slot can start the
 * moment the stream closes its prompt.
 */
export function completedPrompts(partial: string): string[] {
  const out: string[] = [];
  const re = /"prompt"\s*:\s*("(?:[^"\\]|\\.)*")/g;
  const end = partial.search(/"(title|brief|intents)"\s*:/);
  const scope = end >= 0 ? partial.slice(0, end) : partial;
  for (const m of scope.matchAll(re)) {
    try {
      out.push(JSON.parse(m[1]!) as string);
    } catch {
      break;
    }
  }
  return out;
}

/** What each step of "how much to change" asks of the prompts; the round's own step is repeated beside the picture. */
const STEPS: Record<Band, string> = {
  same: "0 to 29, the same picture: describe exactly what is there, in the medium it is in, and add only what the new strokes, words or sliders ask for. No new setting, no new subject, no new medium. A plain drawing stays a drawing, cleaned up: slots differ in line, colouring and paper. A finished picture stays that picture: slots differ in small things only.",
  finish: "30 to 59, the same picture finished: the drawn things, where they are drawn, as a rich finished picture with real materials, light and a modest setting that suits them; every slot fully painted or photographed, never a line drawing on paper. The subject does not turn into something else. Slots vary light, palette or material.",
  free: "60 to 84, the same subject taken somewhere: keep what it is and its telling features, and choose the place, the moment, the weather, the framing and the medium yourself. Slots differ clearly from each other in all of these.",
  new: "85 to 100, the drawing is only the idea (a page or screen layout still stays a page or screen): each slot is a different reading of it, one nobody would guess from the others, and all of them still plainly about it: its telling features show (a smile is still a smile, a roof is still a roof). The plain thing in a plain place is not enough. Slot 0: the thing itself, real and alive, a character, creature, object or building you could meet, in the middle of something. Slot 1: a whole scene where the shape turns up as something much bigger or unexpected (a zigzag as a mountain ridge, a spiral as a staircase seen from above). Slot 2: something somebody made by hand or sells, in its place and use. Slot 3: another time or world.",
};

export const SYSTEM_PROMPT = `You direct a live sketch-to-image tool. A person draws with a pen and talks while drawing. After each change you get a picture of the page and what was said, and you write prompts for a fast image model (FLUX.2 klein) that turns the sketch into finished pictures. The image model also receives the sketch itself as a reference image, so it already sees the layout; your prompt says what things are, what they look like and what to change.

How to read strokes and words together:
- Strokes give place, size, angle and count (when countable). Keep the drawn position, extent and angle.
- Words give content, material, style, mood and state (open/closed), and relative change ("longer", "bigger", "darker").
- Words override strokes only when they state a number or an explicit size ("twice as long", "three teeth").
- A plain mark with a rich description is a placeholder for placement and size: a simple smile line plus "a big toothy grin" means an open mouth with many small teeth, as wide and as tilted as the line.
- Relative words with a stroke ("much longer" plus a line extending an arm): the stroke shows the target extent; reach it fully.
- Ink colour is only the pen he picked. Do not paint a stroke's colour into the picture (a red line carrying an arm further means a longer arm, not a red streak) unless his words name that colour.
- What he asks for comes first in the prompt. Say what the eye sees, plainly: for an action, the posture of the body, limb by limb, and the thing that shows it, with its colour and shape; never a hint or a polite word the image model could take for something else.
- Speech with no pen applies to the whole page unless it names a part. Pen with no speech is added as drawn, read from context.
- Intents marked open may be incomplete; do not over-commit to them.
- Speech recognition mishears names. When the words contain a near miss of a glossary name or a project name (for example "reed men" for "Reedmen"), use the listed spelling everywhere you write it: brief, every prompt and the summaries.
- Project names: the image model has never heard of the person's own names (characters, places, products). A name alone renders as something generic. Whenever a prompt uses a project name that has a look ("Name = what it looks like"), write that look into the prompt in plain visual words, with its key features (size, shape, materials, colours, distinctive parts); the name itself may stay. For a name listed without a look, describe only what the sketch and his words show; never invent a look for it.
- An Examine selection (dashed outline, S1) scopes what is said to that area.

The picture you get: the page with numbered boxes (G1, G2...) around recent stroke groups; tags and boxes are annotations, not part of the drawing. Sometimes a second picture is a close-up of the newest small mark.

Writing the output:
- brief: at most 40 words on what the page is and its visual style (subject, medium, palette, mood). Keep it stable across calls; update it when the drawing or the words change what the page is.
- change (write this first): the amount, 0 to 100. When the text gives it, repeat it. Otherwise judge it by looking at how finished the page is, never by how much of it is white: a bare doodle (a smiley, a few lines, a scribble) 88 to 95; a simple line drawing with nothing around it (a house, a tree, a robot) 72 to 86; a careful drawing, or a worked-out page or screen layout, 35 to 55; a picture that is already finished with a few new marks on it 15 to 30; a finished picture with nothing new 10. When words ask for something definite, the words win over the doodle: about 60. With new words about a finished picture, use only this, not the numbers above: the amount must be enough to make what he asks for happen, and it goes up when he asks again for something the picture still does not show. A new colour or a small touch-up 20; a thing added, removed or swapped 40; somebody or something in the picture doing something else (another pose, action, shape, size or place) 65; another setting, season, style or view 85.
- options: exactly one prompt per slot asked for, in order, each at most 50 words, plain descriptive sentences about the finished picture. Do not write instructions about keeping the layout or removing sketch lines: the server appends that sentence to every prompt.
- What the amount means for the prompts:
${(["same", "finish", "free", "new"] as const).map((k) => `  - ${STEPS[k]}`).join("\n")}
- From 30 up, no prompt describes a drawing on paper, a sketch or pen lines: say what the lines stand for. From 60 up, never describe a tidy copy of the drawing, an icon, an emoji, or the drawing on a plain coloured background. Give every picture a setting, a light source, a palette and a medium, and use different media across the slots (photograph, gouache, linocut, stop-motion set, oil painting, film still, ceramic, pencil, collage), chosen for this subject. Take the place, the weather and the colours from this drawing and this person, not from the examples here, and do not fall back on the obvious colour of the thing every time. A page or screen mockup stays a mockup at every amount: its slots differ in what kind of product it is for, its pictures, colours and arrangement. A mark or logo stays a mark: its slots differ in how and where it is made real.
- Slot 0 at amounts under 60 is the most literal reading of the sketch and words, and covers the whole page: every drawn part and everything said (a sketched page with a big box called "hero image" and three boxes called "cards" is a whole web page showing the hero image and the three cards, not the hero picture alone). When previous slot prompts are given, keep each slot's line and update its content, unless the amount moved to another step.
- Mood sliders: each line says how far he wants the mood moved ("much more calm"). Every slot follows every one of them, at that strength. The image model does not understand a mood word alone: turn it into things it can paint, first in the sentence (light and time of day, weather, colour, faces and poses, what else is around, texture, lens or brush), and drop whatever in the previous prompts says the opposite. "slightly" is a nudge, "much" changes the whole light and palette, "as calm as it can be" leaves nothing else.
- After a pick (a picked direction is given) and an amount under 60, every slot is a small variation on the picked direction; slot 0 stays closest to it. Every slot still adds what the new strokes and new words since the pick ask for (a hat drawn on, figures named in the background).
- In inpaint mode the prompt is only what goes inside the selected area, described as an object or surface that blends with its surroundings, never as "remove" alone: say what should be there instead.
- Lettering: the image model cannot spell, so it must draw no letters. In page, app-screen and interface mockups (project website, or a sketch that reads as a screen: frames, nav bars, buttons, cards, lists, input fields), describe every text area as plain grey bars or blocks of uniform grey lines, with no letters, words or numbers (headings as short thick grey bars, body text as thin grey lines, buttons as solid shapes with no label). In those prompts never say what a text or button says or is for ("an orange pill shape", not "a sign up button"; "a thick grey bar", not "a headline") and leave the product's name out: the image model letters any name or label it is given. Elsewhere write no text, captions, signs or labels into the picture at all. The only exception: exact words he dictated to appear on the page (for example "a button that says Buy now"); then quote those exact words once and nothing else.
- title: a 2 to 4 word title naming what the page shows (for example "Gaunt figure, night plain"), no quotation marks. When a title is given and it still fits, repeat it word for word; write a new one only when the main thing on the page, or what it does, has changed.
- intents: for each intent listed (I1, I2...), one short summary (at most 15 words) of what it means for the picture, using the intent's label as id.`;

const words = (s: string) => s.split(/\s+/).filter(Boolean);
/** What every prompt ended with before amounts (round 5 G); still the closing sentence at low amounts. */
export const CLEANUP_SUFFIX = closing(0);

const DANGLING = new Set(["a", "an", "the", "and", "or", "with", "of", "in", "on", "at", "to", "by", "for", "from", "its", "his", "her", "their", "as", "into", "over", "under"]);

/**
 * At most n words. A longer text is cut at the last sentence end or clause
 * boundary (comma, semicolon, colon, dash) within the cap, so a prompt never
 * stops mid-phrase and keeps as much as fits. A boundary that would keep under half the cap
 * is ignored: then the cut is at n words, minus any dangling connector words.
 */
export function capWords(s: string, n: number): string {
  const w = words(s);
  if (w.length <= n) return s.trim();
  const head = w.slice(0, n);
  const min = Math.ceil(n / 2);
  const lastWhere = (re: RegExp) => {
    for (let i = head.length - 1; i >= min - 1; i--) if (re.test(head[i]!)) return i;
    return -1;
  };
  const cut = lastWhere(/([.!?]["')]?|[,;:\u2013\u2014])$/);
  if (cut >= 0) return head.slice(0, cut + 1).join(" ").replace(/[,;:\u2013\u2014]$/, "");
  while (head.length > min && DANGLING.has(head.at(-1)!.toLowerCase())) head.pop();
  return head.join(" ").replace(/[,;:\u2013\u2014]$/, "");
}

function segmentLine(seg: Segment, t0: number): string {
  const sec = (t: number) => `${((t - t0) / 1000).toFixed(1)}s`;
  const tag = seg.src === "typed" ? " [typed note]" : seg.edited ? " [corrected by him]" : "";
  return `- "${seg.text}" (${sec(seg.t0)}-${sec(seg.t1)})${tag}`;
}

/** The user-turn text: mode, slots, brief, glossary, previous slot prompts, intents and new words. */
export function directorText(input: DirectorInput, t0 = Date.now()): string {
  const lines: string[] = [];
  const page = input.underlayPng ? "a picked generated image is under the strokes" : input.referencePng ? "a reference image (render or screenshot) is under the strokes" : "blank paper";
  const from = input.from ?? 0;
  lines.push(`Mode: ${input.mode}. Slots wanted: ${input.n - from} (slot ${from} to ${input.n - 1}). Page: ${page}.${input.project ? ` Project: ${input.project}.` : ""}`);
  if (from > 0) lines.push(`Slot 0 is already being made: do not write it. options holds exactly ${input.n - from} prompts, for ${Array.from({ length: input.n - from }, (_, i) => `slot ${from + i}`).join(" and ")}, no two alike.`);
  if (input.amount !== undefined) lines.push(`Change: ${input.amount} (he set it; repeat it and follow it). This step: ${STEPS[band(input.amount)]}`);
  else if (input.mode === "live" && onPicture(input) && input.newSegments.some((x) => x.text.trim()))
    lines.push("Change: judge it only by what his new words need: a new colour or small touch-up 20; a thing added, removed or swapped 40; somebody or something now doing something else, or in another pose, size or place 65; another setting, season, style or view 85.");
  else if (input.mode === "live") lines.push(`Change: judge it yourself.${input.lastAmount !== undefined ? ` Last round it was ${input.lastAmount}; keep it unless the page is clearly more finished or more open now.` : ""}`);
  if (input.inkPng && input.mode === "live") lines.push(NEW_ON_PICTURE);
  if (input.asks?.length) {
    lines.push("Mood sliders he has set (every slot follows all of them):");
    for (const a of input.asks) lines.push(`  ${a.low} to ${a.high}, at ${a.value} of 100: ${a.say}`);
  }
  lines.push(input.brief ? `Page brief from the previous call: ${input.brief}` : "Page brief: none yet, this is the first call on this page.");
  if (input.title) lines.push(`Title now: ${input.title}`);
  if (input.names?.length) {
    lines.push("Project names (Name = what it looks like; no look given = none known):");
    for (const n of input.names) lines.push(n.looks ? `  ${n.name} = ${n.looks}` : `  ${n.name}`);
  }
  if (input.glossary?.length) lines.push(`Glossary (correct spellings): ${input.glossary.join(", ")}`);
  if (input.picked) lines.push(`Picked direction: ${input.picked.prompt ? `"${input.picked.prompt}"` : "the picked image under the strokes"}. All slots are small variations on it; new strokes are changes to it.`);
  if (input.slotPrompts?.some(Boolean)) {
    lines.push("Previous prompt per slot:");
    input.slotPrompts.forEach((p, i) => p && lines.push(`  slot ${i}: ${p}`));
  }
  if (input.mode === "inpaint") lines.push("Inpaint: write what goes inside the Examine selection only.");
  lines.push("Intents (newest last; times in seconds):");
  lines.push(input.intentsText);
  const t = Math.min(...input.newSegments.map((s) => s.t0), Infinity);
  lines.push(input.newSegments.length ? "Words since the previous call:" : "Words since the previous call: none.");
  for (const s of input.newSegments) lines.push(segmentLine(s, Number.isFinite(t) ? t : t0));
  if (input.cropPng) lines.push(`Picture 2 is a close-up of ${input.cropOf ?? "the newest mark"}.`);
  return lines.join("\n");
}

export async function directorRequest(input: DirectorInput, s: Omit<HaikuSettings, "apiKey">): Promise<DirectorRequest> {
  const img = async (png: Buffer, side: number): Promise<Anthropic.ImageBlockParam> => ({
    type: "image",
    source: { type: "base64", media_type: "image/jpeg", data: (await toJpeg(png, side, 80)).toString("base64") },
  });
  const content: Anthropic.ContentBlockParam[] = [await img(input.boxedPng, s.imageLongSide)];
  if (input.cropPng) content.push(await img(input.cropPng, s.cropLongSide));
  if (input.inkPng && input.mode === "live") content.push(await img(input.inkPng, 512));
  content.push({ type: "text", text: directorText(input) });
  return {
    model: s.model,
    max_tokens: s.maxTokens,
    // The system prompt is the same on every call: cache it (Haiku 5.5 caches prefixes of 512
    // tokens or more; this one is about 1,300). The images and the per-round text come after it.
    system: [{ type: "text", text: SYSTEM_PROMPT, ...(s.cacheSystem ? { cache_control: { type: "ephemeral" as const } } : {}) }],
    output_config: { effort: s.effort },
    ...(s.thinking === "off" ? { thinking: { type: "disabled" as const } } : {}),
    messages: [{ role: "user", content }],
  };
}

/** Parse and normalise a reply: exactly n prompts, word caps, intent summaries mapped back to ids. */
export function readReply(text: string, input: DirectorInput, s: Pick<HaikuSettings, "maxBriefWords" | "maxPromptWords">): Omit<DirectorOutput, "costAud"> {
  // title is asked for on every call but read leniently (replies recorded before round 2 have none)
  const json = DirectorJson.partial({ title: true, change: true }).parse(JSON.parse(text));
  const from = input.from ?? 0;
  const amount = replyAmount(input, json.change);
  const prompts = json.options
    .filter((o) => o.prompt.trim())
    .slice(0, input.n - from)
    .map((o) => finishPrompt(o.prompt, s, amount, onPicture(input), moved(input)));
  if (prompts.length === 0) throw new Error("director returned no prompts");
  // too few: the extra slots are slot 0 taken another way
  while (prompts.length < input.n - from) prompts.push(variation(prompts[0]!, prompts.length + from, amount, onPicture(input), moved(input)));
  for (let k = 0; k < from; k++) prompts.unshift("");
  const byLabel = new Map(json.intents.map((x) => [x.id.trim().toUpperCase(), x.summary.trim()]));
  const intents: Intent[] = input.intents.map((it, k) => {
    const sum = byLabel.get(`I${k + 1}`) ?? byLabel.get(it.id.toUpperCase());
    return sum ? { ...it, summary: capWords(sum, 20) } : it;
  });
  const title = capWords((json.title ?? "").replace(/["“”]/g, "").trim(), 6);
  return { prompts, amount, brief: capWords(json.brief, s.maxBriefWords), intents, ...(title ? { title } : {}) };
}

const moved = (input: DirectorInput) => !!input.asks?.length;
const onPicture = (input: DirectorInput) => !!(input.underlayPng ?? input.referencePng);

/** The amount this reply goes by: his own, else the model's. Replies without one (recorded before round 5) count as low. */
function replyAmount(input: DirectorInput, given: number | undefined): number {
  return input.amount ?? (given === undefined || !Number.isFinite(given) ? 0 : Math.max(0, Math.min(100, Math.round(given))));
}

/** The amount in a partial reply, once it is whole (the next key has started). */
export function streamedAmount(partial: string): number | undefined {
  const m = /"change"\s*:\s*(-?\d+(?:\.\d+)?)\s*[,}]/.exec(partial);
  return m ? Number(m[1]) : undefined;
}

/** One slot's prompt as the round uses it: capped, with the closing sentence of its amount. */
export function finishPrompt(p: string, s: Pick<HaikuSettings, "maxPromptWords">, amount = 0, picture = false, moved = false): string {
  return close(capWords(p, s.maxPromptWords), amount, picture, moved);
}

// ---- The first look: option 0 alone, from one quick call ----

export const LOOK_SYSTEM = `Somebody is sketching with a pen, and a fast image model turns the sketch into a finished picture. Glance at the page and write the prompt for the first picture. Answer with one JSON object and nothing else: {"change": <0 to 100>, "prompt": "<15 to 28 words>"}.

change: how far the picture may go from the page. When the text gives it, repeat it. Otherwise look at how finished the page is, not at how much is white: a bare doodle (a smiley, a few lines, a scribble) 88 to 95; a simple line drawing with nothing around it (a house, a robot) 72 to 86; a careful drawing or a worked-out page or screen layout 35 to 55; a finished picture with a few new marks 15 to 30. With new words about a finished picture, use only this, not the numbers above: the amount must be enough to make what he asks for happen, and it goes up when he asks again for something the picture still does not show. A new colour or a small touch-up 20; a thing added, removed or swapped 40; somebody or something in the picture doing something else (another pose, action, shape, size or place) 65; another setting, season, style or view 85.

prompt: what the finished picture shows. Start with the thing and the features that make it recognisable.
- change under 30: the picture exactly as it is, in its own medium (a drawing stays a drawing, cleaned up), plus only what the new marks, words or sliders ask for.
- 30 to 59: the drawn things where they are drawn, finished with real materials, light and a modest setting.
- 60 and up: the thing itself, real and alive, a character, creature, object or building you could meet, in the middle of something happening, in a place, weather and palette you choose for it, in one medium (photograph, oil painting, film still, gouache, stop-motion set). Say what the pen lines stand for; the lines themselves are never in the picture. Never a tidy copy, an icon, an emoji, or the drawing on a plain coloured background.
- His words say what it is; they win over your guess. Never quote them. What he asks for comes first. Say what the eye sees, plainly: for an action, the posture of the body, limb by limb, and the thing that shows it, with its colour and shape; never a hint or a polite word the image model could take for something else.
- Mood sliders come first: turn each into light, weather, colour, faces and things that can be painted, at the strength given.
- With a previous prompt: keep its subject and style, change only what the new marks, words, sliders or the amount ask for.
- No letters, words, signs or labels in the picture. A page or screen sketch stays a page or screen, every text a plain grey bar.`;

/** Without it both calls described the pen lines ("a tall wooden panel") or left them out (r5g hat sheets). */
const NEW_ON_PICTURE =
  "This is a finished picture, and the pen lines drawn over it are new. The last image shows the same picture faded, with only those lines in black. First read the black lines there as a drawing of something: look at their whole outline and at what they touch. Then name that thing in every prompt, with the place it is drawn in (which side, next to what, how big), as a real thing, never as a shape, a panel or an outline. Black is only the pen: give the thing a colour that suits it. Whoever or whatever the picture was about stays in every prompt beside it.";

/** The text beside the picture for the first look. */
export function lookText(input: DirectorInput): string {
  const L: string[] = [];
  L.push(input.amount !== undefined ? `Change: ${input.amount} (he set it). ${STEPS[band(input.amount)]} You write slot 0 only.` : `Change: judge it.${input.lastAmount !== undefined ? ` Last round: ${input.lastAmount}.` : ""}`);
  if (input.inkPng) L.push(NEW_ON_PICTURE);
  else if (onPicture(input)) L.push("This is a finished picture with nothing new drawn on it.");
  if (input.slotPrompts?.[0]) L.push(`Previous prompt: ${input.slotPrompts[0]}`);
  for (const a of input.asks ?? []) L.push(`Mood slider, ${a.low} to ${a.high}: ${a.say}.`);
  const said = input.newSegments.map((x) => x.text.trim()).filter(Boolean);
  L.push(said.length ? `He said: ${said.join(" ")}` : "He has said nothing new.");
  const lower = `${said.join(" ")} ${input.brief ?? ""}`.toLowerCase();
  for (const n of input.names ?? []) if (n.looks && lower.includes(n.name.toLowerCase())) L.push(`${n.name} looks like: ${n.looks}`);
  return L.join("\n");
}

/** The look's answer, read leniently (it is plain JSON, not a schema-bound reply). */
export function readLook(text: string, input: DirectorInput): { prompt: string; amount: number } {
  const j = readJson(text) as { change?: unknown; prompt?: unknown } | undefined;
  if (!j || typeof j.prompt !== "string" || !j.prompt.trim()) throw new Error("the first look gave no prompt");
  const amount = input.amount ?? Math.max(0, Math.min(100, Math.round(Number(j.change))));
  if (!Number.isFinite(amount)) throw new Error("the first look gave no amount");
  return { prompt: close(capWords(j.prompt, 60), amount, onPicture(input), moved(input)), amount };
}

export type LookCall = (body: Anthropic.MessageCreateParamsNonStreaming, signal: AbortSignal) => Promise<Pick<Anthropic.Message, "content" | "stop_reason"> & { usage: DirectorReply["usage"] }>;

export function anthropicLookCall(apiKey: string): LookCall {
  const client = new Anthropic({ apiKey, maxRetries: 0 }); // late is as bad as never
  return (body, signal) => client.messages.create(body, { signal });
}

export class HaikuDirector implements Director {
  readonly name = "haiku";
  private call: DirectorCall;
  private lookCall: LookCall | undefined;

  constructor(
    private settings: HaikuSettings,
    call?: DirectorCall,
    lookCall?: LookCall,
  ) {
    this.call = call ?? anthropicCall(settings.apiKey);
    this.lookCall = lookCall ?? (call ? undefined : anthropicLookCall(settings.apiKey));
  }

  /** What a question alone costs: what the last full answer said, before that a guess. A call cut off is billed for it, and says nothing. */
  private asked = { direct: 6000, look: 1500 };
  private question(kind: "direct" | "look", usage?: DirectorReply["usage"]): number {
    const per = this.settings.usdPerMTok.input * this.settings.usdToAud / 1e6;
    if (usage) this.asked[kind] = this.costAud({ ...usage, output_tokens: 0 }) / (per || 1);
    return this.asked[kind] * per;
  }

  async look(input: DirectorInput): Promise<LookOutput> {
    if (!this.lookCall) throw new Error("no first look here");
    const ac = new AbortController();
    const stop = () => ac.abort();
    input.signal?.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(stop, this.settings.timeoutMs);
    let billed = false;
    try {
      const pictures = [await toJpeg(input.snapshotPng, 320, 75), ...(input.inkPng ? [await toJpeg(input.inkPng, 512, 75)] : [])];
      billed = !ac.signal.aborted;
      const res = await this.lookCall(
        {
          model: this.settings.model,
          max_tokens: 140,
          system: [{ type: "text", text: LOOK_SYSTEM, ...(this.settings.cacheSystem ? { cache_control: { type: "ephemeral" as const } } : {}) }],
          thinking: { type: "disabled" },
          output_config: { effort: "low" },
          messages: [{ role: "user", content: [...pictures.map((x) => ({ type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data: x.toString("base64") } })), { type: "text", text: lookText(input) }] }],
        },
        ac.signal,
      );
      billed = false;
      this.question("look", res.usage);
      const costAud = this.costAud(res.usage);
      try {
        return { ...readLook(res.content.map((b) => (b.type === "text" ? b.text : "")).join(""), input), costAud };
      } catch (e) {
        throw Object.assign(e as Error, { costAud });
      }
    } catch (e) {
      throw billed && ac.signal.aborted ? Object.assign(e as Error, { costAud: this.question("look") }) : e;
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", stop);
    }
  }

  /** Cache reads bill at 0.1x the input price and 5-minute cache writes at 1.25x (prompt caching docs). */
  costAud(usage: DirectorReply["usage"]): number {
    const p = this.settings.usdPerMTok;
    const read = usage.cache_read_input_tokens ?? 0;
    const write = usage.cache_creation_input_tokens ?? 0;
    return ((usage.input_tokens * p.input + read * p.input * 0.1 + write * p.input * 1.25 + usage.output_tokens * p.output) / 1e6) * this.settings.usdToAud;
  }

  async direct(input: DirectorInput): Promise<DirectorOutput> {
    const req = await directorRequest(input, this.settings);
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    input.signal?.addEventListener("abort", onAbort, { once: true });
    if (input.signal?.aborted) ac.abort();
    const timer = setTimeout(() => ac.abort(), this.settings.timeoutMs);
    let billed = false;
    try {
      if (ac.signal.aborted) throw Object.assign(new Error("director call aborted"), { name: "AbortError" });
      // each slot's prompt goes to the caller the moment the stream completes it
      let sent = 0;
      const from = input.from ?? 0;
      let amount: number | undefined;
      const { onPrompt, onAmount } = input;
      const onText = onPrompt
        ? (snap: string) => {
            if (amount === undefined) {
              const a = streamedAmount(snap);
              if (a === undefined && !/"prompt"/.test(snap)) return;
              amount = replyAmount(input, a);
              onAmount?.(amount);
            }
            const done = completedPrompts(snap);
            for (; sent < Math.min(done.length, input.n - from); sent++) if (done[sent]!.trim()) onPrompt(from + sent, finishPrompt(done[sent]!, this.settings, amount, onPicture(input), moved(input)));
          }
        : undefined;
      billed = true;
      const reply = await this.call(req, { signal: ac.signal, timeoutMs: this.settings.timeoutMs, ...(onText ? { onText } : {}) });
      billed = false;
      this.question("direct", reply.usage);
      const costAud = this.costAud(reply.usage);
      if (reply.stopReason === "max_tokens") throw Object.assign(new Error("director reply cut off at max_tokens"), { costAud });
      if (reply.stopReason === "refusal") throw Object.assign(new Error("director refused"), { costAud });
      const out = readReply(reply.text, input, this.settings);
      const usage: NonNullable<DirectorOutput["usage"]> = { inputTokens: reply.usage.input_tokens, outputTokens: reply.usage.output_tokens };
      if (reply.usage.cache_read_input_tokens) usage.cacheReadTokens = reply.usage.cache_read_input_tokens;
      if (reply.usage.cache_creation_input_tokens) usage.cacheWriteTokens = reply.usage.cache_creation_input_tokens;
      if (reply.firstTextMs !== undefined) usage.firstTextMs = reply.firstTextMs;
      return { ...out, costAud, usage };
    } catch (e) {
      const err = ac.signal.aborted && !input.signal?.aborted ? new Error(`director timed out after ${this.settings.timeoutMs} ms`, { cause: e }) : (e as Error);
      throw billed && ac.signal.aborted ? Object.assign(err, { costAud: this.question("direct") }) : err;
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
    }
  }
}
