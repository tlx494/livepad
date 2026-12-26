// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import type { KeysStatusResponse, KeyStatusLocal } from "../../shared/src/protocol.js";
import { Api } from "../src/net/api.js";
import { ks } from "../src/strings.keys.js";
import { KeysSheet } from "../src/ui/keys.js";

const KEY = "rpa_FAKEFAKEFAKEFAKEFAKE1a2b";
const unset: KeyStatusLocal = { set: false, last4: null, check: null, checkedAt: null };
const works: KeyStatusLocal = { set: true, last4: "1a2b", check: "works", checkedAt: 1 };
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};

describe("the Keys screen", () => {
  let status: KeysStatusResponse;
  let calls: { method: string; path: string; body: string }[];
  let answer: (method: string, path: string) => Response | null;
  let sheet: KeysSheet;

  beforeEach(() => {
    status = { local: true, keys: { runpod: unset, anthropic: unset, deepgram: unset }, picturesAvailable: false, speechAvailable: false };
    calls = [];
    answer = () => null;
    const fetcher = async (url: string, init: RequestInit = {}) => {
      const path = new URL(url).pathname;
      const method = init.method ?? "GET";
      calls.push({ method, path, body: String(init.body ?? "") });
      return answer(method, path) ?? new Response(JSON.stringify(status));
    };
    sheet = new KeysSheet(new Api("http://localhost:1", "tok", fetcher));
    document.body.replaceChildren(sheet.sheet.el);
    localStorage.clear();
    sessionStorage.clear();
  });
  const card = (k: string) => sheet.sheet.body.querySelector<HTMLElement>(`[data-key="${k}"]`)!;
  const field = (k: string) => card(k).querySelector<HTMLInputElement>("input");
  const press = (k: string, id: string) => card(k).querySelector<HTMLButtonElement>(`[data-act="${id}"]`)!.click();
  const save = async (k: string, v: string) => {
    field(k)!.value = v;
    press(k, "save");
    await settle();
  };
  const open = async () => {
    sheet.open();
    await settle();
  };

  it("three keys, each with what it is for, the cost, the page to make it and a hidden field", async () => {
    await open();
    for (const [k, host] of [["runpod", "console.runpod.io"], ["anthropic", "platform.claude.com"], ["deepgram", "console.deepgram.com"]] as const) {
      expect(card(k).textContent).toContain("A$");
      expect(card(k).querySelector("a")!.textContent).toContain(host);
      expect(card(k).querySelector("a")!.rel).toBe("noopener noreferrer");
      expect(field(k)!.type).toBe("password");
      expect(field(k)!.autocomplete).toBe("off");
    }
    expect(sheet.sheet.body.textContent).toContain(ks.needTwo);
    expect(card("deepgram").textContent).toContain(ks.optional);
  });

  it("a saved key leaves the page: only its last four stay", async () => {
    await open();
    status = { ...status, keys: { ...status.keys, runpod: works } };
    answer = (m) => (m === "PUT" ? new Response(JSON.stringify({ saved: true, result: "works", key: works, picturesAvailable: false, speechAvailable: false })) : null);
    await save("runpod", ` ${KEY}\n`);
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.path).toBe("/api/keys/runpod");
    expect(JSON.parse(put.body)).toEqual({ key: KEY });
    expect(field("runpod")).toBeNull();
    expect(card("runpod").textContent).toContain(ks.works);
    expect(card("runpod").textContent).toContain(ks.ends("1a2b"));
    const everywhere = document.documentElement.outerHTML + JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + location.href + [...document.querySelectorAll("input")].map((i) => i.value).join();
    expect(everywhere).not.toContain(KEY);
    expect(everywhere).not.toContain("FAKEFAKE");
    expect(sheet.sheet.body.textContent).toContain(ks.needOne("anthropic"));
  });

  it("says what came of it: refused, no credit, saved but not checked, not a key, no computer", async () => {
    await open();
    const put = (body: unknown, st = 200) => (answer = (m) => (m === "PUT" ? new Response(JSON.stringify(body), { status: st }) : null));
    put({ saved: false, result: "refused", key: unset }, 422);
    await save("anthropic", "sk-wrong-key-123");
    expect(card("anthropic").textContent).toContain(ks.refused("anthropic"));
    expect(field("anthropic")!.value).toBe("");
    put({ error: "bad_request" }, 400);
    await save("anthropic", "x");
    expect(card("anthropic").textContent).toContain(ks.notAKey);
    answer = (m) => {
      if (m === "PUT") throw new TypeError("away");
      return null;
    };
    await save("anthropic", "sk-kept-to-try-again");
    expect(card("anthropic").textContent).toContain(ks.away);
    expect(field("anthropic")!.value).toBe("sk-kept-to-try-again");
    status = { ...status, keys: { ...status.keys, anthropic: { ...works, check: "no_credit" } } };
    put({ saved: true, result: "no_credit", key: status.keys.anthropic });
    await save("anthropic", "sk-right-but-empty");
    expect(card("anthropic").textContent).toContain(ks.noCredit("anthropic"));
    expect(card("anthropic").querySelector<HTMLAnchorElement>('[data-act="credit"]')!.href).toContain("billing");
    status = { ...status, keys: { ...status.keys, runpod: { ...works, check: "unchecked" } } };
    put({ saved: true, result: "unreachable", key: status.keys.runpod });
    await save("runpod", "rpa_no_internet_1");
    expect(card("runpod").textContent).toContain(ks.unchecked("runpod"));
  });

  it("a refused key: the top line, the word beside it and the keyboard are all about that key", async () => {
    status = { ...status, keys: { runpod: works, anthropic: { ...works, check: "refused" }, deepgram: unset }, picturesAvailable: true };
    await open();
    const top = sheet.sheet.body.querySelector(".lp-key-top")!;
    expect(top.textContent).toBe(ks.needNew("anthropic"));
    expect(sheet.sheet.body.textContent).not.toContain(ks.on);
    expect(card("anthropic").querySelector(".lp-state")!.textContent).toBe(ks.refusedState);
    expect(document.activeElement).toBe(field("anthropic"));
  });

  it("no credit: said at the top and beside the key, and the keyboard is not sent to a key nobody needs", async () => {
    status = { ...status, keys: { runpod: { ...works, check: "no_credit" }, anthropic: works, deepgram: unset }, picturesAvailable: true };
    await open();
    expect(sheet.sheet.body.querySelector(".lp-key-top")!.textContent).toBe(ks.needCredit("runpod"));
    expect(card("runpod").querySelector(".lp-state")!.textContent).toBe(ks.noCreditState);
    expect(document.activeElement).not.toBe(field("deepgram"));
  });

  it("the two needed keys work: the keyboard is not sent to the optional one", async () => {
    status = { ...status, keys: { runpod: works, anthropic: works, deepgram: unset }, picturesAvailable: true };
    await open();
    expect(field("deepgram")).toBeTruthy();
    expect(document.activeElement).not.toBe(field("deepgram"));
  });

  it("nothing typed: nothing is sent", async () => {
    await open();
    await save("runpod", "   ");
    expect(calls.filter((c) => c.method === "PUT")).toEqual([]);
  });

  it("a set key can be tested again and removed, with one plain step between", async () => {
    status = { ...status, keys: { runpod: works, anthropic: works, deepgram: unset }, picturesAvailable: true };
    await open();
    expect(sheet.sheet.body.textContent).toContain(ks.on);
    answer = (_m, p) => (p.endsWith("/test") ? new Response(JSON.stringify({ result: "refused", checkedAt: 2, key: { ...works, check: "refused" } })) : null);
    status = { ...status, keys: { ...status.keys, runpod: { ...works, check: "refused" } } };
    press("runpod", "test");
    await settle();
    expect(card("runpod").textContent).toContain(ks.refusedNow("runpod"));
    expect(field("runpod")).not.toBeNull();

    answer = () => null;
    press("anthropic", "remove");
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    press("anthropic", "keep");
    press("anthropic", "remove");
    status = { ...status, keys: { ...status.keys, anthropic: unset }, picturesAvailable: false };
    answer = (m) => (m === "DELETE" ? new Response(JSON.stringify({ removed: true, key: unset })) : null);
    press("anthropic", "removeYes");
    await settle();
    expect(calls.some((c) => c.method === "DELETE" && c.path === "/api/keys/anthropic")).toBe(true);
    expect(field("anthropic")).not.toBeNull();
  });

  it("on another device there are no fields, only where the keys are set", async () => {
    status = { local: false, keys: { runpod: { set: true }, anthropic: { set: false }, deepgram: { set: false } }, picturesAvailable: false, speechAvailable: false };
    await open();
    expect(sheet.sheet.body.textContent).toContain(ks.elsewhere);
    expect(sheet.sheet.body.querySelectorAll("input, [data-key]").length).toBe(0);
  });

  it("a key being typed is left alone when the computer sends news", async () => {
    await open();
    field("runpod")!.value = "rpa_half";
    status = { ...status, speechAvailable: true };
    sheet.changed();
    await settle();
    expect(field("runpod")!.value).toBe("rpa_half");
  });
  it("closing the screen empties the fields", async () => {
    await open();
    field("runpod")!.value = "rpa_half";
    const f = field("runpod")!;
    sheet.sheet.close();
    expect(f.value).toBe("");
  });
});
