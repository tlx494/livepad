// node --test tools/test
import assert from "node:assert/strict";
import { test } from "node:test";
import { latency, penSpeechLags, quantile, transcriptPairs, wer } from "../session-report.mjs";

test("wer counts substitutions, insertions and deletions over normalised words", () => {
  assert.deepEqual(wer("Make the Reedmen taller.", "make the reed men taller"), { errors: 2, words: 4, wer: 0.5 });
  assert.equal(wer("a big toothy grin", "A big, toothy grin!").wer, 0);
});

test("transcript pairs: his edit is the reference, typed notes are left out", () => {
  const ev = [
    { type: "transcript.final", segment: { id: "s1", t0: 10, text: "make the reed mentor", words: [] } },
    { type: "transcript.final", segment: { id: "n1", t0: 20, text: "typed", src: "typed", words: [] } },
    { type: "transcript.final", segment: { id: "s2", t0: 30, text: "a big toothy grin", words: [] } },
    { type: "op", op: { type: "transcript.edit", segmentId: "s1", text: "make the Reedmen taller" } },
    { type: "transcript.final", segment: { id: "s1", t0: 10, text: "make the Reedmen taller", edited: true, words: [] } },
  ];
  assert.deepEqual(
    transcriptPairs(ev).map((p) => [p.id, p.recognised, p.reference, p.edited]),
    [
      ["s1", "make the reed mentor", "make the Reedmen taller", true],
      ["s2", "a big toothy grin", "a big toothy grin", false],
    ],
  );
});

test("pen-to-speech lag is first word start minus first pen point, from the newest intent versions", () => {
  const ev = [
    { type: "op", op: { type: "stroke.add", stroke: { id: "a", points: [{ t: 1000 }, { t: 1400 }] } } },
    { type: "transcript.final", segment: { id: "s1", t0: 1600, text: "this", words: [] } },
    { type: "intents", intents: [{ id: "i1", kind: "pen-only", strokeIds: ["a"], segmentIds: [] }] },
    { type: "intents", intents: [{ id: "i1", kind: "speech+pen", strokeIds: ["a"], segmentIds: ["s1"] }] },
  ];
  assert.deepEqual(penSpeechLags(ev), [{ intent: "i1", lagMs: 600, summary: undefined }]);
});

test("latency medians: pen lift counts only for rounds the pen fired", () => {
  const t = [
    { mode: "live", fast: true, penUpAt: 0, fireAt: 1000, firstOptionAt: 3000, allOptionsAt: 6000, gpuMs: [800], director: { ms: 3000 }, failed: 0 },
    { mode: "live", fast: false, penUpAt: 0, fireAt: 9000, firstOptionAt: 14000, allOptionsAt: 16000, gpuMs: [900], failed: 1 },
  ];
  const l = latency(t);
  assert.equal(l.live.rounds, 2);
  assert.equal(l.live.penToFirst, 3000);
  assert.equal(l.live.fireToFirst, 3500);
  assert.equal(l.live.failed, 1);
  assert.equal(quantile([1, 2, 3, 4], 0.5), 3);
});
