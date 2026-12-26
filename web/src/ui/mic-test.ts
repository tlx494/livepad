// The mic test in Settings: the same line as beside the mic, with the level and the words live, and nothing
// kept (server: net/mic-test.ts).
import { micTrouble } from "../logic/mic.js";
import { strings } from "../strings.js";
import { fs } from "../strings.features.js";
import { ks } from "../strings.keys.js";
import { button, h } from "./dom.js";
import { Mic } from "./mic.js";
import { MicLine } from "./mic-line.js";

export class MicTestView {
  private line = new MicLine(() => {});
  private btn = button(fs.settings.micStart, () => (this.running ? this.stop() : void this.start()), { class: "lp-outline", id: "lp-mic-test" });
  private note = h("small", { role: "status" });
  readonly el = h("div", { class: "lp-field lp-mic-test" }, h("span", {}, fs.settings.micTest, this.note), this.btn, this.line.el);
  private mic: Mic | null = null;
  private ws: WebSocket | null = null;

  constructor(
    private speech: () => boolean,
    private url: () => string,
    private openKeys: () => void = () => {},
  ) {
    this.line.el.removeAttribute("id"); // that one is in the top bar
  }

  get running(): boolean {
    return this.ws !== null;
  }

  private async start(): Promise<void> {
    this.note.textContent = "";
    if (!["localhost", "127.0.0.1"].includes(location.hostname)) return this.say(fs.settings.micLocal);
    if (!this.speech()) return this.noSpeech();
    const ws = new WebSocket(this.url());
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    this.btn.textContent = fs.settings.micStop;
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as { text?: string; speech?: boolean };
      if (m.speech === false) this.noSpeech();
      if (m.text) this.line.say(m.text);
    };
    ws.onerror = () => this.ws === ws && this.say(fs.settings.micNoAnswer);
    ws.onclose = () => this.ws === ws && this.stop();
    try {
      const mic = await Mic.start(
        { sendBinary: (b) => void (ws.readyState === ws.OPEN && ws.send(b as Uint8Array<ArrayBuffer>)), clock: { now: () => performance.now() } },
        { level: (v) => this.line.level(v), ended: () => this.stop() },
      );
      if (this.ws !== ws) return void mic.stop(); // stopped while it was starting
      this.mic = mic;
      this.say(fs.settings.micSay);
      this.line.on(true);
    } catch (e) {
      this.stop();
      this.say({ denied: strings.micDenied, none: strings.micNone, busy: strings.micBusy }[micTrouble(e)]);
    }
  }

  private noSpeech(): void {
    this.note.replaceChildren(`${ks.noSpeech} `, button(ks.open, () => this.openKeys(), { class: "lp-link", id: "lp-mic-keys" }));
  }

  private say(text: string): void {
    this.note.textContent = text;
  }

  stop(): void {
    if (!this.ws) return;
    const ws = this.ws;
    this.ws = null;
    ws.close();
    void this.mic?.stop();
    this.mic = null;
    this.line.on(false);
    this.btn.textContent = fs.settings.micStart;
    if (this.note.textContent === fs.settings.micSay) this.note.textContent = "";
  }
}
