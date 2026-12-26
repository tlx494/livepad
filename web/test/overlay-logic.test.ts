import { describe, expect, it } from "vitest";
import {
  barControls,
  captureBeforeSend,
  clampOpacity,
  clampTint,
  gripSize,
  overlayHref,
  pageRectInView,
  paperAlpha,
  parseOverlayParams,
  parsePrefs,
  pictureAlpha,
  popupFeatures,
  prefsText,
  presetSize,
  tipPlace,
  windowControls,
  within,
} from "../src/logic/overlay.js";
import { NO_CAPS } from "../src/host/host.js";

const ALL = { popOut: true, alwaysOnTop: true, transparent: true, clickThrough: true, windowOpacity: true, captureUnder: true, resize: true };

describe("tint and opacity", () => {
  it("clamps the tint to 0..100 and the opacity to 0.2..1", () => {
    expect(clampTint(-5)).toBe(0);
    expect(clampTint(33.4)).toBe(33);
    expect(clampTint(190)).toBe(100);
    expect(clampTint(NaN)).toBe(100);
    expect(clampOpacity(0)).toBe(0.2);
    expect(clampOpacity(2)).toBe(1);
    expect(clampOpacity(0.5)).toBe(0.5);
  });
  it("paper is opaque unless the host is see-through", () => {
    expect(paperAlpha(false, 10)).toBe(1);
    expect(paperAlpha(true, 25)).toBe(0.25);
    expect(paperAlpha(true, 100)).toBe(1);
  });
  it("is solid by default; a see-through setting from before is let go once, a later one is kept", () => {
    const solid = { tint: 100, showCapture: false };
    expect(parsePrefs(null)).toEqual(solid);
    expect(parsePrefs("{broken")).toEqual(solid);
    expect(parsePrefs('{"tint":20,"showCapture":true}')).toEqual(solid);
    expect(parsePrefs(prefsText({ tint: 35, showCapture: true }))).toEqual({ tint: 35, showCapture: true });
  });
  it("the page's capture is hidden unless shown; a picked option keeps the underlay strength", () => {
    expect(pictureAlpha({ showCapture: false, underlay: 0.4, isOption: false })).toBe(0);
    expect(pictureAlpha({ showCapture: true, underlay: 0.4, isOption: false })).toBe(0.4);
    expect(pictureAlpha({ showCapture: false, underlay: 0.7, isOption: true })).toBe(0.7);
  });
});

describe("which controls a host gets", () => {
  it("host none: drawing controls only", () => {
    expect(windowControls(NO_CAPS)).toEqual([]);
    expect(barControls(NO_CAPS)).toEqual(["pen", "highlighter", "eraser", "colour", "undo", "options", "send"]);
  });
  it("a host with everything gets every window control in order", () => {
    expect(windowControls(ALL)).toEqual(["seeThrough", "clickThrough", "showCapture", "capture", "sizes", "popIn"]);
  });
  it("Document PiP: sizes and pop in only", () => {
    expect(windowControls({ ...NO_CAPS, popOut: true, alwaysOnTop: true, resize: true })).toEqual(["sizes", "popIn"]);
  });
});

describe("where a name goes", () => {
  const view = { width: 300, height: 200 };
  const tip = { width: 80, height: 24 };
  it("under its control, in the middle", () => {
    expect(tipPlace({ x: 100, y: 10, width: 32, height: 32 }, tip, view)).toEqual({ x: 76, y: 48 });
  });
  it("never past an edge, and over the control at the foot", () => {
    expect(tipPlace({ x: 2, y: 10, width: 32, height: 32 }, tip, view).x).toBe(4);
    expect(tipPlace({ x: 270, y: 10, width: 32, height: 32 }, tip, view).x).toBe(216);
    expect(tipPlace({ x: 100, y: 170, width: 24, height: 24 }, tip, view).y).toBe(140);
  });
});

describe("sizes", () => {
  it("presets keep the page's shape", () => {
    expect(presetSize("s", 4 / 3)).toEqual({ width: 320, height: 240 });
    expect(presetSize("m", 1)).toEqual({ width: 480, height: 480 });
    expect(presetSize("l", 16 / 9)).toEqual({ width: 720, height: 405 });
  });
  it("the grip locks the aspect and clamps to the minimum", () => {
    expect(gripSize({ width: 400, height: 300 }, 80, 10, 4 / 3)).toEqual({ width: 480, height: 360 });
    expect(gripSize({ width: 400, height: 300 }, 0, 60, 4 / 3)).toEqual({ width: 480, height: 360 });
    expect(gripSize({ width: 400, height: 300 }, -900, 0, 4 / 3)).toEqual({ width: 240, height: 180 });
  });
  it("popup features name a size", () => {
    expect(popupFeatures(4 / 3)).toBe("popup,width=480,height=360");
  });
});

describe("addresses", () => {
  it("builds the overlay address and keeps the token hash", () => {
    expect(overlayHref("http://192.168.1.20:7777/?x=1#token=abc", "s-1")).toBe("http://192.168.1.20:7777/?view=overlay&session=s-1#token=abc");
  });
  it("parses the overlay switch", () => {
    expect(parseOverlayParams("?view=overlay&session=a")).toEqual({ overlay: true, sessionId: "a" });
    expect(parseOverlayParams("")).toEqual({ overlay: false, sessionId: null });
  });
});

describe("capture", () => {
  it("rounds the page rectangle outwards and clips it to the view", () => {
    expect(pageRectInView({ x: 10.4, y: -3, width: 300.2, height: 500 }, { width: 320, height: 240 })).toEqual({ x: 10, y: 0, width: 301, height: 240 });
  });
  it("every Send captures afresh, but never replaces a picture he added", () => {
    expect(captureBeforeSend({ picture: undefined, canCapture: true })).toBe(true);
    expect(captureBeforeSend({ picture: "refs/cap_ab12.png", canCapture: true })).toBe(true);
    expect(captureBeforeSend({ picture: "refs/ref_ab12.png", canCapture: true })).toBe(false);
    expect(captureBeforeSend({ picture: undefined, canCapture: false })).toBe(false);
  });
});

describe("the picture Send waits for", () => {
  it("keeps the capture's own answer, so the line can name the real reason", async () => {
    expect(await within(Promise.resolve("ok"), 50)).toBe("ok");
    expect(await within(Promise.resolve("refused"), 50)).toBe("refused");
    expect(await within(Promise.reject(new Error("gone")), 50)).toBe("failed");
  });
  it("is late, not refused, when it takes too long", async () => {
    expect(await within(new Promise(() => {}), 5)).toBe("late");
  });
});
