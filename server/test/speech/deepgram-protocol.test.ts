import { describe, expect, it } from "vitest";
import { keytermTokens, limitKeyterms, listenUrl, parseDeepgram } from "../../src/speech/deepgram-protocol.js";

const base = { url: "wss://api.deepgram.com/v1/listen", model: "nova-3", language: "en-AU", endpointMs: 300, utteranceEndMs: 1000 };

describe("listenUrl", () => {
  it("asks for Nova-3 en-AU streaming with interim results and one keyterm parameter per term", () => {
    const u = new URL(listenUrl(base, ["Meg Berry", "Reedmen"]));
    const q = u.searchParams;
    expect(u.origin + u.pathname).toBe("wss://api.deepgram.com/v1/listen");
    expect(Object.fromEntries([...q].filter(([k]) => k !== "keyterm"))).toEqual({
      model: "nova-3",
      language: "en-AU",
      encoding: "linear16",
      sample_rate: "16000",
      channels: "1",
      interim_results: "true",
      punctuate: "true",
      endpointing: "300",
      utterance_end_ms: "1000",
      mip_opt_out: "true",
      redact_usage: "true",
    });
    expect(q.getAll("keyterm")).toEqual(["Meg Berry", "Reedmen"]);
  });
  it("always opts out of model training and hides the names from the usage record", () => {
    for (const terms of [[], ["a"]]) {
      const q = new URL(listenUrl(base, terms)).searchParams;
      expect(q.get("mip_opt_out")).toBe("true");
      expect(q.get("redact_usage")).toBe("true");
    }
  });
});

describe("limitKeyterms", () => {
  it("cleans separators Deepgram would read as part of the term, and drops repeats", () => {
    expect(limitKeyterms(["Meg, Berry", "meg berry", " ", "Dr. Smith", "term:0.15"])).toEqual(["Meg Berry", "Dr. Smith", "term 0.15"]);
  });
  it("keeps the first terms within 100 terms and the token budget", () => {
    const many = Array.from({ length: 300 }, (_, i) => `t${i}`);
    expect(limitKeyterms(many)).toEqual(many.slice(0, 100));
    const long = Array.from({ length: 100 }, (_, i) => `extraordinarily lengthy phrase ${i}`);
    const kept = limitKeyterms(long);
    expect(kept.length).toBeLessThan(60);
    expect(kept.reduce((a, t) => a + keytermTokens(t), 0)).toBeLessThanOrEqual(400);
    expect(limitKeyterms(long, 50).length).toBeLessThan(kept.length);
  });
});

describe("parseDeepgram", () => {
  it("reads a result with word times in ms, punctuated words first", () => {
    const m = parseDeepgram(
      JSON.stringify({
        type: "Results",
        start: 1.5,
        duration: 1,
        is_final: true,
        speech_final: true,
        channel: { alternatives: [{ transcript: "Hello there.", words: [{ word: "hello", punctuated_word: "Hello", start: 1.6, end: 1.9 }, { word: "there", punctuated_word: "there.", start: 2, end: 2.4 }] }] },
      }),
    );
    expect(m).toEqual({
      kind: "results",
      startMs: 1500,
      endMs: 2500,
      isFinal: true,
      speechFinal: true,
      fromFinalize: false,
      words: [
        { w: "Hello", t0: 1600, t1: 1900 },
        { w: "there.", t0: 2000, t1: 2400 },
      ],
    });
  });
  it("reads the control answers and ignores the rest", () => {
    expect(parseDeepgram('{"type":"UtteranceEnd","last_word_end":2.4}')).toEqual({ kind: "utteranceEnd" });
    expect(parseDeepgram('{"type":"ConfigureSuccess","keyterms":["a"]}')).toEqual({ kind: "configured" });
    expect(parseDeepgram('{"type":"ConfigureFailure","code":"X","description":"d"}')).toEqual({ kind: "configureFailed", code: "X" });
    expect(parseDeepgram('{"type":"Metadata"}')).toEqual({ kind: "metadata" });
    expect(parseDeepgram('{"type":"Error","description":"bad"}')).toEqual({ kind: "error", text: "bad" });
    expect(parseDeepgram('{"type":"SpeechStarted"}')).toBeNull();
    expect(parseDeepgram("nope")).toBeNull();
    expect(parseDeepgram('{"type":"Results"}')).toBeNull();
  });
});
