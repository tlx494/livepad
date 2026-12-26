// Wires each session to its live scheduler, round runner, budget and mic runs,
// and the image provider's GPU worker to every session: warm-up on the first
// pen or voice input with live on, `gpu` state messages, and warm-time spend
// (drained from the provider's meter while the worker is not cold, plus the
// idle tail when it goes cold) charged to the session that last used it.
// Round 2 (builder B): warm on open (the phone app joining or coming to the front, with live on,
// settings.warmOnOpen and at most MAX_UNFOLLOWED unused warm-ups a day), etaMs while warming
// from the last cold starts (gpu-stats.json), and the server settings each round reads.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_SETTINGS, MIC_IDLE_MS, type OpMessage, type Segment, type ServerMessage, type ServerSettings } from "../../../shared/src/protocol.js";
import type { Config } from "../config.js";
import { compressAudio } from "../audio/archive.js";
import { MicRun } from "../audio/mic.js";
import { newId } from "../ids.js";
import { namesFor } from "../names/store.js";
import type { GpuState, ImageGen, Stt } from "../providers/types.js";
import type { Session } from "../session/session.js";
import type { BudgetGuard } from "./budget.js";
import { GpuStats } from "./gpu-stats.js";
import { RoundRunner } from "./rounds.js";
import { LiveScheduler, type Change } from "./scheduler.js";
import type { CleanOutcome, TranscriptCleaner } from "../speech/cleaner.js";
import { speechContext } from "../speech/keyterms.js";
import { withoutHeard } from "../session/overlap.js";
import { withoutDoubled } from "../session/doubled.js";

export class LiveEngine {
  private schedulers = new Map<string, LiveScheduler>();
  private mics = new Map<string, MicRun>();
  private sessions = new Map<string, Session>();
  /** the session that last gave input: warm-time spend is charged to it */
  private active: Session | undefined;
  private accrueTimer: ReturnType<typeof setInterval> | undefined;
  private unsubGpu: (() => void) | undefined;
  private unsubSettings: (() => void) | undefined;
  /** cold starts and the warm-on-open count, kept across restarts */
  readonly stats: GpuStats;
  private settingsGet: () => ServerSettings = () => ({ ...DEFAULT_SETTINGS, penIdleMs: this.cfg.scheduler.penIdleMs, options: this.cfg.optionsPerRound.live as 2 | 3 | 4 });
  private warmingSince: number | undefined;
  private etaTimer: ReturnType<typeof setInterval> | undefined;
  /** a warm on open that no round has used yet */
  private speculative = false;
  private cleaner: TranscriptCleaner | undefined;
  private onCleaned: ((s: Session, seg: Segment, r: CleanOutcome) => void) | undefined;
  /** how often etaMs is refreshed while warming */
  etaEveryMs = 5000;

  /** whether a client has the design open (set by app.ts) */
  watched: (s: Session) => boolean = () => true;

  constructor(
    private cfg: Config,
    readonly runner: RoundRunner,
    private budget: BudgetGuard,
    private stt: Stt,
    private gpu?: ImageGen,
  ) {
    this.stats = new GpuStats(join(cfg.dataDir, "gpu-stats.json"));
    this.unsubGpu = gpu?.onState?.((st) => this.gpuState(st));
    if (gpu?.state && gpu.state !== "cold") this.startAccrual();
  }

  /** The server settings (builder A's ServerSettingsStore); each round reads them, so a change applies from the next round. */
  useSettings(get: () => ServerSettings, onChange?: (fn: (next: ServerSettings, prev: ServerSettings) => void) => () => void): void {
    this.settingsGet = get;
    this.runner.useSettings(get);
    // secondGpu: the endpoint's max workers follows the switch. Set at start only when on, so a
    // restart does not touch the endpoint (and its warm worker) for nothing.
    if (get().secondGpu) this.applyWorkers(true);
    this.unsubSettings?.();
    this.unsubSettings = onChange?.((next, prev) => {
      if (next.secondGpu !== prev.secondGpu) this.applyWorkers(next.secondGpu);
    });
  }

