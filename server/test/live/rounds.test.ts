import { existsSync } from "node:fs";
import { tempDir } from "../tmp.js";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ClientMessage, ServerMessage } from "../../../shared/src/protocol.js";
import { defaultConfig } from "../../src/config.js";
import { BudgetGuard } from "../../src/live/budget.js";
import { LiveEngine } from "../../src/live/engine.js";
import { RoundRunner } from "../../src/live/rounds.js";
import { StubDirector, StubImageGen, StubStt } from "../../src/providers/stub.js";
import { SessionStore } from "../../src/session/store.js";
import { line, said } from "../helpers.js";

function setup(prices = { director: 0, image: 0 }, caps = { sessionAud: 3, dayAud: 8 }) {
  const dir = tempDir("livepad-r-");
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: dir });
  const store = new SessionStore(dir);
  const budget = new BudgetGuard(caps, join(dir, "budget-day.json"), () => "2026-12-10");
  const runner = new RoundRunner(
    cfg,
    new StubDirector(prices.director),
    new StubImageGen(5, { live: prices.image, refine: prices.image, inpaint: prices.image }),
    budget,
  );
  const s = store.create({ title: "t" });
  const pageId = s.state.currentPageId;
  const out: ServerMessage[] = [];
  s.on("broadcast", (m: ServerMessage) => out.push(m));
  const add = (id: string) =>
    s.handle({ v: 1, type: "stroke.add", stroke: line(100, 100, 500, 500, 0, 500, { id, pageId }) } as ClientMessage, "c");
  return { cfg, store, budget, runner, s, out, add, pageId };
}

describe("RoundRunner", () => {
  it("live round: intents, round.started, then 3 ready options saved to disk", async () => {
    const { runner, s, out, add } = setup();
    add("a");
    await runner.live(s);
    const types = out.map((m) => m.type);
    expect(types).toContain("intents");
    expect(types.filter((t) => t === "round.started")).toHaveLength(1);
    expect(types.filter((t) => t === "option.ready")).toHaveLength(3);
    const r = s.state.rounds[0]!;
    expect(r.mode).toBe("live");
    expect(r.options.every((o) => o.status === "ready" && o.image && existsSync(join(s.dir, o.image)))).toBe(true);
    expect(r.options[0]!.prompt).toMatch(/^The sketch as drawn/); // slot 0 goes out before the director answers
    expect(r.options[1]!.prompt).toContain("group 1");
    expect(existsSync(join(s.dir, "snapshots"))).toBe(true);
  });

  it("refine makes a one-option high-fidelity round from the picked option", async () => {
    const { runner, s, add } = setup();
    add("a");
    await runner.live(s);
    const opt = s.state.rounds[0]!.options[1]!;
    await runner.refine(s, opt.id);
    const r = s.state.rounds[1]!;
    expect(r.mode).toBe("refine");
    expect(r.options).toHaveLength(1);
    expect(r.options[0]!.status).toBe("ready");
  });

  it("one more: an option is added to the newest round and the others stay as they are", async () => {
    const { runner, s, out, add } = setup();
    add("a");
    await runner.live(s);
    const before = s.state.rounds[0]!.options.map((o) => o.image);
    out.length = 0;
    await runner.more(s);
    expect(s.state.rounds).toHaveLength(1);
    const r = s.state.rounds[0]!;
    expect(r.options.map((o) => o.slot)).toEqual([0, 1, 2, 3]);
    expect(r.options.slice(0, 3).map((o) => o.image)).toEqual(before);
    expect(r.options[3]).toMatchObject({ status: "ready", roundId: r.id });
    // clients hear of it as the same round with one option more, then as an ordinary option
    expect(out.map((m) => m.type).filter((t) => t === "round.started" || t === "option.ready")).toEqual(["round.started", "option.ready"]);
  });

  it("one more: nothing before there are options, over the cap, or past eight", async () => {
    const { runner, s, add } = setup({ director: 0, image: 0.2 }, { sessionAud: 1, dayAud: 8 });
    await runner.more(s);
    expect(s.state.rounds).toHaveLength(0);
    add("a");
    await runner.live(s);
    await runner.more(s);
    await runner.more(s); // 1.0, at the cap
    await runner.more(s);
    expect(s.state.rounds[0]!.options).toHaveLength(5);

    const free = setup();
    free.add("a");
    await free.runner.live(free.s);
    for (let i = 0; i < 8; i++) await free.runner.more(free.s);
    expect(free.s.state.rounds[0]!.options).toHaveLength(8);
  });

  it("a new lasso with words over a picked image makes an inpaint round", async () => {
    const { runner, s, add, pageId } = setup();
    add("a");
    await runner.live(s);
    s.handle({ v: 1, type: "option.pick", optionId: s.state.rounds[0]!.options[0]!.id, opacity: 1 } as ClientMessage, "c");
    const now = Date.now();
    s.handle(
      { v: 1, type: "selection.add", selection: { id: "sel", pageId, polygon: [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 300 }], t0: now, t1: now + 10 } } as ClientMessage,
      "c",
    );
    s.handle({ v: 1, type: "note.add", id: "n1", text: "remove the hat", t: now + 500 } as ClientMessage, "c");
    await runner.live(s);
    expect(s.state.rounds[1]!.mode).toBe("inpaint");
    expect(s.state.rounds[1]!.options.every((o) => o.status === "ready")).toBe(true);
  });

  it("charges every call and stops at the cap", async () => {
    const { runner, s, add } = setup({ director: 0.1, image: 0.2 }, { sessionAud: 1, dayAud: 8 });
    add("a");
    await runner.live(s); // 0.1 + 3 x 0.2 = 0.7
    expect(s.state.budget.sessionAud).toBeCloseTo(0.7);
    add("b");
    await runner.live(s); // director 0.1 -> 0.8, images -> 1.4, paused
    expect(s.state.budget.paused).toBe(true);
    const rounds = s.state.rounds.length;
    add("c");
    await runner.live(s);
    expect(s.state.rounds.length).toBe(rounds);
  });
});

describe("LiveEngine", () => {
  it("a final transcript segment triggers a round right away (utterance end)", async () => {
    const { cfg, runner, budget, s } = setup();
    const engine = new LiveEngine(cfg, runner, budget, new StubStt());
    engine.attach(s);
    engine.transcript(s, said("seg", "a big toothy grin", Date.now()));
    await new Promise((r) => setTimeout(r, 300));
    expect(s.state.rounds).toHaveLength(1);
    expect(s.state.intents[0]!.kind).toBe("speech-only");
    engine.stop();
  });

  it("live off blocks rounds", async () => {
    const { cfg, runner, budget, s, add } = setup();
    const engine = new LiveEngine(cfg, runner, budget, new StubStt());
    engine.attach(s);
    s.handle({ v: 1, type: "live.set", on: false } as ClientMessage, "c");
    engine.transcript(s, said("seg", "hello there", Date.now()));
    add("a");
    await new Promise((r) => setTimeout(r, 300));
    expect(s.state.rounds).toHaveLength(0);
    engine.stop();
  });
});
