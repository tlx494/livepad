// Speech cleanup eval (round 3 C), opt-in and paid (a few cents of Claude Haiku):
//   LIVEPAD_CLEANUP_EVAL=1 LIVEPAD_EVAL_DIR=<folder> npx vitest run test/speech-eval
// 1. Each phrase is spoken by `say -v Karen` into a file (never played), converted to 16 kHz
//    WAV and fed at real-time pace to the Apple sidecar (the configured engine, glossary fix on).
//    The finals are cached in <dir>/stt-finals.json, so later runs only repeat step 2.
// 2. The finals go through the real cleaner with Claude Haiku, one session per phrase, in
//    order, as the engine does. Also once with the script text as a perfect transcript.
// Results: <dir>/cleanup-eval.json and a table on stdout.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Segment } from "../../../shared/src/protocol.js";
import { namesFor } from "../../src/names/store.js";
import { HaikuCleanup, loadCleanupSettings } from "../../src/providers/cleanup-haiku.js";
import { AppleStt } from "../../src/providers/stt-apple.js";
import type { SttSegment } from "../../src/providers/types.js";
import { SessionStore } from "../../src/session/store.js";
import { CLEANER_DEFAULTS, TranscriptCleaner, type CleanOutcome } from "../../src/speech/cleaner.js";
import { tempDir } from "../tmp.js";
import { HEARD, norm, PHRASES, type Phrase } from "./phrases.js";

const on = process.env.LIVEPAD_CLEANUP_EVAL === "1";
const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..");
const bin = join(repo, "stt", "apple", ".build", "release", "livepad-stt");
const dir = process.env.LIVEPAD_EVAL_DIR ?? tempDir("livepad-cleanup-eval-");
const configDir = process.env.LIVEPAD_CONFIG_DIR ?? join(process.env.HOME ?? "", ".config", "livepad");

interface Recorded {
  id: string;
  audioMs: number;
  finals: SttSegment[];
}

function wav(p: Phrase): { pcm: Int16Array; ms: number } {
  const aiff = join(dir, `${p.id}.aiff`);
  const out = join(dir, `${p.id}.wav`);
  if (!existsSync(out)) {
    execFileSync("say", ["-v", "Karen", "-o", aiff, p.text]);
    execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", aiff, out]);
  }
  const b = readFileSync(out);
  const data = b.indexOf("data");
  const pcm = new Int16Array(b.buffer.slice(b.byteOffset + data + 8));
  return { pcm, ms: (pcm.length / 16000) * 1000 };
}

async function recognise(p: Phrase): Promise<Recorded> {
  const { pcm, ms } = wav(p);
  const hints = namesFor({ dataDir: join(dir, "data"), stt: { glossaryDir: join(repo, "server", "glossary") } }).hints(p.project);
  const stt = new AppleStt({ command: [bin], locale: "en-AU", module: "speech", endpointMs: 0, log: () => {} });
  const finals: SttSegment[] = [];
  const s = stt.start({ onPartial: () => {}, onFinal: (f) => finals.push(f) }, { hints });
  for (let i = 0; i < pcm.length; i += 1600) {
    s.write(pcm.subarray(i, i + 1600));
    await new Promise((r) => setTimeout(r, 100));
  }
  s.write(new Int16Array(24000)); // 1.5 s of silence ends the utterance
  await new Promise((r) => setTimeout(r, 1500));
  await s.end();
  return { id: p.id, audioMs: ms, finals };
}

interface Row {
  id: string;
  kind: Phrase["kind"];
  want: string;
  raw: string;
  cleaned: string;
  correct: boolean;
  /** recorded run only: right for what the engine heard (HEARD) */
  cleanupRight?: boolean;
  changed: boolean;
  outcomes: CleanOutcome[];
}

const pct = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))]! : NaN;
};