  private applyWorkers(two: boolean): void {
    this.gpu?.setWorkers?.(two ? 2 : 1).catch((e) => {
      const s = this.active ?? [...this.sessions.values()][0];
      if (s) this.runner.report(s, e);
      else console.error(e);
    });
  }

  get settings(): ServerSettings {
    return this.settingsGet();
  }

  private gpuState(st: GpuState): void {
    if (st === "warming") this.warmingSince = Date.now();
    else {
      if (st === "ready" && this.warmingSince !== undefined) this.stats.addColdStart(Date.now() - this.warmingSince);
      this.warmingSince = undefined;
      this.stopEta();
    }
    for (const s of this.sessions.values()) if (s.state.gpu !== st) s.record(this.gpuMsg(st));
    if (st === "warming") this.startEta();
    if (st === "cold" && this.speculative) {
      // a warm on open went cold with no round: it counts against today's allowance
      this.speculative = false;
      this.stats.addUnfollowed();
    }
    if (st === "cold") {
      this.stopAccrual();
      this.accrue(); // the idle tail, metered up to the moment the worker went cold
    } else this.startAccrual();
  }

  private gpuMsg(st: GpuState): ServerMessage {
    const eta = st === "warming" && this.warmingSince !== undefined ? this.stats.eta(Date.now() - this.warmingSince) : undefined;
    return eta === undefined ? { v: 1, type: "gpu", state: st } : { v: 1, type: "gpu", state: st, etaMs: eta };
  }

  /** While warming, send etaMs again every etaEveryMs (the countdown on the phone). */
  private startEta(): void {
    this.stopEta();
    if (this.warmingSince === undefined || !this.stats.coldStartsMs.length) return;
    this.etaTimer = setInterval(() => {
      if (this.warmingSince === undefined) return this.stopEta();
      const msg = this.gpuMsg("warming");
      for (const s of this.sessions.values()) s.record({ ...msg });
    }, this.etaEveryMs);
    this.etaTimer.unref?.();
  }

  private stopEta(): void {
    if (this.etaTimer) clearInterval(this.etaTimer);
    this.etaTimer = undefined;
  }

  /** A round (or a refine) used the worker: a pending warm on open was not wasted. */
  used(): void {
    this.speculative = false;
  }

  /**
   * The phone app joined or came to the front: warm the worker before the first stroke, if live
   * is on, the budget allows, settings.warmOnOpen is set and today has not had MAX_UNFOLLOWED
   * warm-ups that no round followed. The first-input warm-up stays as the fallback.
   */
  warmOnOpen(s: Session): boolean {
    if (!this.settings.warmOnOpen || !this.stats.speculativeAllowed()) return false;
    if (!this.gpu?.warm || !s.state.live || !this.budget.canSpend(s)) return false;
    if ((this.gpu.state ?? "cold") !== "cold") return false;
    this.speculative = true;
    this.input(s);
    return true;
  }

  private startAccrual(): void {
    if (this.accrueTimer || !this.gpu?.drainCostAud) return;
    this.accrueTimer = setInterval(() => this.accrue(), this.cfg.gpuAccrueMs);
    this.accrueTimer.unref?.();
  }

  private stopAccrual(): void {
    if (this.accrueTimer) clearInterval(this.accrueTimer);
    this.accrueTimer = undefined;
  }

  /** Move warm-time spend from the provider's meter to the active session's budget. */
  private accrue(): void {
    const s = this.active;
    if (!s || !this.gpu?.drainCostAud) return;
    const aud = this.gpu.drainCostAud();
    if (aud > 0) this.budget.charge(s, aud);
  }

  /** Pen or voice input: remember the session and wake the worker if it is cold. */
  private input(s: Session): void {
    this.active = s;
    if (!this.gpu?.warm || !s.state.live || !this.budget.canSpend(s)) return;
    if ((this.gpu.state ?? "cold") !== "cold") return;
    this.gpu.warm().catch((e) => this.runner.report(s, e));
    // providers that report state through onState have already broadcast "warming"
    if (!this.gpu.onState && s.state.gpu !== "warming") s.record(this.gpuMsg("warming"));
  }

