// Whether there is a newer LivePad for the computer, by the rules the phone has (docs/reports/round8-r.md
// section 6): looked at only when Settings opens, once in 24 hours at most, or on a click. The request is the
// bare address with nothing about anybody in it, and nothing downloads by itself.
export const UPDATE_SOURCE = "https://danielodea.com/livepad/version.json";
export const UPDATE_PAGE = "https://danielodea.com/livepad/";
const EVERY_MS = 24 * 60 * 60 * 1000;
const AT_KEY = "livepad.lookedAt";
const NEWEST_KEY = "livepad.newest";
const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;

export type UpdateAnswer = "newer" | "none" | "noAnswer";

/** True when [a] is a later version than [b]. */
export function newer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number)) as [number[], number[]];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/** `desktop.version` of the file, which is this side's entry; null for anything else. */
export function readVersion(text: string): string | null {
  try {
    const v = (JSON.parse(text) as { desktop?: { version?: unknown } } | null)?.desktop?.version;
    return typeof v === "string" && VERSION.test(v) ? v : null;
  } catch {
    return null;
  }
}

export function due(now: number, last: number | null): boolean {
  return last === null || now - last >= EVERY_MS || now < last;
}

export class Updates {
  constructor(
    private installed: string,
    private store: Pick<Storage, "getItem" | "setItem">,
    private fetcher: (url: string, init?: RequestInit) => Promise<Response> = (u, i) => fetch(u, i),
    private now: () => number = Date.now,
  ) {}

  /** The newer version last heard of, if it is still newer than this one. */
  get available(): string | null {
    const v = this.store.getItem(NEWEST_KEY);
    return v && VERSION.test(v) && newer(v, this.installed) ? v : null;
  }

  /** [asked]: he clicked, so look now. */
  async look(asked: boolean): Promise<UpdateAnswer> {
    const last = this.store.getItem(AT_KEY);
    if (!asked && !due(this.now(), last === null ? null : Number(last))) return this.available ? "newer" : "none";
    this.store.setItem(AT_KEY, String(this.now()));
    try {
      const r = await this.fetcher(UPDATE_SOURCE, { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
      const v = r.ok ? readVersion(await r.text()) : null;
      if (v) this.store.setItem(NEWEST_KEY, v);
      return this.available ? "newer" : "none";
    } catch {
      return "noAnswer";
    }
  }
}
