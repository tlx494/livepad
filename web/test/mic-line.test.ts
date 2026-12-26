// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { LEFT_MS, MicLine } from "../src/ui/mic-line.js";
import { inkOn } from "../src/ui/scribble.js";

describe("the row with the live words", () => {
  it("the words come first and Scribble is at their right", () => {
    const l = new MicLine(() => {});
    expect([...l.el.children].map((c) => c.className)).toEqual(["mic-words", "scribble"]);
  });
  it("Scribble is there while this window's mic is on", () => {
    const l = new MicLine(() => {});
    l.say("from the phone");
    expect(l.el.classList.contains("drawing")).toBe(false);
    l.on(true);
    expect(l.el.classList.contains("drawing")).toBe(true);
    l.on(false);
    expect(l.el.classList.contains("drawing")).toBe(false);
  });
  it("the pop out hears how loud the other window's mic is, and stops when it does", async () => {
    const here = new MicLine(() => {});
    const out = new MicLine(() => {});
    here.share(true);
    out.share(false);
    here.on(true);
    here.level(0.2);
    await new Promise((r) => setTimeout(r, 60));
    expect(out.el.classList.contains("drawing")).toBe(true);
    await new Promise((r) => setTimeout(r, 600));
    expect(out.el.classList.contains("drawing")).toBe(false);
    here.close();
    out.close();
  });
  it("says why a forgotten mic went off until somebody is back and has read it", () => {
    vi.useFakeTimers();
    const l = new MicLine(() => {});
    l.on(true);
    l.on(false);
    l.leave("off, because");
    vi.advanceTimersByTime(3_600_000);
    expect([l.el.hidden, l.el.textContent]).toEqual([false, "off, because"]);
    l.seen();
    vi.advanceTimersByTime(LEFT_MS - 1000);
    l.seen();
    expect(l.el.hidden).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(l.el.hidden).toBe(true);
    vi.useRealTimers();
  });
  it("the next press takes that line away at once", () => {
    const l = new MicLine(() => {});
    l.leave("off, because");
    l.on(true);
    expect(l.el.textContent).not.toContain("because");
    l.on(false);
    expect(l.el.hidden).toBe(true);
    l.close();
  });
  it("is the pen's colour, made lighter or darker only where it could not be seen", () => {
    expect(inkOn("#1C1C1E", "#ffffff")).toBe("#1C1C1E");
    expect(inkOn("#1C1C1E", "#000000")).toBe("#ececef");
    expect(inkOn("#FF3B30", "#000000")).toBe("#FF3B30");
    expect(inkOn("#0040DD", "#000000")).not.toBe("#0040DD");
  });
});
