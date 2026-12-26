// Deepgram's streaming speech API (/v1/listen), the pure parts: the address with every
// parameter LivePad uses, the messages that come back, and the keyterm limits.
// Checked against developers.deepgram.com on 2026-12-12 (listen-streaming reference, keyterm,
// configure, endpointing, utterance-end, redact-usage, model improvement partnership program).
import type { Word } from "../../../shared/src/protocol.js";
import { AUDIO_SAMPLE_RATE } from "../../../shared/src/protocol.js";

export interface ListenOptions {
  url: string;
  model: string;
  language: string;
  /** silence that ends an utterance (speech_final) */
  endpointMs: number;
  /** gap after the last final word that ends an utterance even in noise (UtteranceEnd; 1000 to 5000) */
  utteranceEndMs: number;
}

export function listenUrl(o: ListenOptions, keyterms: string[]): string {
  const u = new URL(o.url);
  const q = u.searchParams;
  q.set("model", o.model);
  q.set("language", o.language);
  q.set("encoding", "linear16");
  q.set("sample_rate", String(AUDIO_SAMPLE_RATE));
  q.set("channels", "1");
  q.set("interim_results", "true");
  // punctuate, not smart_format: smart formatting holds a final back for up to 3 s of silence
  // when it ends on a number, and rewrites the words the pen is matched to
  q.set("punctuate", "true");
  q.set("endpointing", String(o.endpointMs));
  q.set("utterance_end_ms", String(o.utteranceEndMs));
  // keeps user audio out of Deepgram's training data; per request, so it is on every one
  q.set("mip_opt_out", "true");
  // keyterms are his project's names: Deepgram's usage record shows [REDACTED] instead
  q.set("redact_usage", "true");
  for (const t of keyterms) q.append("keyterm", t);
  return u.toString();
}

export type DeepgramMessage =
  | { kind: "results"; startMs: number; endMs: number; isFinal: boolean; speechFinal: boolean; fromFinalize: boolean; words: Word[] }
  | { kind: "utteranceEnd" }
  | { kind: "metadata" }
  | { kind: "configured" }
  | { kind: "configureFailed"; code: string }
  | { kind: "error"; text: string };

interface RawWord {
  word?: unknown;
  punctuated_word?: unknown;
  start?: unknown;
  end?: unknown;
}

const ms = (s: number) => Math.round(s * 1000);

/** One text message from Deepgram; null for junk and for messages LivePad does not use. */
export function parseDeepgram(text: string): DeepgramMessage | null {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof m !== "object" || m === null) return null;
  switch (m.type) {
    case "Results": {
      const alt = (m.channel as { alternatives?: { words?: unknown }[] } | undefined)?.alternatives?.[0];
      if (typeof m.start !== "number" || typeof m.duration !== "number" || !alt) return null;
      const words: Word[] = [];
      for (const w of (Array.isArray(alt.words) ? alt.words : []) as RawWord[]) {
        const said = typeof w.punctuated_word === "string" ? w.punctuated_word : w.word;
        if (typeof said !== "string" || !said || typeof w.start !== "number" || typeof w.end !== "number") continue;
        words.push({ w: said, t0: ms(w.start), t1: ms(w.end) });
      }
      return {
        kind: "results",
        startMs: ms(m.start),
        endMs: ms(m.start + m.duration),
        isFinal: m.is_final === true,
        speechFinal: m.speech_final === true,
        fromFinalize: m.from_finalize === true,
        words,
      };
    }
    case "UtteranceEnd":
      return { kind: "utteranceEnd" };
    case "Metadata":
      return { kind: "metadata" };
    case "ConfigureSuccess":
      return { kind: "configured" };
    case "ConfigureFailure":
      return { kind: "configureFailed", code: String(m.code ?? "unknown") };
    case "Error":
      return { kind: "error", text: String(m.description ?? m.message ?? "unknown") };
    default:
      return null;
  }
}

/** Deepgram takes 500 tokens of keyterms, about 100 terms; its tokeniser is not published, so stay under. */
export const MAX_KEYTERMS = 100;
export const KEYTERM_TOKENS = 400;

/** A high guess at a term's tokens: one per three letters of each word. */
export function keytermTokens(term: string): number {
  return term.split(/\s+/).reduce((a, w) => a + Math.max(1, Math.ceil(w.length / 3)), 0);
}

/** Plain terms only (a comma, semicolon or weight makes Deepgram boost nothing), no repeats, first ones kept. */
export function limitKeyterms(terms: string[], maxTokens = KEYTERM_TOKENS): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let tokens = 0;
  for (const raw of terms) {
    const t = raw.replace(/[,;:\s]+/g, " ").trim();
    if (!t || seen.has(t.toLowerCase())) continue;
    const n = keytermTokens(t);
    if (tokens + n > maxTokens || out.length >= MAX_KEYTERMS) break;
    seen.add(t.toLowerCase());
    tokens += n;
    out.push(t);
  }
  return out;
}
