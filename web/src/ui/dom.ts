// Small DOM helpers for the feature panels: element builder and the sheet
// (one open at a time: a side panel in wide windows, full screen on a phone).
import { fs } from "../strings.features.js";

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string | undefined> = {}, ...children: (Node | string | null | undefined | false)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) e.setAttribute(k, v);
  for (const c of children) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}

export function button(label: string, onClick: (e: MouseEvent) => void, attrs: Record<string, string | undefined> = {}): HTMLButtonElement {
  const b = h("button", { type: "button", ...attrs }, label);
  b.addEventListener("click", onClick);
  return b;
}

export class Sheet {
  private static current: Sheet | null = null;
  readonly el: HTMLElement;
  readonly body: HTMLElement;
  private titleEl: HTMLElement;
  onClose: () => void = () => {};
  private before: HTMLElement | null = null;

  constructor(
    readonly id: string,
    title: string,
  ) {
    this.titleEl = h("h2", { id: `${id}-title` }, title);
    this.body = h("div", { class: "lp-sheet-body" });
    const close = button("×", () => this.close(), { class: "lp-icon", "aria-label": fs.close });
    this.el = h("section", { class: "lp-sheet", id, role: "dialog", "aria-labelledby": `${id}-title`, hidden: "" }, h("header", { class: "lp-sheet-head" }, this.titleEl, close), this.body);
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  setTitle(t: string): void {
    this.titleEl.textContent = t;
  }

  open(): void {
    if (Sheet.current && Sheet.current !== this) Sheet.current.close();
    if (Sheet.current !== this) this.before = document.activeElement as HTMLElement | null;
    Sheet.current = this;
    this.el.hidden = false;
    this.el.tabIndex = -1;
    this.el.focus({ preventScroll: true });
  }

  close(): void {
    if (this.el.hidden) return;
    // the keyboard goes back to what opened the sheet
    const back = this.el.contains(document.activeElement);
    this.el.hidden = true;
    if (back) this.before?.focus?.({ preventScroll: true });
    if (Sheet.current === this) Sheet.current = null;
    this.onClose();
  }

  static closeOpen(): boolean {
    if (!Sheet.current) return false;
    Sheet.current.close();
    return true;
  }
}

/**
 * A title turns into a field in the same place and size, all of it selected. Enter or a click elsewhere saves,
 * Escape puts the old name back, and an emptied field keeps it (decision 14). `done` runs when the field is gone.
 */
export function editInPlace(el: HTMLElement, value: string, label: string, save: (v: string) => void, done: () => void = () => {}): void {
  if (el.hidden) return;
  const look = getComputedStyle(el);
  const input = h("input", { type: "text", value, "aria-label": label, class: "lp-edit", maxlength: "200", spellcheck: "false" });
  Object.assign(input.style, { font: look.font, letterSpacing: look.letterSpacing, width: `${Math.max(96, Math.ceil(el.getBoundingClientRect().width) + 14)}px` });
  let over = false;
  const end = (keep: boolean) => {
    if (over) return;
    over = true;
    const v = input.value.trim();
    input.remove();
    el.hidden = false;
    if (keep && v && v !== value) save(v);
    done();
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") end(true);
    else if (e.key === "Escape") end(false);
    else return;
    e.preventDefault();
    el.focus?.();
  });
  input.addEventListener("blur", () => end(true));
  for (const t of ["click", "pointerdown", "contextmenu"] as const) input.addEventListener(t, (e) => e.stopPropagation());
  el.hidden = true;
  el.after(input);
  input.focus();
  input.select();
}

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function safeFileName(s: string): string {
  return s.replace(/[^\p{L}\p{N} _-]+/gu, "").trim().replace(/\s+/g, "-").slice(0, 60) || "livepad";
}
