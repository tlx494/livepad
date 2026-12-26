// Settings in the same groups as on the phone (Drawing, Pictures, Speech, Computers, App): the computer's
// (GET/PUT /api/settings) and this browser's together, because which one keeps a setting is not his problem.
// One row each: the name on the left, the control on the right.
import { SETTINGS_LIMITS, type ServerSettings } from "../../../shared/src/protocol.js";
import { VERSION } from "../../../shared/src/version.js";

import { agentCommand, onComputer, ownGpu } from "../logic/host-side.js";
import { throttle } from "../logic/throttle.js";
import { tokenNow } from "../logic/token.js";
import type { Updates } from "../logic/update.js";
import type { Api, SpeechUsage } from "../net/api.js";
import { strings } from "../strings.js";
import { fs } from "../strings.features.js";
import { about, agent } from "../strings.keys.js";
import { updateLine } from "./about.js";
import { button, h, Sheet } from "./dom.js";
import type { FeatureContext } from "./features.js";
import { statusDot } from "./kit.js";
import { MicTestView } from "./mic-test.js";
import { UnpairRow } from "./unpair.js";

export const THEME_KEY = "livepad.theme";
export const STRIP_KEY = "livepad.stripSide";

export type ThemePref = "system" | "light" | "dark";
export type StripPref = "right" | "left";

export function readPref<T extends string>(key: string, allowed: readonly T[], dflt: T): T {
  try {
    const v = localStorage.getItem(key) as T | null;
    return v && allowed.includes(v) ? v : dflt;
  } catch {
    return dflt;
  }
}

function segmented<T extends string>(name: string, label: string, values: readonly T[], labels: (v: T) => string, current: T, onPick: (v: T) => void): HTMLElement {
  const group = h("div", { class: "lp-seg", role: "radiogroup", "aria-label": label, "data-setting": name });
  const render = (cur: T) =>
    group.replaceChildren(
      ...values.map((v) =>
        button(
          labels(v),
          () => {
            render(v);
            onPick(v);
          },
          { role: "radio", "aria-checked": String(v === cur), "data-value": v },
        ),
      ),
    );
  render(current);
  return h("div", { class: "lp-field" }, h("span", {}, label), group);
}

function slider(name: string, label: string, min: number, max: number, step: number, value: number, show: (v: number) => string, onChange: (v: number) => void): HTMLElement {
  const input = h("input", { type: "range", min: String(min), max: String(max), step: String(step), value: String(value), "aria-label": label, "data-setting": name });
  const out = h("output", { class: "lp-tnum lp-dim" }, show(value));
  input.addEventListener("input", () => {
    out.textContent = show(Number(input.value));
    onChange(Number(input.value));
  });
  return h("label", { class: "lp-field lp-field-range" }, h("span", {}, label), out, input);
}

/** [more]: what it costs, under the name */
function toggle(name: string, label: string, more: string, on: boolean, onChange: (v: boolean) => void): HTMLElement {
  const input = h("input", { type: "checkbox", role: "switch", "data-setting": name });
  input.checked = on;
  input.addEventListener("change", () => onChange(input.checked));
  return h("label", { class: "lp-field lp-toggle" }, h("span", {}, label, more ? h("small", {}, more) : null), input);
}

/** The command that connects Claude Code, to copy or to select. */
function agentRow(command: string): HTMLElement {
  const copy = button(agent.copy, () => {
    void navigator.clipboard.writeText(command).then(
      () => (copy.textContent = agent.copied),
      () => getSelection()?.selectAllChildren(line),
    );
  }, { class: "lp-outline", id: "lp-agent-copy" });
  const line = h("code", { id: "lp-agent-command" }, command);
  return h("div", { class: "lp-field lp-agent" }, h("span", {}, agent.title, h("small", {}, agent.how)), "clipboard" in navigator ? copy : null, line);
}

export class Settings {
  readonly sheet = new Sheet("lp-settings", fs.settings.title);
  private server: ServerSettings | null = null;
  private failed = false;
  private usage: SpeechUsage | null = null;
  private pending: Partial<ServerSettings> = {};
  private micTest = new MicTestView(() => this.ctx.state()?.speechAvailable !== false, () => `${this.ctx.baseUrl.replace(/^http/, "ws")}/ws/mic-test?token=${encodeURIComponent(tokenNow(this.ctx.token))}`, () => this.go.keys());
  private unpair: UnpairRow;
  private name = "";
  private flush = throttle(() => void this.push(), 400);

  constructor(
    private ctx: FeatureContext,
    private api: Api,
    private go: { names(): void; keys(): void; about(): void },
    private updates: Updates,
    private onStripSide: (v: StripPref) => void,
  ) {
    this.unpair = new UnpairRow(api);
    this.sheet.onClose = () => this.micTest.stop();
  }

  open(): void {
    this.server = this.ctx.state()?.settings ?? this.server;
    this.unpair.reset();
    this.sheet.open();
    this.render();
    void this.load();
    // the only time it is looked for without a click, and once a day at most
    void this.updates.look(false).then((r) => r === "newer" && this.sheet.isOpen && !document.getElementById("lp-update") && this.render());
  }

  onSettings(s: ServerSettings): void {
    this.server = s;
    if (this.sheet.isOpen && !this.sheet.body.contains(document.activeElement)) this.render();
  }

  private async load(): Promise<void> {
    try {
      this.server = await this.api.settings();
      this.failed = false;
    } catch {
      this.failed = !this.server;
    }
    this.name = await this.api.computerName().catch(() => "");
    // an older server has no usage route: the line stays away
    this.usage = await this.api.speechUsage().catch(() => null);
    if (this.sheet.isOpen) this.render();
  }