  attach(s: Session): void {
    if (this.schedulers.has(s.id)) return;
    // penIdleMs comes from the settings, read again before each round
    const schedCfg = { ...this.cfg.scheduler, penIdleMs: this.settings.penIdleMs };
    const sched = new LiveScheduler(schedCfg, {
      canRun: () => this.runner.available && s.state.live && this.budget.canSpend(s),
      runRound: async () => {
        this.used();
        const pageId = s.state.currentPageId;
        const r = await this.runner.start(s);
        // the mood reading starts once the round has shown its first option: it never holds one up
        if (r) void this.runner.readMood(s, pageId);
        // the director may still be writing: pen-only changes wait for it, words do not
        return r ? { rest: r.directed } : undefined;
      },
      onError: (e) => this.runner.report(s, e),
    });
    this.schedulers.set(s.id, sched);
    this.sessions.set(s.id, s);
    this.budget.sync(s);
    const st = this.gpu?.state;
    if (st && s.state.gpu !== st) s.record(this.gpuMsg(st));
    s.on("client.join", (role: string) => {
      if (role === "phone") this.warmOnOpen(s);
    });
    s.on("presence", (_clientId: string, role: string, active: boolean) => {
      if (active && role === "phone") this.warmOnOpen(s);
    });
    s.on("change", (c: Change) => {
      schedCfg.penIdleMs = this.settings.penIdleMs;
      if (c.points || c.words) this.input(s);
      if (c.points || c.significant) this.glanceSoon(s);
      sched.change(c);
    });
    s.on("broadcast", (m: ServerMessage) => {
      if (m.type !== "op") return;
      const op = m.op as OpMessage;
      if (op.type === "page.select") this.runner.pageShown(s, op.pageId);
      if (op.type === "option.pick") this.runner.picked(s, op.pageId ?? s.state.currentPageId, op.optionId);
      // a transcript edit is words: it fires at once, like an utterance end (the interval only spaces pen-only rounds)
      // (not when nobody has the design open: a phone syncing a correction makes no pictures)
      if (op.type === "transcript.edit" && this.watched(s)) sched.change({ words: Math.max(1, op.text.split(/\s+/).filter(Boolean).length), utteranceEnded: true });
    });
    s.on("steer", (op: OpMessage) => this.steered(s, sched, op));
    s.on("change", () => this.readLater(s, sched));
    s.on("live", () => sched.poke());
    s.on("refine", (optionId: string) => {
      this.used();
      this.runner.refine(s, optionId).catch((e) => this.runner.report(s, e));
    });
    s.on("more", () => {
      this.used();
      this.runner.more(s).catch((e) => this.runner.report(s, e));
    });
    s.on("budget.extend", (aud: number) => {
      this.budget.extend(s, aud);
      sched.poke();
    });
    s.on("mic", (clientId: string, on: boolean) => {
      if (on) this.input(s);
      else void this.micEnd(s, clientId);
    });
  }

  /** He did something to the sliders (the session has applied and broadcast it already). */
  private steered(s: Session, sched: LiveScheduler, op: OpMessage): void {
    switch (op.type) {
      case "steer.custom":
        void this.runner.customSlider(s, op.pageId, op.id, op.text);
        return;
      case "steer.lock":
        return;
      case "steer.set":
      case "steer.reset":
      case "steer.use":
      case "steer.remove":
        if (this.runner.steerChanged(s, op) && op.pageId === s.state.currentPageId) sched.change({ steer: true });
        // one from the menu comes in at 50: look where the picture stands on it
        if (op.type === "steer.use") void this.runner.readMood(s, op.pageId, true);
    }
  }

