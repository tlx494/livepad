import { describe, expect, it } from "vitest";
import { HearingWatch, micLevel, micTrouble } from "../src/logic/mic.js";

describe("mic", () => {
  it("names the real reason it did not start", () => {
    expect(micTrouble(new DOMException("", "NotAllowedError"))).toBe("denied");
    expect(micTrouble(new DOMException("", "NotFoundError"))).toBe("none");
    expect(micTrouble(new DOMException("", "NotReadableError"))).toBe("busy");
    expect(micTrouble(undefined)).toBe("busy");
  });
  it("measures level as RMS", () => {
    expect(micLevel(new Float32Array(0))).toBe(0);
    expect(micLevel(Float32Array.from([0.5, -0.5]))).toBeCloseTo(0.5);
  });
});

describe("what the mic hears", () => {
  /** a level every 100 ms from [a] to [b] */
  const feed = (w: HearingWatch, v: number, a: number, b: number) => {
    for (let t = a; t <= b; t += 100) w.onLevel(v, t);
  };
  it("is listening in a quiet room, however long", () => {
    const w = new HearingWatch();
    feed(w, 0.004, 0, 20_000);
    expect(w.state(20_000)).toBe("listening");
  });
  it("hears sound, then words, then goes back to listening", () => {
    const w = new HearingWatch();
    feed(w, 0.1, 0, 1000);
    expect(w.state(1000)).toBe("hearing");
    w.onWords(1200);
    expect(w.state(1200)).toBe("words");
    feed(w, 0.004, 1300, 6000);
    expect(w.state(6000)).toBe("listening");
  });
  it("says so after 6 s of sound with no words, until a word comes", () => {
    const w = new HearingWatch();
    feed(w, 0.1, 0, 5900);
    expect(w.state(5900)).toBe("hearing");
    feed(w, 0.1, 6000, 8000);
    expect(w.state(8000)).toBe("noWords");
    w.onWords(8100);
    expect(w.state(8100)).toBe("words");
  });
  it("coughs far apart are not six seconds of talking", () => {
    const w = new HearingWatch();
    for (const t of [0, 3000, 6000, 9000]) {
      feed(w, 0.1, t, t + 200);
      feed(w, 0.004, t + 300, t + 2900);
    }
    feed(w, 0.1, 12_000, 12_200);
    expect(w.state(12_200)).toBe("hearing");
  });
  it("a muted mic is silent after 5 s, and not once it hears again", () => {
    const w = new HearingWatch();
    feed(w, 0.0005, 0, 4900);
    expect(w.state(4900)).toBe("listening");
    feed(w, 0.0005, 5000, 5000);
    expect(w.state(5000)).toBe("silent");
    feed(w, 0.2, 5100, 5100);
    expect(w.state(5100)).toBe("hearing");
  });
});
