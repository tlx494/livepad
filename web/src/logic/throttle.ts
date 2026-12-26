// Leading + trailing throttle with an injectable clock and timer, so the
// opacity slider sends at most one option.pick per interval and always the
// last value.
export interface Timers {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
}

const realTimers: Timers = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export function throttle<A extends unknown[]>(fn: (...a: A) => void, intervalMs: number, timers: Timers = realTimers): (...a: A) => void {
  let last = Number.NEGATIVE_INFINITY;
  let pending: A | null = null;
  let timer: unknown = null;
  const fire = () => {
    timer = null;
    if (!pending) return;
    const a = pending;
    pending = null;
    last = timers.now();
    fn(...a);
  };
  return (...a: A) => {
    pending = a;
    const wait = intervalMs - (timers.now() - last);
    if (wait <= 0) {
      if (timer !== null) timers.clearTimeout(timer);
      fire();
    } else if (timer === null) timer = timers.setTimeout(fire, wait);
  };
}