  private glanceTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** The pen just lifted: if it stays up, the first look is asked for ahead of the round. */
  private glanceSoon(s: Session): void {
    clearTimeout(this.glanceTimers.get(s.id));
    if (!this.cfg.live.glanceMs || !s.state.live || this.gpu?.state === "cold") return;
    const t = setTimeout(() => {
      this.glanceTimers.delete(s.id);
      this.runner.glance(s).catch(() => {});
    }, this.cfg.live.glanceMs);
    t.unref?.();
    this.glanceTimers.set(s.id, t);
  }

  private readTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** The page changed and no round follows (a small change, or live is off): read the mood once things are quiet. */
  private readLater(s: Session, sched: LiveScheduler): void {
    if (s.state.pages.some((p) => p.review)) return; // pictures put up to be judged: nobody reads a mood off them
    clearTimeout(this.readTimers.get(s.id));
    const t = setTimeout(() => {
      this.readTimers.delete(s.id);
      if (sched.idle) void this.runner.readMood(s);
    }, this.cfg.live.readIdleMs);
    t.unref?.();
    this.readTimers.set(s.id, t);
  }

  scheduler(s: Session): LiveScheduler | undefined {
    return this.schedulers.get(s.id);
  }

  /** A transcript segment arrived (from STT, or injected for testing). */
  transcript(s: Session, seg: Segment, mic?: { clientId: string; role: string }): void {
    if (seg.text.trim()) this.touched(s);
    if (!seg.final) {
      if (s.state.segments.some((x) => x.id === seg.id && x.edited)) return;
      this.schedulers.get(s.id)?.speaking();
      s.record({ v: 1, type: "transcript.partial", segment: seg });
      return;
    }
    // edited words are frozen: a late recognition result for that segment is dropped
    if (s.state.segments.some((x) => x.id === seg.id && x.edited)) return;
    // words the phone transcribed itself while this computer was away are not said twice (round 4 U)
    seg = withoutHeard(seg, s.state.segments);
    if (mic) seg = this.once(s, seg, mic);
    s.record({ v: 1, type: "transcript.final", segment: seg });
    if (!seg.text) return;
    const change = { words: seg.words.length || 1, utteranceEnded: true } satisfies Change;
    // speech cleanup (round 3 C): the raw final shows at once; the round waits for the cleaned
    // text (at most the cleaner's timeout) so the director reads what he meant
    if (!this.cleaner?.active) return void s.emit("change", change);
    void this.cleaner.clean(s, seg).then((r) => {
      this.onCleaned?.(s, seg, r);
      s.emit("change", change);
    });
  }

  /** Finished lines of the last half minute as each mic gave them, by session (round 6). */
  private lines = new Map<string, { clientId: string; role: string; seg: Segment }[]>();

  /** One voice in two mics: the words stay once, and one mic goes off. The phone's, as it runs on a battery. */
  private once(s: Session, seg: Segment, mic: { clientId: string; role: string }): Segment {
    const recent = (this.lines.get(s.id) ?? []).filter((x) => x.seg.t1 > seg.t0 - 30_000);
    const others = recent.filter((x) => x.clientId !== mic.clientId);
    this.lines.set(s.id, [...recent, { ...mic, seg }]);
    const r = withoutDoubled(seg, others.map((x) => x.seg));
    if (r.sure) {
      const both = [mic, ...others].filter((x) => s.micOn.get(x.clientId) !== false);
      const off = both.find((x) => x.role === "phone") ?? mic;
      if (new Set(both.map((x) => x.clientId)).size > 1) s.emit("direct", off.clientId, { v: 1, type: "mic.off" } satisfies ServerMessage);
    }
    return r.segment;
  }

  /** Speech cleanup on each final (round 3 C). `onCleaned` sees every outcome (tests, timings). */
  useCleaner(cleaner: TranscriptCleaner | undefined, onCleaned?: (s: Session, seg: Segment, r: CleanOutcome) => void): void {
    this.cleaner = cleaner;
    this.onCleaned = onCleaned;
  }

