import { describe, expect, it } from "vitest";
import { InputClock, navigationAllowed, originOf, permissionAllowed, permissionCheckAllowed, senderAllowed } from "../src/main/gate.js";

const chosen = "http://127.0.0.1:7777";

describe("origin checks", () => {
  it("originOf", () => {
    expect(originOf("http://127.0.0.1:7777/?view=overlay#token=x")).toBe(chosen);
    expect(originOf("file:///Applications/x.html")).toBeNull();
    expect(originOf("nonsense")).toBeNull();
    expect(originOf(undefined)).toBeNull();
  });
  it("every handler: only the chosen server's origin", () => {
    expect(senderAllowed(chosen, chosen)).toBe(true);
    expect(senderAllowed("http://127.0.0.1:7778", chosen)).toBe(false);
    expect(senderAllowed("http://localhost:7777", chosen)).toBe(false);
    expect(senderAllowed("https://evil.example", chosen)).toBe(false);
    expect(senderAllowed("null", chosen)).toBe(false);
    expect(senderAllowed(undefined, chosen)).toBe(false);
    expect(senderAllowed(chosen, null)).toBe(false);
  });
  it("navigation and new windows: only the chosen origin", () => {
    expect(navigationAllowed(`${chosen}/pair`, chosen)).toBe(true);
    expect(navigationAllowed("https://example.com/", chosen)).toBe(false);
    expect(navigationAllowed("file:///etc/passwd", chosen)).toBe(false);
    expect(navigationAllowed(`${chosen}/`, null)).toBe(false);
  });
});

describe("capture gate", () => {
  it("allows a capture only within a second of a real input", () => {
    const c = new InputClock(1000);
    expect(c.allowed(5000)).toBe(false);
    c.mark(5000);
    expect(c.allowed(5000)).toBe(true);
    expect(c.allowed(6000)).toBe(true);
    expect(c.allowed(6001)).toBe(false);
    expect(c.allowed(4999)).toBe(false);
  });
});

describe("permissions", () => {
  it("microphone for the chosen origin only", () => {
    expect(permissionAllowed("media", { origin: chosen, mediaTypes: ["audio"] }, chosen)).toBe(true);
    expect(permissionAllowed("media", { origin: chosen, mediaTypes: ["video"] }, chosen)).toBe(false);
    expect(permissionAllowed("media", { origin: chosen, mediaTypes: ["audio", "video"] }, chosen)).toBe(false);
    expect(permissionAllowed("media", { origin: chosen, mediaTypes: [] }, chosen)).toBe(false);
    expect(permissionAllowed("media", { origin: "https://evil.example", mediaTypes: ["audio"] }, chosen)).toBe(false);
  });
  it("everything else refused, except clipboard writes from the chosen origin", () => {
    for (const p of ["geolocation", "notifications", "midi", "openExternal", "fullscreen", "display-capture", "hid", "serial", "usb"]) {
      expect(permissionAllowed(p, { origin: chosen }, chosen)).toBe(false);
    }
    expect(permissionAllowed("clipboard-sanitized-write", { origin: chosen }, chosen)).toBe(true);
    expect(permissionAllowed("clipboard-sanitized-write", { origin: "https://evil.example" }, chosen)).toBe(false);
  });
  it("checks follow the same rule", () => {
    expect(permissionCheckAllowed("media", chosen, "audio", chosen)).toBe(true);
    expect(permissionCheckAllowed("media", chosen, "video", chosen)).toBe(false);
    expect(permissionCheckAllowed("media", "https://evil.example", "audio", chosen)).toBe(false);
    expect(permissionCheckAllowed("geolocation", chosen, undefined, chosen)).toBe(false);
  });
});
