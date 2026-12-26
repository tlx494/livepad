// The line beside the mic: the words as they come, and whether it hears anything at all (decision 15), then
// Scribble, the voice as a line of ink. It is the same in the top bar and under the page in the pop out, and a
// click on it opens the transcript.
import { HearingWatch, type Hearing } from "../logic/mic.js";
import { strings } from "../strings.js";
import { theme } from "../theme.js";
import { h } from "./kit.js";
import { inkOn, ScribbleView } from "./scribble.js";

/** The mic of another window of this browser (the page is popped out): how loud it is comes from there. */
const LEVELS = "livepad.mic";
/** with no level for this long the other window's mic is off */
const LEVEL_KEEP_MS = 400;
const LEVEL_EVERY_MS = 50;

/** how long the last words stay when no mic here is on (the phone is talking) */
const KEEP_MS = 4000;
/** how long "why it went off" stays once somebody is back at the window */
export const LEFT_MS = 8000;

export class MicLine {
  readonly el = h("button", { type: "button", class: "mic-line", id: "mic-line", hidden: "", title: strings.openTranscript });
  private scribble = new ScribbleView(() => inkOn(this.ink(), theme.surface));
  private far: BroadcastChannel | null = null;
  private farTimer: ReturnType<typeof setTimeout> | undefined;
  private toldAt = 0;
  private words = h("span", { class: "mic-words" });
  private inner = h("bdi");
  private watch: HearingWatch | null = null;
  /** a mic in another window or on the phone is on */
  private elsewhere = false;
  private text = "";
  private wordsAt = Number.NEGATIVE_INFINITY;
  private timer: ReturnType<typeof setInterval> | undefined;
  private shown = "";
  /** why the mic went off by itself */
  private left = "";
  private leftTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    onClick: () => void,
    /** it came or went, so what is beside it can make room */
    private onShown: (on: boolean) => void = () => {},
    /** the pen's colour now */
    private ink: () => string = () => theme.text,
  ) {
    this.words.append(this.inner);
    this.el.append(this.words, this.scribble.el);
    this.el.onclick = onClick;
  }

  /** [tell]: this window has the mic and says how loud it is. Else it listens for the one that has. */
  share(tell: boolean): void {
    if (typeof BroadcastChannel === "undefined") return;
    this.far = new BroadcastChannel(LEVELS);
    if (tell) return;
    this.far.onmessage = (e: MessageEvent<unknown>) => {
      if (typeof e.data !== "number") return;
      this.scribble.level(e.data);
      this.drawing(true);
      clearTimeout(this.farTimer);
      this.farTimer = setTimeout(() => this.drawing(false), LEVEL_KEEP_MS);
    };
  }

  close(): void {
    this.far?.close();
    clearTimeout(this.farTimer);
    clearInterval(this.timer);
    clearTimeout(this.leftTimer);
    this.drawing(false);
  }

  /** The mic went off with nobody there to see it: the line says why until somebody is back and had time to read it. */
  leave(why: string): void {
    clearTimeout(this.leftTimer);
    this.leftTimer = undefined;
    this.left = why;
    this.text = "";
    this.wordsAt = Number.NEGATIVE_INFINITY;
    this.render();
  }

  /** Somebody is at the window. */
  seen(): void {
    if (this.left && this.leftTimer === undefined) this.leftTimer = setTimeout(() => this.leave(""), LEFT_MS);
  }

  private drawing(on: boolean): void {
    this.el.classList.toggle("drawing", on);
    this.scribble.on(on);
  }

  /** The mic of this window went on or off. */
  on(on: boolean): void {
    this.watch = on ? new HearingWatch() : null;
    this.drawing(on);
    this.text = "";
    if (on) this.left = "";
    this.render();
  }

  /** A mic that is not this window's went on or off: the line stays while it is on, so the page does not jump. */
  other(on: boolean): void {
    this.elsewhere = on;
    this.render();
  }

  level(v: number): void {
    this.watch?.onLevel(v, performance.now());
    this.scribble.level(v);
    if (!this.far || performance.now() - this.toldAt < LEVEL_EVERY_MS) return;
    this.toldAt = performance.now();
    this.far.postMessage(v);
  }

  /** Words as they are said, from this mic or the phone's. */
  say(text: string): void {
    const t = text.trim();
    if (!t) return;
    this.text = t;
    this.wordsAt = performance.now();
    this.watch?.onWords(this.wordsAt);
    this.render();
  }

  private render(): void {
    const now = performance.now();
    const fresh = now - this.wordsAt < KEEP_MS;
    const st: Hearing | null = this.watch ? this.watch.state(now) : fresh ? "words" : this.elsewhere ? "listening" : null;
    if (st && this.timer === undefined) this.timer = setInterval(() => this.render(), 250);
    if (!st) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    const text = st === "words" ? this.text : st ? strings.hearing[st] : this.left;
    const key = `${st}|${text}`;
    if (key === this.shown) return;
    const was = !this.el.hidden;
    const on = !!st || !!this.left;
    this.shown = key;
    this.el.hidden = !on;
    this.el.dataset.hearing = st ?? (this.left && "off");
    this.inner.textContent = text;
    // a screen reader hears the states, not every word as it is said
    this.el.setAttribute("aria-label", st === "words" ? strings.openTranscript : text);
    if (was !== on) this.onShown(on);
  }
}
