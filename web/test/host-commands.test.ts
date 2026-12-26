// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { onHostCommand } from "../src/host/commands.js";

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("desktop app commands", () => {
  it("runs capture on livepadhost:capture and pop out on livepadhost:popout, each only its own", async () => {
    const calls: string[] = [];
    const off1 = onHostCommand(window, "capture", () => calls.push("capture"));
    const off2 = onHostCommand(window, "popOut", () => calls.push("popOut"));
    window.dispatchEvent(new Event("livepadhost:capture"));
    await tick();
    window.dispatchEvent(new Event("livepadhost:popout"));
    await tick();
    expect(calls).toEqual(["capture", "popOut"]);
    off1();
    off2();
    window.dispatchEvent(new Event("livepadhost:capture"));
    await tick();
    expect(calls).toEqual(["capture", "popOut"]);
  });

  it("drops a repeat while the last run is still going, then takes the next", async () => {
    let n = 0;
    let release: () => void = () => {};
    const off = onHostCommand(window, "capture", () => {
      n++;
      return new Promise<void>((r) => (release = r));
    });
    window.dispatchEvent(new Event("livepadhost:capture"));
    await tick();
    window.dispatchEvent(new Event("livepadhost:capture"));
    await tick();
    expect(n).toBe(1);
    release();
    await tick();
    await tick();
    window.dispatchEvent(new Event("livepadhost:capture"));
    await tick();
    expect(n).toBe(2);
    off();
  });

  it("a failing run does not block the next", async () => {
    let n = 0;
    const off = onHostCommand(window, "popOut", () => {
      n++;
      throw new Error("no page");
    });
    window.dispatchEvent(new Event("livepadhost:popout"));
    await tick();
    await tick();
    window.dispatchEvent(new Event("livepadhost:popout"));
    await tick();
    expect(n).toBe(2);
    off();
  });
});
