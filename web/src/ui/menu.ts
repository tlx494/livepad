// One kind of menu everywhere (round 5 W): from a small arrow or "⋯" beside a thing, and on right-click on it.
// An entry that cannot work now is left out by whoever builds the list.
import { h, icon, type IconName } from "./kit.js";

export interface MenuItem {
  id: string;
  label: string;
  icon?: IconName;
  danger?: boolean;
  /** a tick in place of the icon: the one in use */
  checked?: boolean;
  run(): void;
}
/** null draws a line; undefined and false are left out */
export type MenuList = (MenuItem | null | undefined | false)[];

let open: { el: HTMLElement; anchor: HTMLElement | null; close: () => void } | null = null;

export function closeMenus(): boolean {
  if (!open) return false;
  open.close();
  return true;
}

/** Lines at the ends and doubled ones go, so a list can leave entries out without thinking of them. */
export function tidy(list: MenuList): (MenuItem | null)[] {
  const out: (MenuItem | null)[] = [];
  for (const x of list) {
    if (x === undefined || x === false) continue;
    if (x === null && (out.length === 0 || out.at(-1) === null)) continue;
    out.push(x);
  }
  while (out.at(-1) === null) out.pop();
  return out;
}

export function openMenu(at: HTMLElement | { x: number; y: number }, label: string, list: MenuList): void {
  const anchor = at instanceof HTMLElement ? at : null;
  const again = !!anchor && open?.anchor === anchor;
  closeMenus();
  if (again) return; // the arrow closes what it opened
  const items = tidy(list);
  if (!items.length) return;
  const before = document.activeElement as HTMLElement | null;
  const el = h("div", { class: "lp-menu lp-menu-open", role: "menu", "aria-label": label });
  for (const it of items) {
    if (!it) {
      el.append(h("hr"));
      continue;
    }
    const b = h("button", { type: "button", role: it.checked === undefined ? "menuitem" : "menuitemradio", class: `lp-menu-item${it.danger ? " lp-danger" : ""}`, "data-menu": it.id });
    if (it.checked !== undefined) b.setAttribute("aria-checked", String(it.checked));
    if (it.checked) b.append(icon("check", 18));
    else if (it.icon) b.append(icon(it.icon, 18));
    else b.append(h("span", { class: "lp-menu-gap" }));
    b.append(h("span", {}, it.label));
    b.onclick = () => {
      close();
      it.run();
    };
    el.append(b);
  }
  document.body.append(el);
  const w = el.offsetWidth;
  const tall = el.offsetHeight;
  const r = anchor?.getBoundingClientRect();
  const x = r ? r.left : (at as { x: number }).x;
  const below = r ? r.bottom + 4 : (at as { y: number }).y;
  const above = r ? r.top - tall - 4 : below - tall;
  const y = below + tall > window.innerHeight - 8 && above >= 8 ? above : Math.max(8, Math.min(below, window.innerHeight - tall - 8));
  el.style.left = `${Math.max(8, Math.min(x, window.innerWidth - w - 8))}px`;
  el.style.top = `${y}px`;
  anchor?.setAttribute("aria-expanded", "true");

  const onDown = (e: Event) => {
    if (!el.contains(e.target as Node) && !anchor?.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    const rows = [...el.querySelectorAll<HTMLElement>("button")];
    const i = rows.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape" || e.key === "Tab") close();
    else if (e.key === "ArrowDown") rows[(i + 1) % rows.length]?.focus();
    else if (e.key === "ArrowUp") rows[i < 0 ? rows.length - 1 : (i + rows.length - 1) % rows.length]?.focus();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const close = () => {
    if (open?.el !== el) return;
    open = null;
    // what the menu does next may want the keyboard: give it back first
    if (el.contains(document.activeElement)) before?.focus?.({ preventScroll: true });
    el.remove();
    anchor?.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", close);
    window.removeEventListener("resize", close);
  };
  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", close);
  window.addEventListener("resize", close);
  open = { el, anchor, close };
  el.tabIndex = -1;
  el.focus({ preventScroll: true });
}

/** The same list on right-click (and the menu key) on [el]. A text field keeps the system's own menu. */
export function menuOn(el: HTMLElement, label: string, list: (e: MouseEvent) => MenuList): void {
  el.addEventListener("contextmenu", (e) => {
    if ((e.target as HTMLElement).closest("input, textarea, [contenteditable]")) return;
    e.preventDefault();
    e.stopPropagation();
    openMenu({ x: e.clientX, y: e.clientY }, label, list(e));
  });
}

/** The small visible way to the same menu. */
export function menuButton(name: IconName, label: string, list: () => MenuList, attrs: Record<string, string> = {}): HTMLButtonElement {
  const b = h("button", { type: "button", class: "lp-menu-btn", "aria-label": label, title: label, "aria-haspopup": "menu", "aria-expanded": "false", ...attrs });
  b.append(icon(name, 18));
  b.onclick = (e) => {
    e.stopPropagation();
    openMenu(b, label, list());
  };
  return b;
}
