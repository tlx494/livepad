// About (round 8): the version, a check for a newer one, and the open source licences of what the page and the
// server hold (licences.json, made at build time by licences.mjs).
import { UPDATE_PAGE, type Updates } from "../logic/update.js";
import { about } from "../strings.keys.js";
import { button, h, Sheet } from "./dom.js";
import { outLink } from "./keys.js";

interface Licences {
  parts: { name: string; version: string; licence: string; where: "app" | "server"; text: number }[];
  texts: string[];
}

/** "1.1.0 is available", and where it is; null when this is the newest known. */
export function updateLine(updates: Updates): HTMLElement | null {
  const v = updates.available;
  return v ? outLink(about.available(v), UPDATE_PAGE, { id: "lp-update" }) : null;
}

export class AboutSheet {
  readonly sheet = new Sheet("lp-about", about.title);
  private list: Licences | null = null;

  constructor(
    private version: string,
    private updates: Updates,
    private load: () => Promise<Licences> = async () => (await (await fetch("/licences.json")).json()) as Licences,
  ) {}

  open(): void {
    const answer = h("span", { class: "lp-dim", role: "status" });
    const look = button(
      about.look,
      () => {
        look.disabled = true;
        answer.replaceChildren(about.looking);
        void this.updates.look(true).then((r) => {
          look.disabled = false;
          answer.replaceChildren(updateLine(this.updates) ?? (r === "noAnswer" ? about.noAnswer : about.newest));
        });
      },
      { class: "lp-outline", id: "lp-look" },
    );
    const known = updateLine(this.updates);
    if (known) answer.append(known);
    const list = h("section", { class: "lp-set", id: "lp-licences" }, h("h3", { class: "lp-group" }, about.licences));
    this.sheet.body.replaceChildren(
      h(
        "section",
        { class: "lp-set" },
        h("div", { class: "lp-field" }, h("span", {}, about.version), h("span", { class: "lp-tnum", id: "lp-version" }, this.version)),
        h("div", { class: "lp-field" }, h("span", {}, outLink(about.site, UPDATE_PAGE)), look),
        h("p", { class: "lp-about-said" }, answer),
        h("p", { class: "lp-empty lp-about-asks" }, about.asks),
      ),
      list,
    );
    this.sheet.open();
    void this.licences(list);
  }

  private async licences(into: HTMLElement): Promise<void> {
    try {
      this.list ??= await this.load();
    } catch {
      into.append(h("p", { class: "lp-empty" }, about.licencesFailed));
      return;
    }
    const { parts, texts } = this.list;
    into.append(h("p", { class: "lp-empty" }, about.licencesOf(parts.length)));
    for (const where of ["app", "server"] as const) {
      into.append(h("h4", { class: "lp-lic-where" }, about.groups[where]!));
      for (const p of parts.filter((x) => x.where === where)) {
        const d = h("details", { class: "lp-lic" }, h("summary", {}, h("span", {}, p.name), h("span", { class: "lp-dim lp-tnum" }, [p.version, p.licence].filter(Boolean).join(", "))));
        // the text goes in when it is asked for: a hundred of them at once would be a slow page
        d.addEventListener("toggle", () => d.open && d.childElementCount === 1 && d.append(h("pre", {}, texts[p.text] ?? about.noText)));
        into.append(d);
      }
    }
    into.append(h("p", { class: "lp-empty lp-lic-more" }, about.desktopMore));
  }
}