  /**
   * Swap providers live (round 8 K): ends every active mic run cleanly, detaches the old GPU
   * state listener and warm-time meter, and binds the new providers without a restart.
   */
  async setProviders(next: { stt: Stt; imageGen: ImageGen; cleaner?: TranscriptCleaner }): Promise<void> {
    const runningMics = [...this.mics.values()];
    this.mics.clear();
    await Promise.allSettled(
      runningMics.map(async (run) => {
        await run.close();
        if (this.cfg.audioAac) await compressAudio(run.path);
      }),
    );

    this.unsubGpu?.();
    this.unsubGpu = undefined;
    this.stopEta();
    this.warmingSince = undefined;
    this.stopAccrual();
    this.accrue();
    this.gpu?.cancelAll?.();

    this.stt = next.stt;
    this.gpu = next.imageGen;
    this.cleaner = next.cleaner;
    this.unsubGpu = next.imageGen.onState?.((st) => this.gpuState(st));

    const st = next.imageGen.state;
    if (st) {
      if (st !== "cold") this.startAccrual();
      for (const s of this.sessions.values()) if (s.state.gpu !== st) s.record(this.gpuMsg(st));
    } else {
      // Stateless provider (e.g. public endpoint or NoImageGen): clear any stale "warming" state
      for (const s of this.sessions.values()) if (s.state.gpu === "warming") s.record({ v: 1, type: "gpu", state: "cold" });
    }
    if (this.settings.secondGpu && next.imageGen.setWorkers) this.applyWorkers(true);
  }

  micFrame(s: Session, clientId: string, bytes: Uint8Array, role = "web"): boolean {
    const key = `${s.id}/${clientId}`;
    let run = this.mics.get(key);
    // the last sound can arrive after "off"; a run begun by it would never end, and its speech-to-text with it
    if (!run && s.micOn.get(clientId) === false) return true;
    if (!run) {
      mkdirSync(join(s.dir, "audio"), { recursive: true });
      run = new MicRun(
        join(s.dir, "audio", `${newId("mic")}.wav`),
        this.stt,
        {
          partial: (seg) => this.transcript(s, seg),
          final: (seg) => this.transcript(s, seg, { clientId, role }),
          notice: (text) => s.record({ v: 1, type: "notice", level: "warn", text }),
          cost: (aud) => this.budget.charge(s, aud),
        },
        // `live`: names and the latest packet as they are when the engine asks again (round 4 V)
        { hints: namesFor(this.cfg).hints(s.state.project), live: () => speechContext(this.cfg, s) },
      );
      this.mics.set(key, run);
    }
    this.forgotten(s, clientId, role, run);
    return run.frame(bytes);
  }

  /** When each design last had words, a pen or a hand in it, on any screen. */
  private touchedAt = new Map<string, number>();

  touched(s: Session): void {
    this.touchedAt.set(s.id, Date.now());
  }

  /**
   * Round 8: speech is paid by the hour, so a mic nobody uses is asked to go off, and again each minute: the client
   * may have seen a hand that never reached this server. A phone's only when its sound is paid for too.
   */
  private forgotten(s: Session, clientId: string, role: string, run: MicRun): void {
    if (role === "phone" && this.stt.name !== "deepgram") return;
    const now = Date.now();
    if (now - Math.max(run.startedAt, this.touchedAt.get(s.id) ?? 0) <= MIC_IDLE_MS || now - run.askedAt < 60_000) return;
    run.askedAt = now;
    s.emit("direct", clientId, { v: 1, type: "mic.off", why: "idle" } satisfies ServerMessage);
  }

  async micEnd(s: Session, clientId: string): Promise<void> {
    const key = `${s.id}/${clientId}`;
    const run = this.mics.get(key);
    if (!run) return;
    this.mics.delete(key);
    await run.close();
    if (this.cfg.audioAac) await compressAudio(run.path);
  }

  stop(): void {
    for (const s of this.schedulers.values()) s.stop();
    for (const t of [...this.readTimers.values(), ...this.glanceTimers.values()]) clearTimeout(t);
    this.stopEta();
    this.unsubSettings?.();
    this.stopAccrual();
    this.accrue();
    this.unsubGpu?.();
  }
}
