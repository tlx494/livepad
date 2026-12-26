// Scribble on its canvas (logic/scribble.ts): drawn only while the mic is on, and until the last loop has run
// out to the left. With motion off it is five dots that fill with the voice, changed ten times a second.
import { Scribble, SCRIBBLE_DOTS, SCRIBBLE_H, SCRIBBLE_W } from "../logic/scribble.js";
import { contrast, h } from "./kit.js";

const STILL_EVERY_MS = 100;

/** [color] as a line on the page's own surface: a black pen is light in the dark theme, a dark blue is lighter. */
export function inkOn(color: string, surface: string): string {
  if (contrast(color, surface) >= 3) return color;
  const n = parseInt(color.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  // black, white and the greys have no hue to keep
  if (Math.max(...ch) - Math.min(...ch) < 12) return contrast("#ececef", surface) > 3 ? "#ececef" : "#17171a";
  const to = contrast("#ffffff", surface) > 3 ? 255 : 0;
  return "#" + ch.map((v) => Math.round(v + (to - v) * 0.45).toString(16).padStart(2, "0")).join("");
}

export class ScribbleView {
  readonly el = h("canvas", { class: "scribble", "aria-hidden": "true" });
  private s = new Scribble();
  private target = 0;
  private live = false;
  private raf = 0;
  private last = 0;

  constructor(private ink: () => string) {}

  on(on: boolean): void {
    this.live = on;
    if (!on) this.target = 0;
    if (on) this.run();
  }

  level(rms: number): void {
    this.target = Scribble.heard(rms);
  }

  private get win(): Window {
    return this.el.ownerDocument.defaultView ?? window;
  }

  private run(): void {
    if (this.raf) return;
    this.last = performance.now();
    const still = this.win.matchMedia?.("(prefers-reduced-motion: reduce)");
    const frame = () => {
      this.raf = 0;
      const now = performance.now();
      if (still?.matches) {
        if (now - this.last >= STILL_EVERY_MS) {
          this.last = now;
          this.dots();
        }
        if (!this.live) return this.wipe();
      } else {
        this.s.step((now - this.last) / 1000, this.target, this.live);
        this.last = now;
        this.draw();
        if (!this.live && this.s.done) return;
      }
      this.raf = this.win.requestAnimationFrame(frame);
    };
    this.raf = this.win.requestAnimationFrame(frame);
  }

  private pen(): CanvasRenderingContext2D | null {
    const c = this.el;
    const x = c.getContext("2d");
    if (!x) return null;
    const dpr = Math.min(3, this.win.devicePixelRatio || 1);
    const [w, hh] = [Math.round(SCRIBBLE_W * dpr), Math.round(SCRIBBLE_H * dpr)];
    if (c.width !== w || c.height !== hh) [c.width, c.height] = [w, hh];
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    x.clearRect(0, 0, SCRIBBLE_W, SCRIBBLE_H);
    return x;
  }

  private wipe(): void {
    this.pen();
  }

  private draw(): void {
    const x = this.pen();
    if (!x) return;
    x.strokeStyle = this.ink();
    x.lineWidth = 2.25;
    x.lineCap = x.lineJoin = "round";
    x.beginPath();
    this.s.points().forEach((p, i) => (i ? x.lineTo(p.x, p.y) : x.moveTo(p.x, p.y)));
    x.stroke();
    const fade = x.createLinearGradient(6, 0, SCRIBBLE_W * 0.6, 0);
    fade.addColorStop(0, "#0000");
    fade.addColorStop(1, "#000");
    x.globalCompositeOperation = "destination-in";
    x.fillStyle = fade;
    x.fillRect(0, 0, SCRIBBLE_W, SCRIBBLE_H);
    x.globalCompositeOperation = "source-over";
  }

  private dots(): void {
    const x = this.pen();
    if (!x) return;
    const lit = Scribble.dots(this.target);
    x.fillStyle = this.ink();
    for (let i = 0; i < SCRIBBLE_DOTS; i++) {
      x.globalAlpha = i < lit ? 1 : 0.2;
      x.beginPath();
      x.arc(SCRIBBLE_W - 68 + i * 14, SCRIBBLE_H / 2, 4, 0, 7);
      x.fill();
    }
    x.globalAlpha = 1;
  }
}
