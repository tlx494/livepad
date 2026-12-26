import { tempDir } from "../tmp.js";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BudgetGuard } from "../../src/live/budget.js";
import { SessionStore } from "../../src/session/store.js";
import type { ServerMessage } from "../../../shared/src/protocol.js";

function setup(caps = { sessionAud: 1, dayAud: 1.5 }) {
  const dir = tempDir("livepad-b-");
  const store = new SessionStore(dir);
  let today = "2026-12-10";
  const guard = new BudgetGuard(caps, join(dir, "budget-day.json"), () => today);
  return { store, guard, setDay: (d: string) => (today = d), dir };
}

describe("BudgetGuard", () => {
  it("counts spend per session and per day and pauses at the session cap", () => {
    const { store, guard } = setup();
    const s = store.create({});
    const out: ServerMessage[] = [];
    s.on("broadcast", (m: ServerMessage) => out.push(m));
    guard.sync(s);
    expect(guard.canSpend(s)).toBe(true);
    guard.charge(s, 0.4);
    guard.charge(s, 0.4);
    expect(s.state.budget).toMatchObject({ sessionAud: 0.8, dayAud: 0.8, capSessionAud: 1, capDayAud: 1.5, paused: false });
    guard.charge(s, 0.3);
    expect(s.state.budget.paused).toBe(true);
    expect(guard.canSpend(s)).toBe(false);
    expect(out.some((m) => m.type === "notice" && m.level === "warn")).toBe(true);
  });

  it("the day cap spans sessions and resets on a new day", () => {
    const { store, guard, setDay, dir } = setup();
    const a = store.create({});
    const b = store.create({});
    guard.charge(a, 0.9);
    guard.charge(b, 0.7);
    expect(guard.canSpend(b)).toBe(false);
    expect(b.state.budget.paused).toBe(true);
    // persisted across restarts
    const again = new BudgetGuard({ sessionAud: 1, dayAud: 1.5 }, join(dir, "budget-day.json"), () => "2026-12-10");
    expect(again.canSpend(b)).toBe(false);
    setDay("2026-12-11");
    expect(guard.canSpend(b)).toBe(true);
    guard.sync(b);
    expect(b.state.budget).toMatchObject({ dayAud: 0, paused: false });
  });

  it("zero-cost calls never pause", () => {
    const { store, guard } = setup();
    const s = store.create({});
    for (let i = 0; i < 100; i++) guard.charge(s, 0);
    expect(guard.canSpend(s)).toBe(true);
  });
});

describe("budget.extend", () => {
  it("a damaged file raises nothing and stops nothing", () => {
    const { store, guard } = setup();
    const s = store.create({});
    for (const bad of ["", "{", "null", '{"aud":"x"}', '{"aud":-5}', '{"aud":1e999}']) {
      writeFileSync(join(s.dir, "budget-raise.json"), bad);
      const again = setup().guard;
      again.sync(s);
      expect(s.state.budget.capSessionAud).toBe(1);
      expect(guard.canSpend(s)).toBe(true);
    }
  });

  it("raises the session cap and unpauses; the day cap stays hard", () => {
    const { store, guard } = setup({ sessionAud: 1, dayAud: 1.5 });
    const s = store.create({});
    guard.charge(s, 1);
    expect(s.state.budget.paused).toBe(true);
    guard.extend(s, 2);
    expect(s.state.budget).toMatchObject({ capSessionAud: 3, paused: false });
    guard.charge(s, 0.6); // day now 1.6 > 1.5
    expect(s.state.budget.paused).toBe(true);
    guard.extend(s, 2);
    expect(s.state.budget.paused).toBe(true);
  });
});

describe("session cap follows the settings", () => {
  it("lowering the session cap in settings lowers it for a session that already has a budget; a budget.extend raise stays on top and survives a restart", () => {
    const caps = { sessionAud: 3, dayAud: 8 };
    const { store, guard, dir } = setup(caps);
    const s = store.create({});
    guard.charge(s, 0.5);
    expect(s.state.budget.capSessionAud).toBe(3);
    caps.sessionAud = 1; // settings PUT (app.ts moves the caps object in place)
    guard.sync(s);
    expect(s.state.budget.capSessionAud).toBe(1);
    guard.extend(s, 2);
    expect(s.state.budget.capSessionAud).toBe(3);
    caps.sessionAud = 0.5;
    guard.sync(s);
    expect(s.state.budget.capSessionAud).toBe(2.5);
    const again = new BudgetGuard(caps, join(dir, "budget-day.json"), () => "2026-12-10");
    expect(again.sync(s).capSessionAud).toBe(2.5);
  });
});
