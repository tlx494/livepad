// Pictures put on the open page (decision 8): from a file, pasted, or dropped from the Finder or another web
// page. One lands where he lets go and becomes part of that page. While he drags, an outline on the page says
// it will take it.
import type { PlacedImage } from "../../../shared/src/protocol.js";
import { droppedUrl, firstPlace, firstSize, topZ } from "../logic/pictures.js";
import { isTextTarget } from "../logic/shortcuts.js";
import type { Api } from "../net/api.js";
import { strings } from "../strings.js";
import { fs } from "../strings.features.js";
import { newId } from "./canvas.js";
import { h } from "./dom.js";
import type { FeatureContext } from "./features.js";

type P = { x: number; y: number };

export class Importer {
  readonly input = h("input", { type: "file", accept: "image/*", hidden: "", id: "lp-import-file", multiple: "" });
  readonly dropHint = h("div", { class: "lp-drop", hidden: "", "aria-hidden": "true" });
  private chosen: ((files: File[]) => void) | null = null;
  /** the New design panel takes what is pasted or dropped while it is open */
  private other: { take: (files: File[]) => void; el: HTMLElement } | null = null;

  constructor(
    private ctx: Pick<FeatureContext, "canvas" | "state" | "toast" | "local" | "conn">,
    private api: Pick<Api, "addImage">,
    private placed: (id: string) => void,
    /** the window that listens: the pop out has its own */
    window: Window = globalThis.window,
  ) {
    const document = window.document;
    this.input.addEventListener("change", () => {
      const files = [...(this.input.files ?? [])];
      this.input.value = "";
      if (files.length) this.chosen?.(files);
      this.chosen = null;
    });
    let gone: ReturnType<typeof setTimeout> | undefined;
    const ours = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].some((t) => t === "Files" || t === "text/uri-list");
    // the whole window takes the drop: let go beside the page, a browser would open the file and leave the design
    window.addEventListener("dragover", (e) => {
      if (!ours(e) || isTextTarget(e.target as HTMLElement | null)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      clearTimeout(gone);
      gone = setTimeout(() => this.hint(false), 250); // dragover keeps coming while he is over the window
      this.hint(true);
    });
    window.addEventListener("drop", (e) => {
      if (!ours(e) || isTextTarget(e.target as HTMLElement | null)) return;
      e.preventDefault();
      clearTimeout(gone);
      this.hint(false);
      const over = (e.target as HTMLElement).closest?.(".stage, .lp-ov") ? this.point(e) : undefined;
      const files = [...(e.dataTransfer?.files ?? [])];
      const url = files.length ? null : droppedUrl((t) => e.dataTransfer?.getData(t) ?? "");
      void this.dropped(files, url, over);
    });
    document.addEventListener("paste", (e) => {
      if (isTextTarget(document.activeElement as HTMLElement | null)) return;
      const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
      if (!files.length) return;
      e.preventDefault();
      this.take(files);
    });
  }

  private point(e: MouseEvent): P {
    const r = this.ctx.canvas.element.getBoundingClientRect();
    return this.ctx.canvas.vp.toPage(e.clientX - r.left, e.clientY - r.top);
  }

  private pageH(): number {
    const s = this.ctx.state();
    return 1000 / (s?.pages.find((p) => p.id === s.currentPageId)?.aspect ?? 0.75);
  }

  /** The outline: on the page, or on the panel that will take it. */
  private hint(on: boolean): void {
    if (on) {
      const { element, vp } = this.ctx.canvas;
      const c = element.getBoundingClientRect();
      const r = this.other ? this.other.el.getBoundingClientRect() : { left: c.left + vp.ox, top: c.top + vp.oy, width: 1000 * vp.scale, height: this.pageH() * vp.scale };
      Object.assign(this.dropHint.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    }
    this.dropHint.hidden = !on;
  }

  private take(files: File[], at?: P): void {
    if (this.other) this.other.take(files);
    else void this.insert(files, { at });
  }

  private async dropped(files: File[], url: string | null, at?: P): Promise<void> {
    if (files.length) return this.take(files, at);
    if (!url) return this.ctx.toast(fs.importer.notImage, "warn");
    try {
      // a page that does not share its pictures with other sites refuses this
      const blob = await (await fetch(url)).blob();
      if (!blob.type.startsWith("image/")) throw new Error(blob.type);
      this.take([new File([blob], "picture", { type: blob.type })], at);
    } catch {
      this.ctx.toast(fs.importer.refusedByPage, "warn");
    }
  }

  takeOver(take: (files: File[]) => void, el: HTMLElement): () => void {
    this.other = { take, el };
    return () => (this.other = null);
  }

  choose(then: (files: File[]) => void): void {
    this.chosen = then;
    this.input.click();
  }

  pick(at?: P): void {
    this.choose((files) => void this.insert(files, { at }));
  }

  /** Paste from a menu: the browser may ask him first. */
  async paste(at?: P): Promise<void> {
    try {
      const files: File[] = [];
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith("image/"));
        if (type) files.push(new File([await item.getType(type)], "picture", { type }));
      }
      if (files.length) await this.insert(files, { at });
      else this.ctx.toast(fs.importer.nothingToPaste);
    } catch {
      this.ctx.toast(fs.importer.pasteKeys);
    }
  }

  async insert(files: File[], o: { at?: P | undefined; large?: boolean } = {}): Promise<void> {
    if (this.ctx.local) return this.ctx.toast(strings.need.picture, "warn");
    const s = this.ctx.state();
    const pictures = files.filter((f) => f.type.startsWith("image/"));
    if (!s) return;
    if (pictures.length < files.length) this.ctx.toast(fs.importer.notImage, "warn");
    const pageId = s.currentPageId; // the page he let go over, also when he turns it meanwhile
    const pageH = this.pageH();
    for (const [n, f] of pictures.entries()) {
      try {
        const up = await this.api.addImage(s.id, await plain(f));
        const now = this.ctx.state();
        if (now?.id !== s.id) return;
        const image: PlacedImage = {
          id: newId("im"),
          pageId,
          image: up.image,
          ...firstPlace(o.at, n, pageH),
          ...firstSize(up, pageH, o.large),
          rot: 0,
          z: topZ((now.images ?? []).filter((i) => i.pageId === pageId)),
          t: Math.round(this.ctx.conn.clock.now()),
        };
        this.ctx.conn.send({ v: 1, type: "image.add", image });
        if (now.currentPageId === pageId) this.placed(image.id);
      } catch (e) {
        this.ctx.toast(e instanceof TypeError ? fs.offline.unreachable : fs.importer.failed, "warn");
      }
    }
  }
}

/** What the computer may not read (HEIC from an iPhone) as PNG, where this browser can. */
async function plain(f: File): Promise<Blob> {
  if (/^image\/(png|jpeg|webp|gif|svg\+xml)$/.test(f.type)) return f;
  try {
    const bmp = await createImageBitmap(f);
    const c = h("canvas", { width: String(bmp.width), height: String(bmp.height) });
    c.getContext("2d")!.drawImage(bmp, 0, 0);
    return (await new Promise<Blob | null>((r) => c.toBlob(r, "image/png"))) ?? f;
  } catch {
    return f;
  }
}