  private set(patch: Partial<ServerSettings>): void {
    Object.assign(this.pending, patch);
    if (this.server) Object.assign(this.server, patch);
    this.flush();
  }

  private async push(): Promise<void> {
    const patch = this.pending;
    this.pending = {};
    try {
      this.server = await this.api.putSettings(patch);
    } catch {
      this.ctx.toast(fs.settings.unavailable, "warn");
    }
  }

  private render(): void {
    if (this.micTest.running) return; // it lives in here
    const s = this.server;
    const group = (title: string, ...rows: (HTMLElement | null | false | undefined)[]) => h("section", { class: "lp-set" }, h("h3", { class: "lp-group" }, title), ...rows.filter((x): x is HTMLElement => !!x));
    const row = (label: string, run: () => void, id: string) => h("div", { class: "lp-field" }, h("span", {}, label), button(fs.settings.open, run, { class: "lp-outline", id }));
    const go = (f: () => void) => () => {
      this.sheet.close();
      f();
    };
    const st = this.ctx.state();
    const up = this.ctx.conn.connected;
    const gpu = ownGpu(st);
    const update = updateLine(this.updates);
    const command = agentCommand(this.ctx.baseUrl);
    const usage = this.usage?.since ? h("p", { class: "lp-empty", id: "lp-speech-usage" }, `${fs.settings.speechUsed(this.usage.monthHours, this.usage.monthAud)} ${fs.settings.speechLeft(this.usage.creditLeftAud, this.usage.daysLeft ?? 0)}`) : null;
    this.sheet.body.replaceChildren(
      ...(!s && this.failed ? [h("p", { class: "lp-empty", role: "status" }, fs.settings.unavailable)] : []),
      h(
        "section",
        { class: "lp-set lp-set-first" },
        h("div", { class: "lp-field" }, h("span", {}, fs.settings.keys, st?.picturesAvailable === undefined ? null : h("small", { id: "lp-keys-state" }, st.picturesAvailable ? fs.settings.keysOn : fs.settings.keysOff)), button(fs.settings.open, () => this.go.keys(), { class: "lp-outline", id: "lp-open-keys" })),
      ),
      group(
        fs.settings.drawing,
        s && slider("penIdleMs", fs.settings.penIdle, SETTINGS_LIMITS.penIdleMs[0], SETTINGS_LIMITS.penIdleMs[1], 100, s.penIdleMs, fs.settings.penIdleValue, (v) => this.set({ penIdleMs: v })),
        segmented("stripSide", fs.settings.stripSide, ["left", "right"] as const, (v) => fs.settings.sides[v]!, readPref<StripPref>(STRIP_KEY, ["right", "left"], "right"), (v) => {
          localStorage.setItem(STRIP_KEY, v);
          this.onStripSide(v);
        }),
      ),
      ...(s
        ? [
            group(
              fs.settings.pictures,
              segmented("options", fs.settings.options, ["2", "3", "4"] as const, (v) => v, String(s.options) as "2" | "3" | "4", (v) => this.set({ options: Number(v) as 2 | 3 | 4 })),
              slider("capSessionAud", fs.settings.capSession, 0.5, SETTINGS_LIMITS.capSessionAud[1], 0.5, s.capSessionAud, fs.settings.aud, (v) => this.set({ capSessionAud: v })),
              slider("capDayAud", fs.settings.capDay, 1, SETTINGS_LIMITS.capDayAud[1], 1, s.capDayAud, fs.settings.aud, (v) => this.set({ capDayAud: v })),
              gpu && toggle("warmOnOpen", fs.settings.warmOnOpen, "", s.warmOnOpen, (v) => this.set({ warmOnOpen: v })),
              gpu && toggle("secondGpu", fs.settings.secondGpu, fs.settings.secondGpuCost, s.secondGpu, (v) => this.set({ secondGpu: v })),
            ),
          ]
        : []),
      group(
        fs.settings.speech,
        this.micTest.el,
        s && toggle("speechCleanup", fs.settings.speechCleanup, fs.settings.speechCleanupCost, s.speechCleanup !== false, (v) => this.set({ speechCleanup: v })),
        row(fs.settings.names, () => this.go.names(), "lp-open-names"),
        usage,
      ),
      group(
        fs.settings.computers,
        h("div", { class: "lp-field" }, h("span", {}, this.name || fs.settings.thisComputer), h("span", { class: "lp-state lp-dim" }, statusDot(up ? "ok" : "warn"), up ? strings.connected : strings.offline)),
        row(strings.pair.button, go(() => document.getElementById("pair")?.click()), "lp-pair-phone"),
        onComputer() ? this.unpair.el : null,
        command ? agentRow(command) : null,
      ),
      group(
        fs.settings.app,
        segmented("theme", fs.settings.theme, ["system", "light", "dark"] as const, (v) => fs.settings.themes[v]!, readPref<ThemePref>(THEME_KEY, ["system", "light", "dark"], "system"), (v) => {
          localStorage.setItem(THEME_KEY, v);
          window.dispatchEvent(new CustomEvent("livepad:theme", { detail: v }));
        }),
        h("div", { class: "lp-field" }, h("span", {}, about.open, h("small", {}, `${about.version} ${VERSION}`, update ? " " : null, update)), button(fs.settings.open, () => this.go.about(), { class: "lp-outline", id: "lp-open-about" })),
      ),
    );
  }
}
