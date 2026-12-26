import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../../src/config.js";
import { LiveScheduler } from "../../src/live/scheduler.js";

// v1 numbers (maxWait off) keep these timing tests readable; v2 defaults are tested below.
const cfg = { minIntervalMs: 10000, penIdleMs: 1500, trivialPoints: 6, maxWaitMs: 1e9, lassoWaitMs: 4000, speechHoldMs: 1500 };

function setup(roundMs = 3000) {
  const runs: number[] = [];
  let allowed = true;
  const s = new LiveScheduler(cfg, {
    canRun: () => allowed,
    runRound: async () => {
      runs.push(Date.now());
      await new Promise((r) => setTimeout(r, roundMs));
    },
  });
  return { s, runs, block: (b: boolean) => (allowed = !b) };
}

describe("LiveScheduler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => vi.useRealTimers());

  it("fires once the pen has been idle for penIdleMs", async () => {
    const { s, runs } = setup();
    s.change({ points: 20 });
    await vi.advanceTimersByTimeAsync(1400);
    expect(runs).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(runs).toEqual([1500]);
  });

  it("keeps waiting while strokes keep coming", async () => {
    const { s, runs } = setup();
    for (let i = 0; i < 5; i++) {
      s.change({ points: 20 });
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(runs).toEqual([]);
    await vi.advanceTimersByTimeAsync(600);
    expect(runs).toEqual([5500]);
  });

  it("a slider he lets go fires soon, two in a row as one round, with no interval after the last round (round 5 G)", async () => {
    const { s, runs } = setup(100);
    s.change({ points: 20 });
    await vi.advanceTimersByTimeAsync(1700);
    expect(runs).toEqual([1500]);
    s.change({ steer: true });
    await vi.advanceTimersByTimeAsync(200);
    s.change({ steer: true });
    await vi.advanceTimersByTimeAsync(340);
    expect(runs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(runs).toEqual([1500, 2250]);
  });

  it("fires right away when an utterance ends", async () => {
    const { s, runs } = setup();
    s.change({ points: 20 });
    await vi.advanceTimersByTimeAsync(300);
    s.change({ words: 4, utteranceEnded: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toEqual([300]);
  });

  it("while he is still talking, pen idle waits for the utterance to end (one round with the words, not two)", async () => {
    const { s, runs } = setup();
    s.speaking(); // a partial: he is mid-sentence
    s.change({ points: 20 });
    await vi.advanceTimersByTimeAsync(800);
    s.speaking();
    await vi.advanceTimersByTimeAsync(1000); // pen idle passed at 1500, but words are still coming
    expect(runs).toEqual([]);
    s.change({ words: 5, utteranceEnded: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toEqual([1800]);
  });

  it("a partial with no final after it holds pen idle only for speechHoldMs", async () => {
    const { s, runs } = setup();
    s.change({ points: 20 });
    s.speaking();
    await vi.advanceTimersByTimeAsync(1499);
    expect(runs).toEqual([]);
    await vi.advanceTimersByTimeAsync(10);
    expect(runs).toEqual([1500]);
    s.speaking();
    s.change({ points: 20 });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(runs.length).toBe(2);
  });

  it("respects the minimum interval between round starts", async () => {
    const { s, runs } = setup(1000);
    s.change({ points: 20 });
    await vi.advanceTimersByTimeAsync(1500);
    s.change({ points: 20 }); // at 1500, round 1 in flight until 2500
    await vi.advanceTimersByTimeAsync(5000);
    expect(runs).toEqual([1500]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(runs).toEqual([1500, 11500]);
  });

  it("never queues: changes during a round cause one re-fire after it, not several", async () => {
    const { s, runs } = setup(12000);
    s.change({ points: 20 });
    await vi.advanceTimersByTimeAsync(1500); // round 1 starts at 1500, ends 13500
    for (let i = 0; i < 4; i++) {
      s.change({ points: 20 });
      await vi.advanceTimersByTimeAsync(2000);
    }
    expect(runs).toEqual([1500]);
    expect(s.inFlight).toBe(true);
    await vi.advanceTimersByTimeAsync(4000); // round 1 done at 13500, dirty, pen idle, interval passed
    expect(runs).toEqual([1500, 13500]);
    await vi.advanceTimersByTimeAsync(60000);
    expect(runs).toEqual([1500, 13500]);
  });

  it("does not re-fire after a round when nothing changed", async () => {
    const { s, runs } = setup(1000);
    s.change({ points: 20 });
    await vi.advanceTimersByTimeAsync(60000);
    expect(runs).toEqual([1500]);
  });

  it("skips trivial changes until enough accumulates", async () => {
    const { s, runs } = setup();
    s.change({ points: 3 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(runs).toEqual([]);
    s.change({ points: 4 }); // 7 total, over the threshold
    await vi.advanceTimersByTimeAsync(1500);
    expect(runs).toEqual([6500]);
  });

  it("a pick alone starts no round; the first thing drawn after it does, at its own pace", async () => {
    const runs: number[] = [];
    const s = new LiveScheduler({ ...cfg, maxWaitMs: 8000 }, { canRun: () => true, runRound: async () => void runs.push(Date.now()) });
    s.change({ picked: true });
    await vi.advanceTimersByTimeAsync(20000);
    expect(runs).toEqual([]);
    // the 8 s limit counts from the first stroke, not from the pick
    s.change({ points: 20 });
    await vi.advanceTimersByTimeAsync(1400);
    expect(runs).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(runs).toEqual([21500]);
  });

  it("erase, lasso and edits are never trivial", async () => {
    const { s, runs } = setup();
    s.change({ significant: true });
    await vi.advanceTimersByTimeAsync(1500);
    expect(runs).toHaveLength(1);
  });

  it("pauses while blocked (budget cap or live off) and resumes when unblocked", async () => {
    const { s, runs, block } = setup();
    block(true);
    s.change({ points: 20 });
    await vi.advanceTimersByTimeAsync(20000);
    expect(runs).toEqual([]);
    block(false);
    s.poke();
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toEqual([20000]);
  });

  it("a failing round does not wedge the scheduler", async () => {
    let n = 0;
    const s = new LiveScheduler(cfg, {
      canRun: () => true,
      runRound: async () => {
        n++;
        throw new Error("boom");
      },
    });
    s.change({ points: 20 });
    await vi.advanceTimersByTimeAsync(1500);
    s.change({ points: 20 });
    await vi.advanceTimersByTimeAsync(12000);
    expect(n).toBe(2);
  });
});

describe("LiveScheduler v2 (penIdle 1 s, minInterval 4 s, maxWait 8 s)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => vi.useRealTimers());

  const v2 = defaultConfig({}).scheduler;
  function setup2(roundMs = 2000) {
    const runs: number[] = [];
    const s = new LiveScheduler(v2, {
      canRun: () => true,
      runRound: async () => {
        runs.push(Date.now());
        await new Promise((r) => setTimeout(r, roundMs));
      },
    });
    return { s, runs };
  }

  it("has the architecture's numbers", () => {
    expect(v2).toMatchObject({ penIdleMs: 1000, minIntervalMs: 4000, maxWaitMs: 8000 });
  });

  it("fires 1 s after pen lift", async () => {
    const { s, runs } = setup2();
    s.change({ points: 20 });
    await vi.advanceTimersByTimeAsync(999);
    expect(runs).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs).toEqual([1000]);
  });

  it("fires while he is still drawing once the page has been dirty for 8 s", async () => {
    const { s, runs } = setup2();
    for (let t = 0; t < 12000; t += 500) {
      s.change({ points: 20 });
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(runs[0]).toBe(8000);
  });

  it("keeps drawing: the next forced round comes 8 s after the page got dirty again", async () => {
    const { s, runs } = setup2(1000);
    for (let t = 0; t < 20000; t += 500) {
      s.change({ points: 20 });
      await vi.advanceTimersByTimeAsync(500);
    }
    // round 1 at 8000 (dirty since 0); the stroke at 8000 lands just after it -> 16000
    expect(runs).toEqual([8000, 16000]);
  });

  it("4 s between round starts even when the pen keeps pausing", async () => {
    const { s, runs } = setup2(500);
    s.change({ points: 20 });
    await vi.advanceTimersByTimeAsync(1500); // fires at 1000
    s.change({ points: 20 }); // pen idle at 2500, but interval says 5000
    await vi.advanceTimersByTimeAsync(5000);
    expect(runs).toEqual([1000, 5000]);
  });

  it("maxWait does not force trivial changes", async () => {
    const { s, runs } = setup2();
    s.change({ points: 2 });
    await vi.advanceTimersByTimeAsync(20000);
    expect(runs).toEqual([]);
  });

  it("a lasso waits up to lassoWaitMs for words, then fires on the utterance", async () => {
    const { s, runs } = setup2();
    await vi.advanceTimersByTimeAsync(5000);
    s.change({ significant: true, lasso: true });
    await vi.advanceTimersByTimeAsync(1500);
    expect(runs).toEqual([]); // no round on the bare lasso
    s.change({ words: 3, utteranceEnded: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toEqual([6500]);
  });

  it("a lasso with nothing said still fires after lassoWaitMs", async () => {
    const { s, runs } = setup2();
    s.change({ significant: true, lasso: true });
    await vi.advanceTimersByTimeAsync(v2.lassoWaitMs - 1);
    expect(runs).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs).toEqual([v2.lassoWaitMs]);
  });
  // Round 2 (architecture-review-2 decision 5): words fire a round as soon as the round before
  // has shown its first option (runRound resolves then); the interval only spaces pen-only rounds.
  it("words skip the minimum interval: an utterance right after a round fires once that round shows its first option", async () => {
    const { s, runs } = setup2(1500); // runRound resolves at first option, 1.5 s after it starts
    s.change({ points: 20 });
    await vi.advanceTimersByTimeAsync(1000); // round 1 at 1000
    s.change({ words: 4, utteranceEnded: true }); // at 1000, round 1 in flight until 2500
    await vi.advanceTimersByTimeAsync(1499);
    expect(runs).toEqual([1000]);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs).toEqual([1000, 2500]); // not 5000
  });

  it("a spoken change then a transcript edit 2 s later: the second round starts at once", async () => {
    const { s, runs } = setup2(1500);
    s.change({ words: 6, utteranceEnded: true });
    await vi.advanceTimersByTimeAsync(2000); // round 1 at 0, first option at 1500
    s.change({ words: 6, utteranceEnded: true }); // the edit (the engine reports edits as words)
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toEqual([0, 2000]);
  });

  it("a pen-only scribble still cannot start rounds faster than the interval, even right after a words round", async () => {
    const { s, runs } = setup2(500);
    s.change({ words: 3, utteranceEnded: true }); // words round at 0
    await vi.advanceTimersByTimeAsync(600);
    s.change({ points: 20 }); // pen idle at 1600, interval says 4000
    await vi.advanceTimersByTimeAsync(2000);
    expect(runs).toEqual([0]);
    await vi.advanceTimersByTimeAsync(1400);
    expect(runs).toEqual([0, 4000]);
    // and pen keeps pausing: still 4 s apart
    s.change({ points: 20 });
    await vi.advanceTimersByTimeAsync(1100);
    s.change({ points: 20 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(runs).toEqual([0, 4000, 8000]);
  });

  it("while a round's director still runs after its first option, words start the next round but pen-only changes wait for it", async () => {
    const runs: number[] = [];
    const s = new LiveScheduler(v2, {
      canRun: () => true,
      // first option at 1.5 s; the director (the rest of the round) runs on until 6 s after start
      runRound: async () => {
        runs.push(Date.now());
        await new Promise((r) => setTimeout(r, 1500));
        return { rest: new Promise<void>((r) => setTimeout(r, 4500)) };
      },
    });
    s.change({ points: 20 });
    await vi.advanceTimersByTimeAsync(1000); // round 1 at 1000; first option 2500; director until 7000
    s.change({ points: 20 }); // pen-only: interval says 5000, but the director runs until 7000
    await vi.advanceTimersByTimeAsync(5000);
    expect(runs).toEqual([1000]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(runs).toEqual([1000, 7000]);
    // round 2: first option 8500, director until 13000; words at 9000 go at once
    await vi.advanceTimersByTimeAsync(2000);
    s.change({ words: 3, utteranceEnded: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toEqual([1000, 7000, 9000]);
  });

  it("words during a round wait for it: never two rounds in flight", async () => {
    const { s, runs } = setup2(3000);
    s.change({ words: 3, utteranceEnded: true });
    await vi.advanceTimersByTimeAsync(100);
    s.change({ words: 3, utteranceEnded: true });
    s.change({ words: 3, utteranceEnded: true });
    await vi.advanceTimersByTimeAsync(2800);
    expect(runs).toEqual([0]);
    await vi.advanceTimersByTimeAsync(100);
    expect(runs).toEqual([0, 3000]);
  });
});
