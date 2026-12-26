import { PAGE_WIDTH } from "../../../shared/src/protocol.js";

const MIN_SCALE = 0.001;

/** Page units <-> screen px: screen = page * scale + offset. */
export class Viewport {
  scale = 1;
  ox = 0;
  oy = 0;
  /** true once zoomed or panned away from the last fit (the Fit chip shows) */
  moved = false;

  fit(w: number, h: number, aspect: number, margin = 0): void {
    const pw = PAGE_WIDTH;
    const ph = PAGE_WIDTH / aspect;
    // The margin never takes more than a quarter of either side, and the scale never
    // reaches 0: a 0 scale makes every pointer position Infinity, which goes out as null.
    const m = Math.max(0, Math.min(margin, w / 4, h / 4));
    const fit = Math.min((w - m * 2) / pw, (h - m * 2) / ph);
    this.scale = Number.isFinite(fit) && fit > 0 ? fit : MIN_SCALE;
    this.ox = (w - pw * this.scale) / 2;
    this.oy = (h - ph * this.scale) / 2;
    this.moved = false;
  }

  toPage(sx: number, sy: number): { x: number; y: number } {
    return { x: (sx - this.ox) / this.scale, y: (sy - this.oy) / this.scale };
  }

  toScreen(px: number, py: number): { x: number; y: number } {
    return { x: px * this.scale + this.ox, y: py * this.scale + this.oy };
  }

  /** Zoom by factor k keeping the page point under (sx, sy) fixed. */
  zoomAt(sx: number, sy: number, k: number): void {
    const next = Math.min(20, Math.max(0.05, this.scale * k));
    const f = next / this.scale;
    if (f !== 1) this.moved = true;
    this.ox = sx - (sx - this.ox) * f;
    this.oy = sy - (sy - this.oy) * f;
    this.scale = next;
  }

  pan(dx: number, dy: number): void {
    if (dx !== 0 || dy !== 0) this.moved = true;
    this.ox += dx;
    this.oy += dy;
  }
}