async function cleanRun(label: string, inputs: { p: Phrase; finals: Segment[] }[], prefilter = true) {
  const model = new HaikuCleanup(loadCleanupSettings(configDir));
  const rows: Row[] = [];
  const store = new SessionStore(join(dir, `sessions-${label}-${Date.now()}`));
  const names = namesFor({ dataDir: join(dir, "data"), stt: { glossaryDir: join(repo, "server", "glossary") } });
  const cleaner = new TranscriptCleaner(model, {
    ...CLEANER_DEFAULTS,
    prefilter,
    enabled: () => true,
    context: (project) => ({ terms: names.hints(project), names: names.list(project).map((n) => (n.looks ? { name: n.name, looks: n.looks } : { name: n.name })) }),
  });
  for (const { p, finals } of inputs) {
    const s = store.create({ title: p.id, project: p.project });
    const outcomes: CleanOutcome[] = [];
    for (const f of finals) {
      s.record({ v: 1, type: "transcript.final", segment: f });
      outcomes.push(await cleaner.clean(s, f));
    }
    const raw = finals.map((f) => f.text).join(" ");
    const cleaned = s.state.segments.map((x) => x.text).filter(Boolean).join(" ");
    const heard = HEARD[p.id];
    const cleanupRight = heard && norm(heard.raw) === norm(raw) ? heard.want.some((w) => norm(w) === norm(cleaned)) : undefined;
    rows.push({ id: p.id, kind: p.kind, want: p.want, raw, cleaned, correct: norm(cleaned) === norm(p.want), ...(cleanupRight !== undefined ? { cleanupRight } : {}), changed: norm(cleaned) !== norm(raw), outcomes });
  }
  const all = rows.flatMap((r) => r.outcomes);
  const answered = all.filter((o) => o.status === "cleaned" || o.status === "unchanged");
  const ms = answered.map((o) => o.ms);
  // added latency per final line: 0 for lines the prefilter passed, the timeout for no answer
  const perLine = all.map((o) => (o.status === "plain" ? 0 : o.ms));
  return {
    rows,
    correct: rows.filter((r) => r.correct).length,
    cleanupRight: rows.filter((r) => r.cleanupRight).length,
    heardMatches: rows.filter((r) => r.cleanupRight !== undefined).length,
    plainLines: all.filter((o) => o.status === "plain").length,
    dropped: all.filter((o) => o.error && o.status === "unchanged").length,
    lineP50Ms: pct(perLine, 0.5),
    lineP95Ms: pct(perLine, 0.95),
    plainUnchanged: rows.filter((r) => r.kind === "plain" && !r.changed).length,
    plain: rows.filter((r) => r.kind === "plain").length,
    calls: all.length,
    timeouts: all.filter((o) => o.status === "timeout").length,
    failures: all.filter((o) => o.status === "failed").length,
    p50Ms: pct(ms, 0.5),
    p95Ms: pct(ms, 0.95),
    maxMs: Math.max(...ms),
    costAud: all.reduce((a, o) => a + o.costAud, 0),
  };
}

describe.skipIf(!on)("speech cleanup eval (live Claude Haiku)", () => {
  it("recorded phrases through the Apple engine, then cleanup", async () => {
    mkdirSync(dir, { recursive: true });
    const cache = join(dir, "stt-finals.json");
    let rec: Recorded[];
    if (existsSync(cache)) rec = JSON.parse(readFileSync(cache, "utf8")) as Recorded[];
    else {
      expect(existsSync(bin)).toBe(true);
      rec = [];
      for (const p of PHRASES) rec.push(await recognise(p));
      writeFileSync(cache, JSON.stringify(rec, null, 2));
    }
    const asSegments = (r: Recorded): Segment[] => r.finals.map((f) => ({ id: f.id, text: f.text, words: f.words, final: true, t0: f.words[0]?.t0 ?? 0, t1: f.words[f.words.length - 1]?.t1 ?? 0 }));
    const recorded = await cleanRun("recorded", PHRASES.map((p) => ({ p, finals: asSegments(rec.find((r) => r.id === p.id)!) })));
    const script = await cleanRun(
      "script",
      PHRASES.map((p) => {
        const words = p.text.split(" ").map((w, i) => ({ w, t0: i * 300, t1: i * 300 + 250 }));
        return { p, finals: [{ id: `seg_${p.id}`, text: p.text, words, final: true, t0: 0, t1: words[words.length - 1]!.t1 }] };
      }),
    );
    const scriptRaw = await cleanRun(
      "script-noprefilter",
      PHRASES.map((p) => {
        const words = p.text.split(" ").map((w, i) => ({ w, t0: i * 300, t1: i * 300 + 250 }));
        return { p, finals: [{ id: `seg_${p.id}`, text: p.text, words, final: true, t0: 0, t1: words[words.length - 1]!.t1 }] };
      }),
      false,
    );
    const audioMs = rec.reduce((a, r) => a + r.audioMs, 0);
    const sttExact = PHRASES.filter((p) => norm(rec.find((r) => r.id === p.id)!.finals.map((f) => f.text).join(" ")) === norm(p.text)).length;
    const summary = {
      phrases: PHRASES.length,
      audioSeconds: Math.round(audioMs / 100) / 10,
      sttExactOfScript: sttExact,
      finalsPerPhrase: rec.map((r) => r.finals.length),
      recorded: { ...recorded, rows: undefined, costPerHourAud: (recorded.costAud / audioMs) * 3600000 },
      script: { ...script, rows: undefined },
      scriptNoPrefilter: { ...scriptRaw, rows: undefined },
    };
    writeFileSync(join(dir, "cleanup-eval.json"), JSON.stringify({ summary, recorded: recorded.rows, script: script.rows, scriptNoPrefilter: scriptRaw.rows }, null, 2));
    for (const [label, run] of [["recorded", recorded], ["script", script], ["script-noprefilter", scriptRaw]] as const) {
      console.log(`\n== ${label}: ${run.correct}/${PHRASES.length} correct, plain unchanged ${run.plainUnchanged}/${run.plain}, p50 ${run.p50Ms} ms, p95 ${run.p95Ms} ms, timeouts ${run.timeouts}, A$${run.costAud.toFixed(4)}`);
      for (const r of run.rows) console.log(`${r.correct ? "ok  " : "MISS"} ${r.id} | raw: ${r.raw} | cleaned: ${r.cleaned} | want: ${r.want}`);
    }
    console.log(JSON.stringify(summary, null, 2));
  }, 600000);
});
