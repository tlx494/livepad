// How long a picture takes on this computer, for the line that fills under one that is on its way. Pictures
// from the public model take 5 to 11 s with no warm-up; it goes by the last few it saw.
const FIRST_GUESS_MS = 8000;
const KEEP = 9;

export class Pace {
  private since = new Map<string, number>();
  private took: number[] = [];

  /** The option is on its way ([pending]) or has come. */
  see(optionId: string, pending: boolean, now: number): void {
    const t0 = this.since.get(optionId);
    if (pending) {
      if (t0 === undefined) this.since.set(optionId, now);
      return;
    }
    if (t0 === undefined) return;
    this.since.delete(optionId);
    this.took = [...this.took, now - t0].slice(-KEEP);
  }

  drop(optionId: string): void {
    this.since.delete(optionId);
  }

  waited(optionId: string, now: number): number {
    return now - (this.since.get(optionId) ?? now);
  }

  get expectedMs(): number {
    if (!this.took.length) return FIRST_GUESS_MS;
    const s = [...this.took].sort((a, b) => a - b);
    return Math.min(15_000, Math.max(3000, s[Math.floor((s.length - 1) / 2)]!));
  }
}
