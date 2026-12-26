// Export: the current page as PNG in three layerings (decision 14), and
// "Copy image" where the browser allows it.
import type { ExportLayers } from "../net/api.js";
import type { Api } from "../net/api.js";
import { fs } from "../strings.features.js";
import { button, downloadBlob, h, safeFileName, Sheet } from "./dom.js";
import type { FeatureContext } from "./features.js";

export class Exporter {
  readonly sheet = new Sheet("lp-export", fs.exporter.title);

  constructor(
    private ctx: FeatureContext,
    private api: Api,
  ) {}

  private pageId: string | undefined;

  /** [pageId]: another page than the open one. */
  open(pageId?: string): void {
    this.pageId = pageId;
    const rows: [ExportLayers, string][] = [
      ["all", fs.exporter.all],
      ["ink", fs.exporter.ink],
      ["image", fs.exporter.image],
    ];
    const list = h("div", { class: "lp-list" }, ...rows.map(([layers, label]) => button(label, () => void this.download(layers), { class: "lp-row", "data-export": layers })));
    const canCopy = typeof ClipboardItem !== "undefined" && !!navigator.clipboard?.write;
    const copy = canCopy ? button(fs.exporter.copy, () => void this.copy(), { class: "lp-row", "data-export": "copy" }) : h("p", { class: "lp-empty" }, fs.exporter.noClipboard);
    this.sheet.body.replaceChildren(list, h("div", { class: "lp-list" }, copy));
    this.sheet.open();
  }

  private where(): { sid: string; pageId: string; name: string } | null {
    const s = this.ctx.state();
    if (!s) return null;
    const i = Math.max(0, s.pages.findIndex((p) => p.id === (this.pageId ?? s.currentPageId)));
    const page = s.pages[i]!;
    return { sid: s.id, pageId: page.id, name: safeFileName(`${s.title} ${page.title ?? `page ${i + 1}`}`) };
  }

  async download(layers: ExportLayers): Promise<void> {
    const w = this.where();
    if (!w) return;
    const page = this.ctx.state()?.pages.find((p) => p.id === w.pageId);
    if (layers === "image" && !page?.underlay && !page?.refImage) return this.ctx.toast(fs.exporter.noImage, "info");
    try {
      const blob = await this.api.exportBlob(w.sid, w.pageId, layers);
      downloadBlob(blob, `${w.name}-${layers}.png`);
    } catch {
      this.ctx.toast(fs.exporter.failed, "warn");
    }
  }

  async copy(): Promise<void> {
    const w = this.where();
    if (!w) return;
    try {
      // the promise form keeps the user gesture alive in Safari
      const blob = this.api.exportBlob(w.sid, w.pageId, "all");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      this.ctx.toast(fs.exporter.copied);
    } catch {
      this.ctx.toast(fs.exporter.noClipboard, "warn");
    }
  }
}
