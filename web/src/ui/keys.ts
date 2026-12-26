// The Keys screen (round 8): three keys, each with what it is for, what it costs, where it is made, and what
// came of the last test. A key is in the page only while it is being typed: it goes out in one request, its
// field is emptied, and only the last four characters come back. Keys can be set only on the computer itself.
import { KEY_NAMES, type KeyName, type KeysStatusResponse, type KeyStatusLocal } from "../../../shared/src/protocol.js";
import type { Api } from "../net/api.js";
import { keyInfo, ks } from "../strings.keys.js";
import { button, h, Sheet } from "./dom.js";
import { icon, statusDot } from "./kit.js";

const PICTURES: KeyName[] = ["runpod", "anthropic"];

/** Out to another site, in the system's browser when this is the desktop app. */
export function outLink(text: string, href: string, attrs: Record<string, string> = {}): HTMLAnchorElement {
  const a = h("a", { class: "lp-link", href, target: "_blank", rel: "noopener noreferrer", ...attrs }, text);
  a.append(icon("open_out", 16));
  return a;
}

/** What pictures still need, in words; null when they are on. */
export function picturesNeed(keys: Record<KeyName, { set: boolean }>): string {
  const missing = PICTURES.filter((k) => !keys[k].set);
  return missing.length === 1 ? ks.needOne(missing[0]!) : ks.needTwo;
}

/** What the last test found wrong with a key that pictures need; null when nothing is known to be. */
function picturesTrouble(keys: Record<KeyName, KeyStatusLocal>): { key: KeyName; what: "refused" | "no_credit" } | null {
  for (const what of ["refused", "no_credit"] as const) {
    const key = PICTURES.find((k) => keys[k].set && keys[k].check === what);
    if (key) return { key, what };
  }
  return null;
}

class KeyCard {
  readonly el: HTMLElement;
  private state = h("span", { class: "lp-state" });
  private body = h("div", { class: "lp-key-body" });
  private said = h("p", { class: "lp-key-said", role: "status" });
  private input: HTMLInputElement | null = null;
  private busy = false;
  private asking = false;

  constructor(
    private k: KeyName,
    private api: Api,
    private status: KeyStatusLocal,
    private onChange: () => void,
  ) {
    const i = keyInfo[k];
    this.el = h(
      "section",
      { class: "lp-key", "data-key": k, "aria-labelledby": `lp-key-${k}` },
      h("header", {}, h("h3", { class: "lp-group", id: `lp-key-${k}` }, i.name), k === "deepgram" ? h("span", { class: "lp-dim" }, ks.optional) : null, this.state),
      h("p", {}, i.use),
      h("p", { class: "lp-dim" }, i.cost),
      this.body,
      this.said,
    );
    this.draw();
    this.sayStatus();
  }

  /** Being typed in, or waiting for an answer. */
  get inUse(): boolean {
    return this.busy || this.asking || !!this.input?.value;
  }

  update(s: KeyStatusLocal): void {
    if (this.inUse || JSON.stringify(s) === JSON.stringify(this.status)) return;
    this.status = s;
    this.draw();
    this.sayStatus();
  }

  focus(): void {
    this.input?.focus();
  }

  clear(): void {
    if (this.input) this.input.value = "";
  }

  private draw(): void {
    const { k, status: s } = this;
    const check = s.set ? s.check : null;
    this.state.replaceChildren(
      ...(this.busy ? [ks.checking] : check === "works" ? [statusDot("ok"), ks.works] : check === "refused" ? [statusDot("warn"), ks.refusedState] : check === "no_credit" ? [statusDot("warn"), ks.noCreditState] : []),
    );
    this.input = null;
    const rows: HTMLElement[] = [];
    if (s.set) {
      const ends = h("span", { class: "lp-key-ends" }, ks.ends(s.last4 ?? ""));
      if (this.asking)
        rows.push(
          h("div", { class: "lp-key-row2" }, h("span", {}, ks.removes[k]), h("span", { class: "lp-key-acts" }, this.act("keep", ks.keep, () => this.ask(false)), this.act("removeYes", ks.remove, () => void this.remove(), "lp-outline lp-danger"))),
        );
      else rows.push(h("div", { class: "lp-key-row2" }, ends, h("span", { class: "lp-key-acts" }, this.act("test", ks.test, () => void this.test()), this.act("remove", ks.remove, () => this.ask(true)))));
    }
    if (!s.set || check === "refused") {
      const input = h("input", { type: "password", autocomplete: "off", autocapitalize: "off", spellcheck: "false", "aria-label": ks.field(k), placeholder: ks.field(k), "data-1p-ignore": "", "data-lpignore": "true" });
      input.addEventListener("keydown", (e) => {
        e.stopPropagation(); // the page's shortcuts are not for here
        if (e.key === "Enter") void this.save();
      });
      this.input = input;
      input.disabled = this.busy;
      rows.push(h("p", { class: "lp-key-how" }, outLink(ks.get(k), keyInfo[k].page, { "data-act": "get" }), h("span", { class: "lp-dim" }, keyInfo[k].how)), h("div", { class: "lp-key-field" }, input, this.act("save", ks.save, () => void this.save())));
    }
    this.body.replaceChildren(...rows);
  }

  private act(id: string, label: string, run: () => void, cls = "lp-outline"): HTMLButtonElement {
    const b = button(label, run, { class: cls, "data-act": id });
    b.disabled = this.busy;
    return b;
  }

  private ask(on: boolean): void {
    this.asking = on;
    this.draw();
    this.body.querySelector<HTMLElement>(`[data-act="${on ? "keep" : "remove"}"]`)?.focus();
  }

