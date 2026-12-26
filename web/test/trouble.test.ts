import { describe, expect, it, vi } from "vitest";
import type { ServerMessage } from "../../shared/src/protocol.js";
import { strings as server } from "../../server/src/strings.js";
import { causeOf, isRoundNotice, roundNews, speechTrouble, TroubleWatch, type Cause } from "../src/logic/trouble.js";

describe("why no options came", () => {
  it("names the key that is refused, before the one with no credit, before the one that is away", () => {
    expect(causeOf({ anthropic: "works", runpod: "refused" })).toEqual({ what: "refused", key: "runpod" });
    expect(causeOf({ anthropic: "no_credit", runpod: "refused" })).toEqual({ what: "refused", key: "runpod" });
    expect(causeOf({ anthropic: "no_credit", runpod: "unreachable" })).toEqual({ what: "no_credit", key: "anthropic" });
    expect(causeOf({ anthropic: "works", runpod: "unreachable" })).toEqual({ what: "down", key: "runpod" });
  });
  it("neither answers: the computer has no internet", () => {
    expect(causeOf({ anthropic: "unreachable", runpod: "unreachable" })).toEqual({ what: "offline" });
  });
  it("both work, or the computer did not say: no cause is made up", () => {
    expect(causeOf({ anthropic: "works", runpod: "works" })).toEqual({ what: "unknown" });
    expect(causeOf({})).toEqual({ what: "unknown" });
  });
  it("knows the server's own lines about a round", () => {
    expect(isRoundNotice(server.roundFailed)).toBe(true);
    expect(isRoundNotice(server.directorFailed)).toBe(true);
    expect(isRoundNotice(server.sliderFailed)).toBe(false);
  });
});

describe("it is said once", () => {
  const make = (causes: Cause[]) => {
    const now = { t: 0 };
    const say = vi.fn();
    const clear = vi.fn();
    const look = vi.fn(async () => causes.length > 1 ? causes.shift()! : causes[0]!);
    return { w: new TroubleWatch(look, say, clear, () => now.t), say, clear, look, now };
  };
  const refused: Cause = { what: "refused", key: "anthropic" };

  it("not again every round, and the keys are not tested every round", async () => {
    const { w, say, look, now } = make([refused]);
    for (let i = 0; i < 5; i++) {
      await w.failed();
      now.t += 5000;
    }
    expect(say.mock.calls).toEqual([[refused]]);
    expect(look).toHaveBeenCalledTimes(1);
    now.t += 60_000;
    await w.failed();
    expect(look).toHaveBeenCalledTimes(2);
    expect(say).toHaveBeenCalledTimes(1);
  });
  it("two failures at once ask once", async () => {
    const { w, look } = make([refused]);
    await Promise.all([w.failed(), w.failed()]);
    expect(look).toHaveBeenCalledTimes(1);
  });
  it("another cause is news", async () => {
    const { w, say, now } = make([{ what: "offline" }, refused]);
    await w.failed();
    now.t += 61_000;
    await w.failed();
    expect(say.mock.calls).toEqual([[{ what: "offline" }], [refused]]);
  });
  it("an option that lands clears it, and the next failure is said again", async () => {
    const { w, say, clear } = make([refused]);
    await w.failed();
    w.landed();
    expect(clear).toHaveBeenCalledTimes(1);
    w.landed();
    expect(clear).toHaveBeenCalledTimes(1);
    await w.failed();
    expect(say).toHaveBeenCalledTimes(2);
  });
  it("an option that lands while it looks: nothing is said", async () => {
    let answer: (c: Cause) => void = () => {};
    const say = vi.fn();
    const w = new TroubleWatch(() => new Promise((r) => (answer = r)), say, () => {}, () => 0);
    const p = w.failed();
    w.landed();
    answer(refused);
    await p;
    expect(say).not.toHaveBeenCalled();
  });
});

describe("roundNews", () => {
  const rounds = (...st: string[]) => ({ rounds: [{ id: "r1", options: st.map((status, i) => ({ id: `o${i}`, status })) }] }) as unknown as Parameters<typeof roundNews>[0];
  const ready = { v: 1, type: "option.ready", option: { id: "o0", roundId: "r1" } } as unknown as ServerMessage;
  const failed = (reason = "HTTP 402") => ({ v: 1, type: "option.failed", roundId: "r1", optionId: "o0", reason }) as ServerMessage;
  it("a round is good when all of it landed", () => {
    expect(roundNews(rounds("ready", "pending", "pending"), ready)).toBeNull();
    expect(roundNews(rounds("ready", "ready", "ready"), ready)).toBe("good");
  });
  it("without the AI one option still lands: that clears nothing", () => {
    expect(roundNews(rounds("ready", "failed", "failed"), ready)).toBeNull();
    expect(roundNews(rounds("pending", "failed", "failed"), { v: 1, type: "notice", level: "warn", text: server.directorFailed })).toBe("bad");
  });
  it("the pictures' account failing sends no notice, only failed options", () => {
    expect(roundNews(rounds("failed", "failed", "pending"), failed())).toBeNull();
    expect(roundNews(rounds("failed", "failed", "failed"), failed())).toBe("bad");
  });
  it("one that failed among others is no trouble, nor a round that made way for a newer one", () => {
    expect(roundNews(rounds("ready", "ready", "failed"), failed())).toBeNull();
    expect(roundNews(rounds("failed", "failed", "failed"), failed(server.optionSuperseded))).toBeNull();
  });
});

describe("speech", () => {
  it("knows which of the server's lines the Keys screen can help with, and drops the file's name", () => {
    expect(speechTrouble(server.speechKeyRefusedOff)).toEqual({ what: "refused", key: "deepgram" });
    expect(speechTrouble(server.speechNoKeyOff)).toEqual({ what: "missing", key: "deepgram" });
    expect(speechTrouble(server.speechNoCreditOff)).toEqual({ what: "no_credit", key: "deepgram" });
  });
  it("leaves alone what is no trouble with a key", () => {
    for (const t of [server.speechUnreachable, server.speechWaiting, server.speechNoKey, server.roundFailed]) expect(speechTrouble(t)).toBeNull();
  });
  it("where speech goes on in the computer's own recogniser, that is said too", () => {
    expect(speechTrouble(server.speechKeyRefused)).toEqual({ what: "refused", key: "deepgram", goesOn: true });
    expect(speechTrouble(server.speechNoCredit)).toEqual({ what: "no_credit", key: "deepgram", goesOn: true });
  });
});
