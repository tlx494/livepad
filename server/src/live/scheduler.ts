// When to start a live generation round (docs/architecture.md, Live loop):
// dirty AND (pen idle >= penIdleMs OR an utterance just ended OR dirty for
// maxWaitMs while he keeps drawing) AND >= minIntervalMs since the last round
// started (pen-only rounds; words skip the interval); a fresh Examine lasso waits for words (up to lassoWaitMs); pen idle
// waits while he is mid-sentence (partials within speechHoldMs); one round at a time, no queue; trivial changes wait; nothing fires
// while blocked (live off, budget cap).
import type { SchedulerConfig } from "../config.js";

export interface Change {
  /** new stroke points */
  points?: number;
  /** new final words */
  words?: number;
  /** erase, lasso, taking a pick away, transcript edit: never trivial */
  significant?: boolean;
  /** he picked an option: nothing to draw until he adds something, or the options he chose from would be replaced by copies of one */
  picked?: boolean;
  /** a final transcript segment just arrived */
  utteranceEnded?: boolean;
  /** an Examine lasso closed: words about it usually follow, so wait for them (up to lassoWaitMs) */
  lasso?: boolean;
  /** he let go of a slider (round 5 G): fires after steerIdleMs, so two sliders in a row make one round; no interval */
  steer?: boolean;
}

export interface SchedulerDeps {
  canRun(): boolean;
  /**
   * Runs a round; resolves when it has shown its first option. It may resolve with `rest`, a promise
   * for the rest of the round (the director still writing): words may start the next round before
   * that settles (cancelling the rest), pen-only changes wait for it.
   */
  runRound(): Promise<void | { rest: Promise<unknown> }>;
  onError?(e: unknown): void;
}

export class LiveScheduler {
  inFlight = false;
  /** the previous round's director is still running (see runRound) */
  private restPending = false;
  private dirty = false;
  private dirtySince = Infinity;
  private points = 0;
  private words = 0;
  private significant = false;
  private utteranceDue = false;
  private lassoUntil = -Infinity;
  private steerDueAt: number | undefined;
  private speakingUntil = -Infinity;
  private lastPenAt = -Infinity;
  private lastStartAt = -Infinity;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private cfg: SchedulerConfig,
    private deps: SchedulerDeps,
  ) {}

  change(c: Change): void {
    if (c.picked) return;
    if (!this.dirty) this.dirtySince = Date.now();
    this.dirty = true;
    if (c.points) {
      this.points += c.points;
      this.lastPenAt = Date.now();
    }
    if (c.words) this.words += c.words;
    if (c.significant) this.significant = true;
    if (c.utteranceEnded) {
      this.utteranceDue = true;
      this.speakingUntil = -Infinity;
    }
    if (c.steer) {
      this.significant = true;
      this.steerDueAt = Date.now() + (this.cfg.steerIdleMs ?? 350);
    }
    if (c.lasso) this.lassoUntil = Date.now() + this.cfg.lassoWaitMs;
    this.evaluate();
  }

  /**
   * A partial transcript arrived: he is mid-sentence. Pen idle then waits for the
   * utterance to end (the final fires the round at once), for at most speechHoldMs
   * after the latest partial, so pen + speech make one round with the words in it.
   */
  speaking(): void {
    this.speakingUntil = Date.now() + this.cfg.speechHoldMs;
    if (this.dirty) this.evaluate();
  }

  /** Nothing waits for a round and none is running. */
  get idle(): boolean {
    return !this.inFlight && !this.restPending && (!this.dirty || this.trivial() || !this.deps.canRun());
  }

  /** Re-check (e.g. after live was switched on or the budget reset). */
  poke(): void {
    this.evaluate();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private trivial(): boolean {
    return !this.significant && this.words === 0 && this.points < this.cfg.trivialPoints;
  }

  private evaluate(): void {
    this.stop();
    if (this.inFlight || !this.dirty || this.trivial() || !this.deps.canRun()) return;
    const steer = this.steerDueAt;
    if (this.restPending && !this.utteranceDue && steer === undefined) return; // re-evaluated when the rest settles
    const now = Date.now();
    const penReady = this.utteranceDue ? now : Math.max(this.lastPenAt + this.cfg.penIdleMs, this.speakingUntil);
    let ready = Math.min(penReady, this.dirtySince + this.cfg.maxWaitMs);
    if (!this.utteranceDue) ready = Math.max(ready, this.lassoUntil);
    // Words (an utterance end, a transcript edit, a typed note) fire as soon as the round before
    // has shown its first option (runRound resolves then, which clears inFlight); the interval
    // only spaces pen-only rounds (architecture-review-2, decision 5).
    const at = steer !== undefined && !this.utteranceDue ? Math.max(steer, this.lastPenAt + this.cfg.penIdleMs) : this.utteranceDue ? ready : Math.max(ready, this.lastStartAt + this.cfg.minIntervalMs);
    if (at <= now) void this.fire();
    else this.timer = setTimeout(() => this.evaluate(), at - now);
  }

  private restOf: Promise<unknown> | undefined;

  private restDone(p: Promise<unknown>): void {
    if (this.restOf !== p) return; // a newer round's rest is the one that counts
    this.restPending = false;
    this.restOf = undefined;
    this.evaluate();
  }

  private async fire(): Promise<void> {
    this.inFlight = true;
    this.dirty = false;
    this.dirtySince = Infinity;
    this.points = 0;
    this.words = 0;
    this.significant = false;
    this.utteranceDue = false;
    this.lassoUntil = -Infinity;
    this.steerDueAt = undefined;
    this.lastStartAt = Date.now();
    this.restPending = false;
    this.restOf = undefined;
    try {
      const r = await this.deps.runRound();
      if (r) {
        this.restPending = true;
        const mine = r.rest;
        this.restOf = mine;
        void mine.then(
          () => this.restDone(mine),
          () => this.restDone(mine),
        );
      }
    } catch (e) {
      this.deps.onError?.(e);
    } finally {
      this.inFlight = false;
      this.evaluate();
    }
  }
}
