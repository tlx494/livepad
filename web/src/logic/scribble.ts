// The mark beside the mic while it listens: the voice as loopy handwriting that runs away to the left and
// fades (mockup .archive/mic-r2, "Scribble"). Louder is a bigger loop, silence a nearly flat line. The numbers
// are the phone's (android core/Scribble.kt), in CSS px.
export const SCRIBBLE_W = 104;
export const SCRIBBLE_H = 48;
export const SCRIBBLE_DOTS = 5;

const INSET = 0.32;
const SLANT = 0.75;
/** radians a second round the loop */
const TURN = 13;
/** px a second to the left */
const RUN = 30;
const RISE = 16;
const FALL = 5;
const STEP = 1 / 60;
/** a quiet room, by the mic's own noise */
const ROOM = 0.006;
/** the least it moves while it listens */
const ALIVE = 0.03;

export class Scribble {
  private pts: { age: number; dx: number; dy: number }[] = [];
  private phase = 0;
  level = 0;

  constructor(
    private w = SCRIBBLE_W,
    private h = SCRIBBLE_H,
  ) {}

  /** [dt] seconds on, with the mic at [target] (0..1). Off, the line that is there runs out. */
  step(dt: number, target: number, on: boolean): void {
    for (let left = Math.min(dt, 0.25); left > 0; left -= STEP) this.one(Math.min(left, STEP), on ? target : 0, on);
  }

  private one(d: number, target: number, on: boolean): void {
    this.level += (target - this.level) * (1 - Math.exp(-d * (target > this.level ? RISE : FALL)));
    this.phase = (this.phase + d * TURN) % (2 * Math.PI);
    for (const p of this.pts) p.age += d * RUN;
    if (on) {
      const r = Math.max(ALIVE, Math.sqrt(Math.min(1, Math.max(0, this.level)))) * 0.32 * this.h;
      this.pts.push({ age: 0, dx: Math.cos(this.phase) * r * SLANT, dy: Math.sin(this.phase) * r });
    }
    while (this.pts.length && this.pts[0]!.age > this.w) this.pts.shift();
  }

  /** The line from its oldest point to the pen. */
  points(): { x: number; y: number }[] {
    return this.pts.map((p) => ({ x: this.w - this.h * INSET - p.age + p.dx, y: this.h / 2 + p.dy }));
  }

  get done(): boolean {
    return this.pts.length === 0;
  }

  /** The mic's RMS (0..1) as the level that is drawn. */
  static heard(rms: number): number {
    return Math.min(1, Math.max(0, rms - ROOM) * 5);
  }

  /** Motion off: how many of the dots are full. */
  static dots(level: number): number {
    return Math.round(Math.sqrt(Math.min(1, Math.max(0, level))) * SCRIBBLE_DOTS);
  }
}
