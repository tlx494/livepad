// "New design" asks one thing: Blank, or From a picture (decision 7). A picture can be picked, pasted or
// dropped on it.
import { dateTitle } from "../logic/gallery.js";
import type { Api } from "../net/api.js";
import { fs } from "../strings.features.js";
import { h } from "./dom.js";
import type { FeatureContext } from "./features.js";
import type { Importer } from "./importer.js";
import { icon, popoverAbove, type IconName } from "./kit.js";

export class NewDesign {
  private close: (() => void) | null = null;

  constructor(
    private ctx: FeatureContext,
    private api: Api,
    private importer: Importer,
    private fail: (e: unknown) => void,
    private opened: () => void,
  ) {}

  open(anchor: HTMLElement): void {
    if (this.close) return this.close();
    const choice = (id: string, name: IconName, label: string, run: () => void) => {
      const b = h("button", { type: "button", class: "lp-choice", id }, icon(name, 32), h("span", {}, label));
      b.addEventListener("click", run);
      return b;
    };
    const picture = choice("lp-new-picture", "image", fs.create.picture, () => this.importer.choose((files) => void this.make(files)));
    const box = h("div", { class: "lp-choices", role: "group", "aria-label": fs.create.title }, choice("lp-new-blank", "page", fs.create.blank, () => void this.make()), picture);
    const undo = this.importer.takeOver((files) => void this.make(files), box);
    this.close = popoverAbove(anchor, box, () => {
      this.close = null;
      undo();
    });
    box.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }

  /** Make the design, open it, and put the pictures on its page. */
  async make(files: File[] = []): Promise<void> {
    this.close?.();
    const pictures = files.filter((f) => f.type.startsWith("image/"));
    if (files.length && !pictures.length) return this.ctx.toast(fs.importer.notImage, "warn");
    try {
      const { id } = await this.api.createSession(dateTitle(new Date()), this.ctx.state()?.project);
      this.opened();
      await this.ctx.joinSession(id);
      if (pictures.length) await this.importer.insert(pictures, { large: true });
    } catch (e) {
      this.fail(e);
    }
  }
}
