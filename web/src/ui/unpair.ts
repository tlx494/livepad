// Settings, Computers, on the computer itself: Unpair all devices (round 8 Z2). For a phone that was lost: every
// other device's key is worth nothing from that moment. It asks once, in its own row.
import type { Api } from "../net/api.js";
import { fs } from "../strings.features.js";
import { button, h } from "./dom.js";

const s = fs.settings;

export class UnpairRow {
  private line = h("small", { role: "status" }, s.unpairHow);
  private acts = h("span", { class: "lp-key-acts" });
  readonly el = h("div", { class: "lp-field", id: "lp-unpair" }, h("span", {}, s.unpair, this.line), this.acts);

  constructor(private api: Api) {
    this.show(s.unpairHow);
  }

  /** As it is when Settings opens: what it does, and nothing asked. */
  reset(): void {
    this.show(s.unpairHow);
  }

  private act(id: string, label: string, run: () => void, cls = "lp-outline"): HTMLButtonElement {
    return button(label, run, { class: cls, "data-act": id });
  }

  private show(line: string): void {
    this.line.textContent = line;
    this.acts.replaceChildren(this.act("unpair", s.unpairStart, () => this.ask()));
  }

  private ask(): void {
    this.line.textContent = s.unpairSure;
    const keep = this.act("keep", s.unpairKeep, () => {
      this.reset();
      this.acts.querySelector("button")?.focus();
    });
    this.acts.replaceChildren(keep, this.act("unpairYes", s.unpairYes, () => void this.run(), "lp-outline lp-danger"));
    keep.focus();
  }

  private async run(): Promise<void> {
    for (const b of this.acts.querySelectorAll("button")) b.disabled = true;
    const done = await this.api.unpairAll().then(
      () => true,
      () => false,
    );
    this.show(done ? s.unpaired : s.unpairFailed);
  }
}
