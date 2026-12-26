// Round 7: tell the phone a set is up. Over its open socket when it has one, else by a push that wakes the
// app. The phone alone decides whether to open now (it knows about his pen, calls, the lock and the hour)
// and answers what it did.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ServerMessage } from "../../../shared/src/protocol.js";
import type { PhoneHow, ReviewSet, ReviewSets } from "./sets.js";

export interface PhoneLink {
  /** phones with an open socket */
  phones(): number;
  toPhones(msg: ServerMessage): void;
}

/** Wakes the app from outside; false when there is no such way or it failed. */
export type PhonePush = (set: ReviewSet) => Promise<boolean>;

export interface Delivered {
  how: PhoneHow | "none";
  via?: "socket" | "push";
}

/** The picture to start at: the first, or the one that came later and he has not seen. */
function openAt(set: ReviewSet): string {
  return set.at ?? set.pictures[0]!.pageId;
}

export function openMessage(set: ReviewSet): ServerMessage {
  return { v: 1, type: "review.open", sessionId: set.sessionId, pageId: openAt(set), setId: set.id, title: set.title, count: set.pictures.length };
}

export class Deliverer {
  private waiting = new Map<string, (how: PhoneHow) => void>();

  constructor(
    private link: PhoneLink,
    private sets: ReviewSets,
    private push: PhonePush,
    /** how long an answer may take: over the socket, after a push */
    private waitMs = { socket: 2500, push: 9000 },
  ) {}

  async show(set: ReviewSet): Promise<Delivered> {
    if (this.link.phones() > 0) {
      const answer = this.answer(set.id, this.waitMs.socket);
      this.link.toPhones(openMessage(set));
      const how = await answer;
      if (how) return { how, via: "socket" };
    }
    // a socket can be open and its app frozen: the push wakes it
    const answer = this.answer(set.id, this.waitMs.push);
    if (!(await this.push(set))) {
      this.waiting.delete(set.id);
      return { how: "none" };
    }
    const how = await answer;
    return how ? { how, via: "push" } : { how: "none" };
  }

  private answer(id: string, ms: number): Promise<PhoneHow | undefined> {
    return new Promise((ok) => {
      const t = setTimeout(() => {
        this.waiting.delete(id);
        ok(undefined);
      }, ms);
      t.unref?.();
      this.waiting.set(id, (how) => {
        clearTimeout(t);
        this.waiting.delete(id);
        ok(how);
      });
    });
  }

  /** The phone says what it did. False when that is no news. */
  answered(id: string, how: PhoneHow, now = Date.now()): boolean {
    this.waiting.get(id)?.(how);
    return this.sets.phone(id, how, now);
  }
}

/**
 * The push goes to a webhook on the home network, which has the home app on the phone hand it to LivePad
 * (docs/protocol.md "Round 7"). Its address is a secret: `<configDir>/phone-push-url`. Only ids and a
 * number are sent, no title and no picture.
 */
export function webhookPush(configDir: string, log: (m: string) => void, post: typeof fetch = fetch): PhonePush {
  return async (set) => {
    let url: string;
    try {
      url = readFileSync(join(configDir, "phone-push-url"), "utf8").trim();
    } catch {
      return false; // not set up
    }
    try {
      const res = await post(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ set: set.id, session: set.sessionId, page: openAt(set), count: set.pictures.length }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) log(`phone push: refused with ${res.status}`);
      return res.ok;
    } catch (e) {
      log(`phone push: ${(e as Error).name}`); // the message could hold the address
      return false;
    }
  };
}
