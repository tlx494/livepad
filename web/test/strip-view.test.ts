// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SlotView } from "../src/logic/strip.js";
import { strings } from "../src/strings.js";
import { StripView } from "../src/ui/strip.js";

const v = (image: string, o: Partial<SlotView> = {}): SlotView => ({ slot: 0, optionId: image, image, pending: false, failed: false, source: "gen", ...o });
const make = () => {
  const act = { imageUrl: (p: string) => `/img/${p}`, pick: vi.fn(), refine: vi.fn(), menu: vi.fn(() => []) };
  const s = new StripView(act);
  document.body.replaceChildren(s.el);
  return { s, act, src: () => s.el.querySelector("img")?.dataset.src };
};
const loaded = (img: HTMLImageElement) => Object.defineProperty(img, "naturalWidth", { value: 100 });

describe("the strip's pictures", () => {
  let t: ReturnType<typeof make>;
  beforeEach(() => {
    t = make();
    t.s.render([v("a")], undefined, "", "");
    loaded(t.s.el.querySelector("img")!);
  });

  it("the old picture stays until the new one has loaded, however often the strip is drawn meanwhile", () => {
    const made: HTMLImageElement[] = [];
    const real = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      const e = real(tag);
      if (tag === "img") made.push(e as HTMLImageElement);
      return e;
    }) as typeof document.createElement);
    t.s.render([v("b")], undefined, "", "");
    t.s.render([v("b", { pending: true })], undefined, "", "");
    t.s.render([v("b")], "b", "", "");
    expect(t.src()).toBe("/img/a");
    expect(made).toHaveLength(1);
    loaded(made[0]!).dispatchEvent(new Event("load"));
    expect(t.src()).toBe("/img/b");
    vi.restoreAllMocks();
  });

  it("draws nothing again when nothing changed, and keeps the focus when something did", () => {
    const cell = t.s.el.querySelector<HTMLElement>(".thumb")!;
    t.s.render([v("a")], undefined, "", "");
    expect(cell.isConnected).toBe(true);
    cell.focus();
    t.s.render([v("a")], "a", "", "");
    expect(cell.isConnected).toBe(false);
    expect((document.activeElement as HTMLElement).dataset.slot).toBe("0");
  });

  it("a click on the option under the drawing takes it out, a click on another puts it in", () => {
    t.s.el.querySelector<HTMLElement>(".thumb")!.click();
    expect(t.act.pick).toHaveBeenLastCalledWith("a");
    t.s.render([v("a")], "a", "", "");
    t.s.el.querySelector<HTMLElement>(".thumb")!.click();
    expect(t.act.pick).toHaveBeenLastCalledWith(null);
  });

  it("says why nothing is there: the empty line, a cold GPU, a round that failed", () => {
    t.s.render([], undefined, "Live is off.", "");
    expect(t.s.el.textContent).toBe("Live is off.");
    const wait = (slot: number): SlotView => ({ slot, pending: true, failed: false });
    t.s.render([wait(0), wait(1)], undefined, "", "GPU warming, 36 s left");
    t.s.render([wait(0), wait(1)], undefined, "", "GPU warming, 35 s left");
    expect(t.s.el.textContent).toBe("GPU warming, 35 s left");
    t.s.render([{ slot: 0, pending: false, failed: true }], undefined, "", "");
    expect(t.s.el.textContent).toBe(strings.allFailed);
  });
});
