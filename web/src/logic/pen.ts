// Pen pressure clean-up for strokes drawn on the computer. Some tablets and
// browsers report pressure 0 on the first sample of a pen contact (and now
// and then mid-stroke); stored as is, the stroke builder would turn it into
// 0.5 and start the line with a blob. This holds zero-pressure pen samples
// back until the first real pressure and gives them that value; later zeros
// take the last real pressure. Mouse and touch pass straight through.

export interface Sample {
  x: number;
  y: number;
  pressure: number;
  t: number;
  pointerType: string;
}

export class PenPressure {
  private held: Sample[] = [];
  private last = 0;

  /** Feed one sample; returns the samples ready to store, with their pressure fixed. */
  push(s: Sample): Sample[] {
    if (s.pointerType !== "pen") return [s];
    if (s.pressure > 0) {
      this.last = s.pressure;
      const out = this.held.map((h) => ({ ...h, pressure: s.pressure }));
      this.held = [];
      out.push(s);
      return out;
    }
    if (this.last > 0) return [{ ...s, pressure: this.last }];
    this.held.push(s);
    return [];
  }

  /** The contact ended: samples still held (pressure never came) go out at 0.5, a dot. */
  end(): Sample[] {
    const out = this.held.map((h) => ({ ...h, pressure: 0.5 }));
    this.held = [];
    this.last = 0;
    return out;
  }

  get holding(): number {
    return this.held.length;
  }
}
