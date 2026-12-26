export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

const KEY = "livepad.token";

/** Token from `#token=` (stored, then removed from the address bar), else from storage. */
export function readToken(hash: string, store: KV, replaceHash: (h: string) => void): string | null {
  const m = /token=([^&]+)/.exec(hash);
  if (m) {
    store.setItem(KEY, decodeURIComponent(m[1]!));
    replaceHash("");
  }
  return store.getItem(KEY);
}

/**
 * The key to use now. It changes while pages are open when all devices are unpaired (round 8 Z2): whichever page of this
 * browser hears of it stores it, and all of them read it here each time. [given]: the one the page started with.
 */
export function tokenNow(given: string): string {
  if (!given) return given;
  try {
    return localStorage.getItem(KEY) ?? given;
  } catch {
    return given; // storage off
  }
}

export function renewToken(token: string): void {
  try {
    localStorage.setItem(KEY, token);
  } catch {
    /* storage off: this page asks to be paired again */
  }
}
