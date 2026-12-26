// Why no options came, said once. The computer only tells a client that a round failed; which key is the
// reason comes from testing the two keys (POST /api/keys/<name>/test), which only this computer may do.
import type { KeyCheckResult, KeyName, ServerMessage, SessionState } from "../../../shared/src/protocol.js";

export type Cause = { what: "refused" | "no_credit" | "down"; key: KeyName } | { what: "offline" } | { what: "unknown" };

/** The keys that make pictures, the one that is asked first in front. */
export const PICTURE_KEYS = ["anthropic", "runpod"] as const;

export function causeOf(r: Partial<Record<KeyName, KeyCheckResult>>): Cause {
  const with_ = (x: KeyCheckResult) => PICTURE_KEYS.filter((k) => r[k] === x);
  const away = with_("unreachable");
  if (away.length === PICTURE_KEYS.length) return { what: "offline" };
  for (const what of ["refused", "no_credit"] as const) {
    const key = with_(what)[0];
    if (key) return { what, key };
  }
  return away[0] ? { what: "down", key: away[0] } : { what: "unknown" };
}

/** The server's lines about a round that made nothing (server/src/strings.ts roundFailed, directorFailed). */
export function isRoundNotice(text: string): boolean {
  return text.startsWith("No new options this time.") || text.startsWith("The AI did not answer, so options are missing."); // lp-literal-ok: server texts
}

/**
 * What one message says about the pictures: "good" when a whole round has landed, "bad" when a whole round made
 * nothing. One option is no proof: without the AI the first still lands and the rest do not. A round made way
 * for a newer one says nothing.
 */
export function roundNews(s: Pick<SessionState, "rounds">, m: ServerMessage): "good" | "bad" | null {
  if (m.type === "notice") return isRoundNotice(m.text) ? "bad" : null;
  if (m.type !== "option.ready" && m.type !== "option.failed") return null;
  const id = m.type === "option.ready" ? m.option.roundId : m.roundId;
  const all = s.rounds.find((r) => r.id === id)?.options ?? [];
  if (m.type === "option.ready") return all.every((o) => o.status === "ready") ? "good" : null;
  if (m.reason.startsWith("superseded")) return null; // lp-literal-ok: a server text
  return all.length && all.every((o) => o.status === "failed") ? "bad" : null;
}

export interface SpeechTrouble {
  what: "refused" | "no_credit" | "missing";
  key: "deepgram";
  /** the computer's own recogniser took over */
  goesOn?: true;
}

/** The server's lines about the speech key, where a key or credit is what is needed; null for any other. */
export function speechTrouble(text: string): SpeechTrouble | null {
  const goesOn = text.includes("own recogniser") ? { goesOn: true as const } : {};
  if (text.startsWith("Deepgram refused its key.")) return { what: "refused", key: "deepgram", ...goesOn };
  if (text.startsWith("Deepgram is out of credit.")) return { what: "no_credit", key: "deepgram", ...goesOn };
  // with a recogniser of its own the computer needs no key: nothing is wrong
  if (text.startsWith("Deepgram has no key here.") && !goesOn.goesOn) return { what: "missing", key: "deepgram" };
  return null;
}

/** how long an answer about the keys holds while rounds go on failing */
const LOOK_EVERY_MS = 60_000;

export class TroubleWatch {
  private said: string | null = null;
  private lookedAt = Number.NEGATIVE_INFINITY;
  private looking = false;
  /** goes up when a round lands, so an answer from before that is dropped */
  private good = 0;

  constructor(
    private look: () => Promise<Cause>,
    private say: (c: Cause) => void,
    private clear: () => void,
    private now: () => number = () => performance.now(),
  ) {}

  async failed(): Promise<void> {
    if (this.looking || (this.said !== null && this.now() - this.lookedAt < LOOK_EVERY_MS)) return;
    this.looking = true;
    const good = this.good;
    try {
      const cause = await this.look();
      if (good !== this.good) return;
      this.lookedAt = this.now();
      const k = JSON.stringify(cause);
      if (k === this.said) return;
      this.said = k;
      this.say(cause);
    } finally {
      this.looking = false;
    }
  }

  /** A whole round came, or a key was changed: what was wrong is over. */
  landed(): void {
    this.good++;
    if (this.said === null) return;
    this.said = null;
    this.lookedAt = Number.NEGATIVE_INFINITY;
    this.clear();
  }
}
