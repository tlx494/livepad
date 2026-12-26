// Round 5 (C): the six digits a person types instead of the long key. One code at a time, for ten
// minutes, good once. Six digits are only safe because guesses are few: the fifth wrong one, from
// anywhere, makes a new code and a wait during which no digits are looked at, and each wait is twice
// the last. Only a right code clears that.
// Round 8 (Z1): the picture carries a secret of the same life in place of the key, so a photo of it is
// worth nothing once it was used or ran out. And there is a code only while the computer shows one:
// before, a device could guess at one nobody had asked for, all day.
import { randomBytes, randomInt } from "node:crypto";
import { tokenMatches } from "./pairing.js";

export const CODE_LIFE_MS = 10 * 60_000;
export const WRONG_MAX = 5;
export const FIRST_WAIT_MS = 30_000;
export const LONGEST_WAIT_MS = 60 * 60_000;

export type CodeAnswer = { ok: true } | { ok: false; error: "wrong_code" } | { ok: false; error: "wait"; waitMs: number };

const DIGITS = /^\d{6}$/;
/** What a phone may send: the digits, or the secret from the picture. */
export const isCode = (given: string): boolean => DIGITS.test(given) || /^[A-Za-z0-9_-]{22}$/.test(given);

export class PairCodes {
  private code = "";
  private secret = "";
  /** the code is good until then; 0 = none is */
  private until = 0;
  private wrong = 0;
  private waits = 0;
  private waitUntil = 0;

  constructor(
    private now: () => number = Date.now,
    private make: () => string = () => String(randomInt(1_000_000)).padStart(6, "0"),
    private makeSecret: () => string = () => randomBytes(16).toString("base64url"),
  ) {}

  /** What the computer shows now; asking is what makes a code. `waitMs` is over 0 while no digits are taken. */
  current(): { code: string; secret: string; waitMs: number } {
    if (this.now() >= this.until) {
      this.code = this.make();
      this.secret = this.makeSecret();
      this.until = this.now() + CODE_LIFE_MS;
    }
    return { code: this.code, secret: this.secret, waitMs: Math.max(0, this.waitUntil - this.now()) };
  }

  try(given: string): CodeAnswer {
    const shown = this.now() < this.until;
    // nobody guesses the secret, so a wrong one is an old picture: no try, and no wait stands in a scan's way
    if (!DIGITS.test(given)) return shown && tokenMatches(this.secret, given) ? this.used() : { ok: false, error: "wrong_code" };
    const waitMs = this.waitUntil - this.now();
    if (waitMs > 0) return { ok: false, error: "wait", waitMs };
    if (!shown) return { ok: false, error: "wrong_code" };
    if (tokenMatches(this.code, given)) {
      this.wrong = this.waits = 0;
      return this.used();
    }
    if (++this.wrong < WRONG_MAX) return { ok: false, error: "wrong_code" };
    const wait = Math.min(FIRST_WAIT_MS * 2 ** this.waits++, LONGEST_WAIT_MS);
    this.wrong = 0;
    this.waitUntil = this.now() + wait;
    this.until = 0;
    return { ok: false, error: "wait", waitMs: wait };
  }

  /** What is shown now pairs nobody any more; the tries and waits stay. */
  drop(): void {
    this.until = 0;
  }

  private used(): CodeAnswer {
    this.until = 0;
    return { ok: true };
  }
}
