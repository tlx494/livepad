// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { editInPlace } from "../src/ui/dom.js";
import { closeMenus, menuButton, menuOn, openMenu, tidy } from "../src/ui/menu.js";

afterEach(() => {
  closeMenus();
  document.body.replaceChildren();
});
const item = (id: string, run = () => {}) => ({ id, label: id, run });
const key = (el: Element, k: string) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
const menu = () => document.querySelector<HTMLElement>(".lp-menu-open");

describe("menus", () => {
  it("leave no line at an end or beside another when entries are left out", () => {
    expect(tidy([null, false, item("a"), null, undefined, null, item("b"), null]).map((x) => x?.id ?? "-")).toEqual(["a", "-", "b"]);
  });
  it("run the entry and close, with the keyboard back where it was", () => {
    const b = document.body.appendChild(document.createElement("button"));
    b.focus();
    const run = vi.fn();
    openMenu(b, "Things", [item("a", run)]);
    key(menu()!, "ArrowDown");
    (document.activeElement as HTMLElement).click();
    expect(run).toHaveBeenCalledOnce();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(b);
  });
  it("move by arrow keys, round the ends, and Escape closes", () => {
    openMenu({ x: 0, y: 0 }, "Things", [item("a"), null, item("b")]);
    key(menu()!, "ArrowUp");
    expect(document.activeElement?.textContent).toBe("b");
    key(menu()!, "ArrowDown");
    expect(document.activeElement?.textContent).toBe("a");
    key(menu()!, "Escape");
    expect(menu()).toBeNull();
  });
  it("the arrow that opened a menu closes it", () => {
    const b = document.body.appendChild(menuButton("expand", "Design menu", () => [item("a")]));
    b.click();
    expect(b.getAttribute("aria-expanded")).toBe("true");
    b.click();
    expect(menu()).toBeNull();
  });
  it("right-click opens it, but a text field keeps the system's own", () => {
    const d = document.body.appendChild(document.createElement("div"));
    const i = d.appendChild(document.createElement("input"));
    menuOn(d, "Things", () => [item("a")]);
    i.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(menu()).toBeNull();
    d.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(menu()).not.toBeNull();
  });
});

describe("a name edited in place", () => {
  const start = (save = vi.fn(), done = vi.fn()) => {
    const el = document.body.appendChild(document.createElement("button"));
    el.textContent = "Old";
    editInPlace(el, "Old", "Rename", save, done);
    return { el, save, done, input: document.querySelector("input")! };
  };
  it("has all of it selected, and Enter saves", () => {
    const { el, save, done, input } = start();
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 3]);
    expect(el.hidden).toBe(true);
    input.value = " New ";
    key(input, "Enter");
    expect(save).toHaveBeenCalledExactlyOnceWith("New");
    expect(done).toHaveBeenCalledOnce();
    expect(el.hidden).toBe(false);
  });
  it("a click elsewhere saves; Escape does not", () => {
    const a = start();
    a.input.value = "Blur";
    a.input.dispatchEvent(new FocusEvent("blur"));
    expect(a.save).toHaveBeenCalledWith("Blur");
    document.body.replaceChildren();
    const b = start();
    b.input.value = "Nope";
    key(b.input, "Escape");
    expect(b.save).not.toHaveBeenCalled();
  });
  it("empty or unchanged keeps the old name", () => {
    for (const v of ["", "   ", "Old"]) {
      const { save, input } = start();
      input.value = v;
      key(input, "Enter");
      expect(save).not.toHaveBeenCalled();
      document.body.replaceChildren();
    }
  });
});
