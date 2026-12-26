// Round 7: the sets of pictures put up for him to look at (bin/livepad-show), kept in data/feedback/sets.json.
// The pictures and his marks are an ordinary design; this file knows which design, where each picture came
// from, and what the phone did when it was told.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * What the phone did with a set: opened it; waits for his pen, mic or call to be done; put up a notification he
 * can tap; lit the locked screen; or left a silent notification (night, call, Do not disturb).
 */
export const PHONE_HOW = ["opened", "waiting", "notice", "locked", "quiet"] as const;
export type PhoneHow = (typeof PHONE_HOW)[number];

export interface SetPicture {
  n: number;
  pageId: string;
  title?: string;
  /** the file it was made from */
  source: string;
}

export interface ReviewSet {
  id: string;
  sessionId: string;
  project: string;
  title: string;
  t: number;
  pictures: SetPicture[];
  phone?: { how: PhoneHow; t: number };
  /** the page of a picture added later that he has not seen */
  at?: string;
}

/** A set the phone never opened comes up when he opens the app, for this long. */
export const UNSEEN_MS = 24 * 3600 * 1000;

export class ReviewSets {
  private all: ReviewSet[];
  readonly root: string;

  constructor(dataDir: string) {
    this.root = join(dataDir, "feedback");
    try {
      this.all = JSON.parse(readFileSync(this.path, "utf8")) as ReviewSet[];
    } catch {
      this.all = []; // none yet
    }
  }

  private get path(): string {
    return join(this.root, "sets.json");
  }

  private save(): void {
    mkdirSync(this.root, { recursive: true });
    writeFileSync(`${this.path}.tmp`, JSON.stringify(this.all, null, 2));
    renameSync(`${this.path}.tmp`, this.path);
  }

  add(set: ReviewSet): void {
    this.all.push(set);
    this.save();
  }

  get(id: string): ReviewSet | undefined {
    return this.all.find((x) => x.id === id);
  }

  since(t: number): ReviewSet[] {
    return this.all.filter((x) => x.t >= t);
  }

  /** One more at the end: the set is news again, from that picture on. */
  addPicture(id: string, picture: SetPicture, now: number): void {
    const set = this.get(id);
    if (!set) return;
    set.pictures.push(picture);
    set.at = picture.pageId;
    set.t = now;
    delete set.phone;
    this.save();
  }

  /** What the phone did. Once opened, a set stays opened. */
  phone(id: string, how: PhoneHow, t: number): boolean {
    const set = this.get(id);
    if (!set || set.phone?.how === "opened") return false;
    set.phone = { how, t };
    if (how === "opened") delete set.at;
    this.save();
    return true;
  }

  /** The newest set, when he has not opened it yet and it is not old. An older one is not worth jumping to. */
  unseen(now: number): ReviewSet | undefined {
    const last = this.all.reduce<ReviewSet | undefined>((a, b) => (a && a.t > b.t ? a : b), undefined);
    return last && last.phone?.how !== "opened" && now - last.t < UNSEEN_MS ? last : undefined;
  }
}