  private say(text: string, warn = false, credit = false): void {
    this.said.classList.toggle("warn", warn);
    this.said.replaceChildren(...(text ? [text] : []), ...(credit ? [" ", outLink(ks.addCredit, keyInfo[this.k].billing, { "data-act": "credit" })] : []));
  }

  /** What is wrong with the key that is set, if anything is known. */
  private sayStatus(): void {
    const { k, status: s } = this;
    if (!s.set) this.say("");
    else if (s.check === "refused") this.say(ks.refusedNow(k), true);
    else if (s.check === "no_credit") this.say(ks.noCreditNow(k), true, true);
    else if (s.check === "unchecked" || s.check === null) this.say(ks.neverChecked);
    else this.say("");
  }

  /** One request at a time; the keyboard keeps its place in the card. */
  private async during<T>(work: () => Promise<T>): Promise<T | null> {
    if (this.busy) return null;
    const typed = this.input?.value ?? "";
    const had = this.el.contains(document.activeElement);
    this.busy = true;
    this.draw();
    this.say("");
    let out: T | null = null;
    try {
      out = await work();
    } catch {
      /* the computer did not answer */
    }
    this.busy = false;
    this.draw();
    // not sent, so it is still his to send
    if (out === null && this.input) (this.input as HTMLInputElement).value = typed;
    if (had) (this.input ?? this.body.querySelector<HTMLElement>("button"))?.focus();
    return out;
  }

  private async save(): Promise<void> {
    const key = this.input?.value.trim() ?? "";
    if (!key || this.busy) return this.focus();
    const { k } = this;
    const r = await this.during(async () => {
      const got = await this.api.putKey(k, key);
      if (got.result !== "bad") this.status = got.key;
      return got.result;
    });
    if (r === null) return this.say(ks.away, true);
    if (r === "bad") this.say(ks.notAKey, true);
    else if (r === "refused") this.say(ks.refused(k), true);
    else if (r === "no_credit") this.say(ks.noCredit(k), true, true);
    else if (r === "unreachable") this.say(ks.unchecked(k), true);
    if (r === "works" || r === "no_credit" || r === "unreachable") this.onChange();
  }

  private async test(): Promise<void> {
    const r = await this.during(async () => {
      const got = await this.api.testKey(this.k);
      this.status = got.key;
      return got.result;
    });
    if (r === null) return this.say(ks.awayTest, true);
    if (r === "unreachable") this.say(ks.uncheckedNow(this.k), true);
    else this.sayStatus();
    this.onChange();
  }

  private async remove(): Promise<void> {
    this.asking = false;
    const r = await this.during(async () => {
      this.status = (await this.api.removeKey(this.k)).key;
      return true;
    });
    this.say(r ? ks.gone : ks.awayTest, !r);
    if (r) this.onChange();
  }
}

export class KeysSheet {
  readonly sheet = new Sheet("lp-keys", ks.title);
  private cards = new Map<KeyName, KeyCard>();
  private top = h("p", { class: "lp-key-top", role: "status" });

  constructor(
    private api: Api,
    /** a key was saved, tested or removed here */
    private onKeys: () => void = () => {},
  ) {
    this.sheet.onClose = () => {
      for (const c of this.cards.values()) c.clear();
    };
  }

  open(): void {
    this.cards.clear();
    this.sheet.body.replaceChildren(h("p", { class: "lp-empty", role: "status" }, ks.loading));
    this.sheet.open();
    void this.load(true);
  }

  /** The computer says pictures or speech came or went: a key may have changed elsewhere. */
  changed(): void {
    if (this.sheet.isOpen) void this.load(false);
  }

  private async load(first: boolean): Promise<void> {
    let s: KeysStatusResponse;
    try {
      s = await this.api.keys();
    } catch {
      if (first) this.sheet.body.replaceChildren(h("p", { class: "lp-empty", role: "status" }, ks.awayTest));
      return;
    }
    if (!this.sheet.isOpen) return;
    if (!s.local) {
      this.sheet.body.replaceChildren(h("p", { class: "lp-key-top" }, ks.elsewhere), h("p", { class: "lp-empty" }, ks.elsewhereHow));
      return;
    }
    const keys = s.keys as Record<KeyName, KeyStatusLocal>;
    const bad = picturesTrouble(keys);
    const top = !s.picturesAvailable ? [picturesNeed(keys)] : !bad ? [statusDot("ok"), ks.on] : [statusDot("warn"), bad.what === "refused" ? ks.needNew(bad.key) : ks.needCredit(bad.key)];
    this.top.replaceChildren(...top);
    if (this.cards.size) {
      for (const [k, c] of this.cards) c.update(keys[k]);
      return;
    }
    for (const k of KEY_NAMES)
      this.cards.set(
        k,
        new KeyCard(k, this.api, keys[k], () => {
          this.changed();
          this.onKeys();
        }),
      );
    this.sheet.body.replaceChildren(
      h("div", { class: "lp-key-intro" }, this.top, h("p", { class: "lp-empty" }, ks.intro)),
      ...[...this.cards.values()].map((c) => c.el),
      h("section", { class: "lp-set lp-where" }, h("h3", { class: "lp-group" }, ks.whereTitle), ...ks.where.map((t) => h("p", {}, t))),
    );
    // to the key that pictures wait for; not to the optional one, and with an account out of credit there is nothing to type
    const typeIn = bad?.what === "refused" ? bad.key : PICTURES.find((k) => !keys[k].set);
    if (typeIn) this.cards.get(typeIn)?.focus();
  }
}
