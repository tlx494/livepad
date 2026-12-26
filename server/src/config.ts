// Every tunable constant of the server in one place. Tests pass their own
// overrides; nothing else in the server hard-codes these numbers.
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// dist/main.js and src/config.ts are both one level below server/.
const repoRoot = resolve(here, "..", "..");

export interface FusionConfig {
  /** a stroke joins the open group if pen-down comes this soon after the previous pen-up... */
  groupGapMs: number;
  /** ...and its box is within max(groupNearMinUnits, groupNearDiagFrac x group diagonal) */
  groupNearMinUnits: number;
  groupNearDiagFrac: number;
  /** split a final segment into utterances at word gaps of at least this */
  utterancePauseMs: number;
  /** speech may start up to this long before a group starts (pen usually leads) */
  speechBeforePenMs: number;
  /** speech may start up to this long after a group ends (Oviatt: 100% within 4 s) */
  speechAfterPenMs: number;
  /** while a lasso is active and this long after it closes, speech binds to it first */
  examineBindMs: number;
  /** leftover speech applies to the last lasso if it closed within this long */
  examineLeftoverMs: number;
  /** an intent settles when nothing new has bound to it for this long */
  settleMs: number;
  deicticWords: string[];
  /** cap on intents sent to the director (newest kept) */
  maxIntents: number;
}

export interface SchedulerConfig {
  minIntervalMs: number;
  penIdleMs: number;
  /** fire anyway once the page has been dirty this long, even while he keeps drawing */
  maxWaitMs: number;
  /** after an Examine lasso, wait this long for the words about it before firing */
  lassoWaitMs: number;
  /** pen idle waits this long after the latest partial transcript for the utterance to end */
  speechHoldMs: number;
  /** a round starts this long after he let go of a slider, so moving two makes one round */
  steerIdleMs?: number;
  /** a change below this many new points (and no words, erase, pick, lasso) is trivial */
  trivialPoints: number;
}

export interface Prices {
  /** AUD per director call, by provider name */
  director: Record<string, number>;
  /** AUD per image, by provider name and mode */
  imageGen: Record<string, { live: number; refine: number; inpaint: number }>;
}

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  configDir: string;
  webDist: string;
  snapshotLongSide: number;
  /** generated image long side in px, by mode (rounded to a multiple of 16) */
  genLongSide: { live: number; refine: number; inpaint: number };
  optionsPerRound: { live: number; refine: number; inpaint: number };
  fusion: FusionConfig;
  scheduler: SchedulerConfig;
  prices: Prices;
  caps: { sessionAud: number; dayAud: number };
  stubDelayMs: number;
  mcp: {
    waitProgressMs: number;
    waitCapMs: number;
    waitDefaultMs: number;
    maxImages: number;
  };
  /** run `caffeinate -i` while a client is connected (macOS) */
  caffeinate: boolean;
  /** round 7: a page of a set is written down as feedback after this long with nothing new on it */
  reviewPauseMs: number;
  /** convert each finished mic run's WAV to AAC with afconvert (macOS); audio older than 30 days goes on start */
  audioAac: boolean;
  /**
   * say on the local network that this computer is here (Bonjour); main.ts only; never for a debug server and one
   * only this computer can reach. "pair" (the desktop app): from the first pairing on, because macOS asks then.
   */
  announce: "start" | "pair" | "never";
  /** enables loopback-only /api/debug/* routes used by the e2e check */
  debugRoutes: boolean;
  /** cleanup: "haiku" or "none" (round 3 C speech cleanup; defaults to haiku when the director is haiku) */
  providers: { director: string; imageGen: string; stt: string; cleanup: string };
  /** director model settings (Claude Haiku; key in configDir/anthropic.env) and what it is shown */
  director: {
    model: string;
    effort: "low" | "medium" | "high";
    maxTokens: number;
    timeoutMs: number;
    /** crop the newest intent for the director when its box covers less than this share of the page */
    cropCoverMax: number;
    cropLongSide: number;
  };
  /** live loop tunables (builder B, round 2) */
  live: {
    /** slot 0 of the first round on a page goes out at once with a generic prompt */
    firstFast: boolean;
    /** round 5 G: option 0 from a quick look at the page instead of a stock sentence */
    firstLook: boolean;
    /** option 0 goes out without the look when it has not answered by then */
    lookMs: number;
    /** the look is asked for this long after the pen lifts, ahead of the round (0 = only when it starts) */
    glanceMs: number;
    /** the mood is read this long after a change that no round follows */
    readIdleMs: number;
    /** read the director as a stream and send each slot as its prompt completes */
    streamSlots: boolean;
    /** send the director's slots as one batched GPU job */
    batchSlots: boolean;
    /** inpaint option 0 from the words about the lasso, sent before the director answers */
    inpaintFast: boolean;
  };
  /** names (builder B, round 2): reference pictures of names said in a round */
  names: {
    /** at most this many name pictures per round */
    maxRefs: number;
    /**
     * which options get them: the last only (default: a picture pulls every option that gets it to
     * the picture's layout, r2b namepic sheets), every option but slot 0, or all
     */
    refSlots: "last" | "all-but-0" | "all";
  };
  /** live GPU spend is drained from the provider's warm-time meter this often while the worker is not cold */
  gpuAccrueMs: number;
  /** speech-to-text: the Apple sidecar (stt/apple), per-project glossaries, and Deepgram (speech/deepgram.ts) */
  stt: {
    binary: string;
    /** the binary was named with LIVEPAD_STT_BIN: look nowhere else */
    binaryNamed?: boolean;
    locale: string;
    module: "speech" | "dictation";
    endpointMs: number;
    glossaryDir: string;
    /** key in configDir/deepgram.env; audPerHour is the list price with keyterms, for the budget */
    deepgram: { url: string; model: string; language: string; endpointMs: number; utteranceEndMs: number; audPerHour: number };
    /** what the Deepgram account started with (US$200 free credit), in AUD, for the usage forecast */
    deepgramCreditAud: number;
  };
}

