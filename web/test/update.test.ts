import { describe, expect, it, vi } from "vitest";
import { due, newer, readVersion, Updates, UPDATE_SOURCE } from "../src/logic/update.js";

const DAY = 24 * 60 * 60 * 1000;
const file = (version: unknown) => JSON.stringify({ android: { versionCode: 9, versionName: "9.0.0" }, desktop: { version } });
const box = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

describe("a newer version", () => {
  it("compares by number, not by letter", () => {
    expect(newer("1.10.0", "1.9.3")).toBe(true);
    expect(newer("1.0.0", "1.0.0")).toBe(false);
    expect(newer("0.9.9", "1.0.0")).toBe(false);
  });
  it("reads only this side's entry, and only three numbers", () => {
    expect(readVersion(file("1.1.0"))).toBe("1.1.0");
    for (const bad of [file("1.1"), file("<b>1.1.0</b>"), file(3), "{}", "null", "<html>404</html>"]) expect(readVersion(bad)).toBeNull();
  });
  it("looks at most once in 24 hours; a clock set back counts as due", () => {
    expect(due(5 * DAY, null)).toBe(true);
    expect(due(5 * DAY, 5 * DAY - 1000)).toBe(false);
    expect(due(6 * DAY, 5 * DAY)).toBe(true);
    expect(due(4 * DAY, 5 * DAY)).toBe(true);
  });

  const make = (answer: () => Promise<Response>, now = { t: 10 * DAY }) => {
    const fetcher = vi.fn((_url: string, _init?: RequestInit) => answer());
    const store = box();
    return { u: new Updates("1.0.0", store, fetcher, () => now.t), fetcher, store, now };
  };
  it("sends nothing about anybody: the bare address, no cookies, no page address", async () => {
    const { u, fetcher } = make(async () => new Response(file("1.1.0")));
    expect(await u.look(false)).toBe("newer");
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(UPDATE_SOURCE);
    expect(url).not.toContain("?");
    expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
    expect(init?.headers).toBeUndefined();
    expect(u.available).toBe("1.1.0");
  });
  it("remembers the answer for a day, and a tap looks again", async () => {
    const { u, fetcher, now } = make(async () => new Response(file("1.1.0")));
    await u.look(false);
    now.t += DAY / 2;
    expect(await u.look(false)).toBe("newer");
    expect(fetcher).toHaveBeenCalledTimes(1);
    await u.look(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("a missing file or no internet is quiet, and is not asked again the same day", async () => {
    const gone = make(async () => new Response("nope", { status: 404 }));
    expect(await gone.u.look(false)).toBe("none");
    expect(await gone.u.look(false)).toBe("none");
    expect(gone.fetcher).toHaveBeenCalledTimes(1);
    const off = make(async () => Promise.reject(new TypeError("offline")));
    expect(await off.u.look(true)).toBe("noAnswer");
    expect(off.u.available).toBeNull();
  });
  it("once installed, the version it remembered is no news", async () => {
    const { store } = make(async () => new Response(file("1.1.0")));
    store.setItem("livepad.newest", "1.1.0");
    expect(new Updates("1.1.0", store, vi.fn(), () => 0).available).toBeNull();
    expect(new Updates("1.0.0", store, vi.fn(), () => 0).available).toBe("1.1.0");
  });
});
