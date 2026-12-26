// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { Api, NameEntry } from "../src/net/api.js";
import type { FeatureContext } from "../src/ui/features.js";
import { Names } from "../src/ui/names.js";

const tick = () => new Promise((r) => setTimeout(r, 0));

/** An Api whose answers come when the test says so. */
function setup(stored: NameEntry[]) {
  Element.prototype.scrollIntoView = () => {};
  const waiting: (() => void)[] = [];
  const puts: NameEntry[][] = [];
  const later = <T>(v: () => T) => new Promise<T>((r) => waiting.push(() => r(v())));
  const api = {
    names: () => later(() => stored),
    putNames: (_p: string, next: NameEntry[]) => {
      puts.push(next);
      return later(() => next);
    },
    nameImageUrl: () => "",
  } as unknown as Api;
  const ctx = { state: () => ({ project: "game" }), toast: () => {} } as unknown as FeatureContext;
  const names = new Names(ctx, api);
  document.body.replaceChildren(names.sheet.el);
  names.open();
  const answer = async () => {
    waiting.splice(0).forEach((f) => f());
    await tick();
  };
  const q = <T extends HTMLElement>(s: string) => names.sheet.el.querySelector<T>(s);
  return { names, answer, puts, q };
}

describe("the names sheet", () => {
  it("offers no field before the list is there, so an early Add cannot replace the list", async () => {
    const s = setup([{ name: "Old man" }, { name: "Girl" }]);
    expect(s.q("#lp-name-new")).toBeNull();
    await s.answer();
    s.q<HTMLInputElement>("#lp-name-new")!.value = "Dog";
    s.q<HTMLFormElement>(".lp-name-add")!.requestSubmit();
    expect(s.puts[0]!.map((n) => n.name)).toEqual(["Old man", "Girl", "Dog"]);
  });

  it("keeps what is being typed when a save comes back", async () => {
    const s = setup([{ name: "Old man" }, { name: "Girl" }]);
    await s.answer();
    const first = s.q<HTMLTextAreaElement>('[data-name="Old man"] .lp-name-looks')!;
    first.focus();
    first.value = "grey coat";
    const second = () => s.q<HTMLTextAreaElement>('[data-name="Girl"] .lp-name-looks')!;
    second().focus(); // leaving the first one saves it
    expect(s.puts[0]![0]!.looks).toBe("grey coat");
    second().focus();
    second().value = "red scarf";
    await s.answer();
    expect(second().value).toBe("red scarf");
    expect(document.activeElement).toBe(second());
    second().blur();
    expect(s.puts[1]!.map((n) => n.looks)).toEqual(["grey coat", "red scarf"]);
  });
});