function announceWhen(env: NodeJS.ProcessEnv): Config["announce"] {
  const how = env.LIVEPAD_ANNOUNCE;
  if (how && how !== "pair") return how === "1" ? "start" : "never";
  if (env.LIVEPAD_DEBUG === "1" || /^(127\.|localhost$)/.test(env.LIVEPAD_HOST ?? "")) return "never";
  return how === "pair" ? "pair" : "start";
}

/** `platform` is overridable for tests: the server runs on macOS, Linux and Windows. */
export function defaultConfig(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Config {
  return {
    port: Number(env.LIVEPAD_PORT ?? 7777),
    host: env.LIVEPAD_HOST ?? "0.0.0.0",
    dataDir: env.LIVEPAD_DATA_DIR ?? join(repoRoot, "data"),
    configDir: env.LIVEPAD_CONFIG_DIR ?? join(homedir(), ".config", "livepad"),
    webDist: env.LIVEPAD_WEB_DIST ?? join(repoRoot, "web", "dist"),
    snapshotLongSide: 1092,
    genLongSide: { live: 768, refine: 1536, inpaint: 1536 },
    optionsPerRound: { live: 3, refine: 1, inpaint: 2 },
    // Fusion windows from docs/research-voice-timing.md (Oviatt et al.); tune to his own lags later.
    fusion: {
      groupGapMs: 1000,
      groupNearMinUnits: 40,
      groupNearDiagFrac: 0.5,
      utterancePauseMs: 700,
      speechBeforePenMs: 1000,
      speechAfterPenMs: 4000,
      examineBindMs: 4000,
      examineLeftoverMs: 10000,
      settleMs: 4000,
      deicticWords: ["this", "that", "these", "those", "here", "there"],
      maxIntents: 12,
    },
    scheduler: { minIntervalMs: 4000, penIdleMs: 1000, maxWaitMs: 8000, lassoWaitMs: 4000, speechHoldMs: 1500, steerIdleMs: 350, trivialPoints: 6 },
    prices: {
      director: { stub: 0 },
      imageGen: { stub: { live: 0, refine: 0, inpaint: 0 } },
    },
    caps: { sessionAud: Number(env.LIVEPAD_CAP_SESSION_AUD ?? 3), dayAud: Number(env.LIVEPAD_CAP_DAY_AUD ?? 8) },
    stubDelayMs: 1000,
    mcp: { waitProgressMs: 30000, waitCapMs: 20 * 60000, waitDefaultMs: 10 * 60000, maxImages: 3 },
    debugRoutes: env.LIVEPAD_DEBUG === "1",
    announce: announceWhen(env),
    caffeinate: platform === "darwin" && env.LIVEPAD_CAFFEINATE !== "0",
    reviewPauseMs: 4000,
    audioAac: platform === "darwin" && env.LIVEPAD_AUDIO_AAC !== "0",
    // stt: "auto" (Deepgram while configDir/deepgram.env holds a working key, else the Apple sidecar), "apple"
    // (the Apple sidecar first; Deepgram only when it is not built or fails), "none" or "stub".
    // imageGen: "runpod", the endpoint in gpu/deployed.json, key in configDir/runpod.env; director: "haiku", key in
    // configDir/anthropic.env. Both are the default: a missing key means no pictures, never a stub (providers/select.ts).
    // "stub" only by name (LIVEPAD_IMAGEGEN=stub, LIVEPAD_DIRECTOR=stub), for tests.
    // cleanup: "haiku" cleans each spoken line with Claude Haiku; "none" turns it off (and so does a stub director).
    providers: {
      director: env.LIVEPAD_DIRECTOR ?? "haiku",
      imageGen: env.LIVEPAD_IMAGEGEN ?? "runpod",
      stt: env.LIVEPAD_STT ?? "auto",
      cleanup: env.LIVEPAD_CLEANUP ?? (env.LIVEPAD_DIRECTOR === "stub" ? "none" : "haiku"),
    },
    director: { model: env.LIVEPAD_DIRECTOR_MODEL ?? "claude-haiku-5-5", effort: "low", maxTokens: 1500, timeoutMs: 6000, cropCoverMax: env.LIVEPAD_DIRECTOR_CROP === "0" ? 0 : 0.15, cropLongSide: 512 },
    gpuAccrueMs: 15000,
    // Measured in docs/reports/round2-b.md (section 2); the env switches exist for those A/B runs.
    names: { maxRefs: env.LIVEPAD_NAME_REFS === undefined ? 2 : Number(env.LIVEPAD_NAME_REFS), refSlots: env.LIVEPAD_NAME_REF_SLOTS === "all" ? "all" : env.LIVEPAD_NAME_REF_SLOTS === "all-but-0" ? "all-but-0" : "last" },
    live: {
      firstFast: env.LIVEPAD_FIRST_FAST !== "0",
      firstLook: env.LIVEPAD_FIRST_LOOK !== "0",
      lookMs: 1800,
      glanceMs: env.LIVEPAD_GLANCE_MS === undefined ? 300 : Number(env.LIVEPAD_GLANCE_MS),
      readIdleMs: 2500,
      streamSlots: env.LIVEPAD_STREAM_SLOTS !== "0",
      batchSlots: env.LIVEPAD_BATCH_SLOTS === "1", inpaintFast: env.LIVEPAD_INPAINT_FAST !== "0",
    },
    // Engine and settings chosen by the benchmark in docs/reports/builder-d.md.
    stt: {
      binary: env.LIVEPAD_STT_BIN ?? join(repoRoot, "stt", "apple", ".build", "release", "livepad-stt"),
      binaryNamed: env.LIVEPAD_STT_BIN !== undefined,
      locale: "en-AU",
      // SpeechTranscriber with its own endpointing won on WER and lag; it ignores contextual
      // strings, so names are fixed by the glossary correction in stt-glossary.ts.
      module: "speech",
      endpointMs: 0,
      glossaryDir: join(repoRoot, "server", "glossary"),
      // Nova-3 streaming US$0.0048/min + keyterms US$0.0013/min (deepgram.com/pricing, 2026-12-12) at 1 USD = A$1.52.
      // 300 ms and 1000 ms are what Claude Code's dictation sent (docs/research-stt-2.md).
      deepgram: {
        url: env.LIVEPAD_DEEPGRAM_URL ?? "wss://api.deepgram.com/v1/listen",
        model: "nova-3",
        language: "en-AU",
        endpointMs: 300,
        utteranceEndMs: 1000,
        audPerHour: 0.0061 * 60 * 1.52,
      },
      deepgramCreditAud: Number(env.LIVEPAD_DEEPGRAM_CREDIT_AUD) || 200 * 1.52,
    },
  };
}
