// Budget guard: per-session and per-day spend caps in AUD. Spend comes from
// each provider call's reported cost (prices live in config). At a cap, live
// pauses and clients get a warn notice. What was asked for and not billed yet is
// held (hold), so many calls at once cannot all pass the same last cent.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Budget } from "../../../shared/src/protocol.js";
import type { Session } from "../session/session.js";
import { strings } from "../strings.js";

const round2 = (x: number) => Math.round(x * 10000) / 10000;

export function localDay(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The day's record, or a fresh one: a file cut off by a full disk or a power cut must not keep the server from starting. */
function readDay(file: string, today: string): { date: string; aud: number } {
  try {
    const d = JSON.parse(readFileSync(file, "utf8")) as { date?: unknown; aud?: unknown } | null;
    if (typeof d?.date === "string" && Number.isFinite(d.aud)) return { date: d.date, aud: d.aud as number };
  } catch {
    // none yet, or damaged
  }
  return { date: today, aud: 0 };
}

export class BudgetGuard {
  private day: { date: string; aud: number };

  constructor(
    private caps: { sessionAud: number; dayAud: number },
    private file: string,
    private today: () => string = localDay,
  ) {
    this.day = readDay(file, today());
  }

  private dayAud(): number {
    if (this.day.date !== this.today()) this.day = { date: this.today(), aud: 0 };
    return this.day.aud;
  }

  private compute(s: Session, extra = 0): Budget {
    const sessionAud = round2(s.state.budget.sessionAud + extra);
    const dayAud = this.dayAud();
    // a session cap raised with budget.extend is kept in the session's own budget record
    // The session cap is the settings cap plus what budget.extend added to this session, so lowering
    // the cap in settings lowers it for sessions that already have a budget (round 2 A's request).
    const capSessionAud = round2(this.caps.sessionAud + this.raised(s));
    return {
      sessionAud,
      capSessionAud,
      dayAud,
      capDayAud: this.caps.dayAud,
      paused: sessionAud >= capSessionAud || dayAud >= this.caps.dayAud,
    };
  }

  /** budget.extend raises of a session, kept in its folder (budget-raise.json) */
  private raises = new Map<string, number>();
  private raised(s: Session): number {
    let r = this.raises.get(s.id);
    if (r === undefined) {
      try {
        const aud = Number((JSON.parse(readFileSync(join(s.dir, "budget-raise.json"), "utf8")) as { aud?: number }).aud);
        r = Number.isFinite(aud) ? Math.max(0, aud) : 0;
      } catch {
        r = 0; // none, or damaged
      }
      this.raises.set(s.id, r);
    }
    return r;
  }

  /** Raise this session's cap (budget.extend). The day cap stays hard. */
  extend(s: Session, aud: number): Budget {
    const r = round2(this.raised(s) + Math.max(0, aud));
    this.raises.set(s.id, r);
    writeFileSync(join(s.dir, "budget-raise.json"), JSON.stringify({ aud: r }));
    const b = this.compute(s);
    this.publish(s, b);
    return b;
  }

  private publish(s: Session, b: Budget): void {
    const wasPaused = s.state.budget.paused;
    s.record({ v: 1, type: "budget", budget: b });
    if (b.paused && !wasPaused) {
      const text = b.sessionAud >= b.capSessionAud ? strings.sessionCapReached : strings.dayCapReached;
      s.record({ v: 1, type: "notice", level: "warn", text });
    }
  }

  /** asked for and not billed yet, by session id */
  private held = new Map<string, number>();

  /** Set `aud` aside for a call that is on its way. Call the answer once its cost is known. */
  hold(s: Session, aud: number): () => void {
    if (aud <= 0) return () => {};
    this.held.set(s.id, (this.held.get(s.id) ?? 0) + aud);
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      const left = this.held.get(s.id)! - aud;
      if (left > 1e-9) this.held.set(s.id, left);
      else this.held.delete(s.id);
    };
  }

  canSpend(s: Session): boolean {
    const b = this.compute(s);
    const all = [...this.held.values()].reduce((sum, x) => sum + x, 0);
    return b.sessionAud + (this.held.get(s.id) ?? 0) < b.capSessionAud && b.dayAud + all < b.capDayAud;
  }

  /** Bring the session's stored budget up to date (caps, day rollover); logs only on change. */
  sync(s: Session): Budget {
    const b = this.compute(s);
    if (JSON.stringify(b) !== JSON.stringify(s.state.budget)) this.publish(s, b);
    return b;
  }

  charge(s: Session, aud: number): Budget {
    if (aud <= 0) return this.sync(s);
    this.dayAud();
    this.day.aud = round2(this.day.aud + aud);
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.day));
    renameSync(`${this.file}.tmp`, this.file);
    const b = this.compute(s, aud);
    this.publish(s, b);
    return b;
  }
}
