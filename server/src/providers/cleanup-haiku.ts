// Speech cleanup on Claude Haiku (round 3 C): one small call per final segment.
// Thinking off, effort low, a small JSON answer (the cleaned text of changed lines), the instructions and
// the project's names in a cached system block, a hard timeout set by the caller.
// The call sits behind `CleanupCall` so tests and the eval can stub or record it.
import { readJson } from "./json.js";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod/v4";
import { promptText, type CleanupRequest, type LineChange } from "../speech/cleanup.js";
import { HAIKU_DEFAULTS, loadHaikuSettings } from "./director-haiku.js";

export const CleanupJson = z.object({
  changes: z.array(z.object({ line: z.string(), text: z.string() })),
});

export interface CleanupReply {
  changes: LineChange[];
  costAud: number;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number };
}

/** What the cleaner needs from a model. */
export interface CleanupModel {
  readonly name: string;
  clean(req: CleanupRequest, signal: AbortSignal): Promise<CleanupReply>;
}

export const CLEANUP_SYSTEM = `You clean up live speech-to-text from one person who sketches and talks about the picture. You get labelled lines (L1, L2...). For each line that needs cleaning you return its cleaned text; lines that need nothing you leave out. Most lines need nothing.

Clean only these:
1. Filler: um, uh, er, ah, hmm, and "like", "you know", "I mean", "sort of", "kind of" where they carry no meaning.
2. Stutters and repeats: "the the dog" becomes "the dog".
3. Self-corrections: he says something, then a cue such as "sorry", "no", "I mean", "actually", "wait", "no wait", "or rather", "scratch that", then what he meant. Replace the part he took back with what he meant and drop the cue; keep the words around it so the line reads as he meant it the first time.
4. False starts: a phrase abandoned and restarted ("make the, the sky darker" becomes "make the sky darker").
5. Misheard project names and terms: replace words that sound like a project term with its exact spelling ("reed men" becomes "Reedmen"), only when the sound is close.

Never add a word he did not say, never rephrase, never fix grammar, never reorder. Every word you keep stays in its own line; do not move words between lines. A correction may start in an earlier line and finish in the new one: then return both lines. If the new line ends on a cue and what he meant has not come yet, leave that part as it is; the next line will finish it. Earlier lines are shown as he said them, even if they were cleaned before. A cue word that takes nothing back stays: "no shadows", "actually it looks fine", "sorry, can you make it bigger" need no change. When unsure, change nothing.

Examples:
L1: Make it red, no, blue.
{"changes":[{"line":"L1","text":"Make it blue."}]}

L1: Move the navbar to the left, sorry, to the right.
{"changes":[{"line":"L1","text":"Move the navbar to the right."}]}

L1: Put the Gardener, no wait, the Paper Queen on the bench.
{"changes":[{"line":"L1","text":"Put the Paper Queen on the bench."}]}

L1: Make the sky orange.
L2: I mean purple.
{"changes":[{"line":"L1","text":"Make the sky"},{"line":"L2","text":"purple."}]}

L1: Put the Gardener, no wait?
L2: The Paper Queen on the bench.
{"changes":[{"line":"L1","text":"Put"},{"line":"L2","text":"The Paper Queen on the bench."}]}

L1: Ableton Live,
L2: sorry, Ableton Link
{"changes":[{"line":"L1","text":""},{"line":"L2","text":"Ableton Link"}]}

L1: Sorry, can you make it bigger?
{"changes":[]}

Answer with the JSON object only: {"changes":[{"line":"L2","text":"..."}]}, or {"changes":[]}.`;

/** The project block of the system prompt: names and terms, spelled right. */
export function projectBlock(req: Pick<CleanupRequest, "terms" | "names" | "project">): string {
  const lines = [`Project: ${req.project ?? "none"}`];
  if (req.terms.length) lines.push(`Project terms, spelled right: ${req.terms.join(", ")}`);
  const looks = (req.names ?? []).filter((n) => n.looks);
  if (looks.length) lines.push(`Names in this project: ${looks.map((n) => `${n.name} (${n.looks})`).join("; ")}`);
  return lines.join("\n");
}

export interface HaikuCleanupSettings {
  apiKey: string;
  model: string;
  maxTokens: number;
  usdPerMTok: { input: number; output: number };
  usdToAud: number;
}

export function loadCleanupSettings(configDir: string, over: Partial<HaikuCleanupSettings> = {}): HaikuCleanupSettings {
  const h = loadHaikuSettings(configDir);
  return { apiKey: h.apiKey, model: HAIKU_DEFAULTS.model, maxTokens: 400, usdPerMTok: h.usdPerMTok, usdToAud: h.usdToAud, ...over };
}

export type CleanupRequestBody = Anthropic.MessageCreateParamsNonStreaming;
export type CleanupCall = (body: CleanupRequestBody, signal: AbortSignal) => Promise<Anthropic.Message>;

export function anthropicCleanupCall(apiKey: string): CleanupCall {
  // no retries: the cleaner gives up after 1.5 s and the raw final stands
  const client = new Anthropic({ apiKey, maxRetries: 0 });
  return (body, signal) => client.messages.create(body, { signal });
}

export function cleanupBody(req: CleanupRequest, s: Pick<HaikuCleanupSettings, "model" | "maxTokens">): CleanupRequestBody {
  return {
    model: s.model,
    max_tokens: s.maxTokens,
    // the instructions never change and the project block rarely does: both are cached
    system: [
      { type: "text", text: CLEANUP_SYSTEM },
      { type: "text", text: projectBlock(req), cache_control: { type: "ephemeral" } },
    ],
    messages: [{ role: "user", content: promptText(req) }],
    thinking: { type: "disabled" },
    // plain JSON, not a schema-constrained format: measured about 150 ms quicker per call (round 3 C)
    output_config: { effort: "low" },
  };
}

export class HaikuCleanup implements CleanupModel {
  readonly name = "haiku";
  constructor(
    private s: HaikuCleanupSettings,
    private call: CleanupCall = anthropicCleanupCall(s.apiKey),
  ) {}

  /** Cache reads bill at 0.1x the input price and 5-minute cache writes at 1.25x. */
  costAud(u: Anthropic.Usage): number {
    const p = this.s.usdPerMTok;
    const read = u.cache_read_input_tokens ?? 0;
    const write = u.cache_creation_input_tokens ?? 0;
    const usd = (u.input_tokens * p.input + read * p.input * 0.1 + write * p.input * 1.25 + u.output_tokens * p.output) / 1e6;
    return usd * this.s.usdToAud;
  }

  async clean(req: CleanupRequest, signal: AbortSignal): Promise<CleanupReply> {
    const res = await this.call(cleanupBody(req, this.s), signal);
    const costAud = this.costAud(res.usage);
    const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    if (res.stop_reason !== "end_turn") throw Object.assign(new Error(`cleanup stopped: ${res.stop_reason}`), { costAud });
    const parsed = CleanupJson.safeParse(readJson(text));
    if (!parsed.success) throw Object.assign(new Error(`cleanup reply is not the JSON asked for (stop ${res.stop_reason}): ${text.slice(0, 300)}`), { costAud });
    const u = res.usage;
    return {
      changes: parsed.data.changes,
      costAud,
      usage: {
        inputTokens: u.input_tokens,
        outputTokens: u.output_tokens,
        ...(u.cache_read_input_tokens ? { cacheReadTokens: u.cache_read_input_tokens } : {}),
        ...(u.cache_creation_input_tokens ? { cacheWriteTokens: u.cache_creation_input_tokens } : {}),
      },
    };
  }
}

export { readJson } from "./json.js";
