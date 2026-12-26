// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { getHost, noneHost, NO_CAPS, type LivepadHost } from "../src/host/host.js";
import { popupHost } from "../src/host/popup.js";
import { docPipHost } from "../src/host/docpip.js";
import { electronHost } from "../src/host/electron.js";

function fakeWin(o: { search?: string; opener?: unknown; docpip?: unknown; secure?: boolean; host?: LivepadHost; open?: (...a: unknown[]) => unknown } = {}): Window {
  return {
    location: { search: o.search ?? "", href: `http://localhost:7792/${o.search ?? ""}#t=abc` },
    opener: o.opener ?? null,
    isSecureContext: o.secure ?? true,
    documentPictureInPicture: o.docpip,
    livepadHost: o.host,
    open: o.open ?? (() => null),
    close: vi.fn(),
    document,
  } as unknown as Window;
}

describe("getHost", () => {
  it("uses the desktop app's object when present", () => {
    const provided = { ...noneHost(), kind: "electron" as const, caps: { ...NO_CAPS, transparent: true } };
    const h = getHost({ win: fakeWin({ host: provided, docpip: {} }), mountPip: () => ({ unmount() {} }) });
    expect(h.kind).toBe("electron");
    expect(h.caps.transparent).toBe(true);
    expect(h.caps.clickThrough).toBe(false);
  });
  it("takes the light desktop app's object, kind desktop", () => {
    const provided = { ...noneHost(), kind: "desktop" as const, caps: { ...NO_CAPS, captureUnder: true } };
    const h = getHost({ win: fakeWin({ host: provided, docpip: {} }), mountPip: () => ({ unmount() {} }) });
    expect(h.kind).toBe("desktop");
    expect(h.caps.captureUnder).toBe(true);
    expect(h.caps.popOut).toBe(false);
  });
  it("uses Document PiP when the browser has it and a mounter is given", () => {
    const h = getHost({ win: fakeWin({ docpip: { requestWindow: vi.fn(), window: null } }), mountPip: () => ({ unmount() {} }) });
    expect(h.kind).toBe("docpip");
    expect(h.caps.alwaysOnTop).toBe(true);
  });
  it("falls back to the popup without Document PiP or in an insecure context", () => {
    expect(getHost({ win: fakeWin() }).kind).toBe("popup");
    expect(getHost({ win: fakeWin({ docpip: {}, secure: false }), mountPip: () => ({ unmount() {} }) }).kind).toBe("popup");
  });
  it("inside an overlay popup the host's popIn closes the window", async () => {
    const win = fakeWin({ search: "?view=overlay&session=s1", opener: {} });
    const h = getHost({ win });
    expect(h.kind).toBe("popup");
    expect(h.state().poppedOut).toBe(true);
    await h.popIn();
    expect(win.close).toHaveBeenCalled();
  });
});

describe("popupHost", () => {
  it("opens the overlay address once; a second pop out is refused while one is up", async () => {
    const child = { closed: false, close: vi.fn(() => (child.closed = true)) };
    const open = vi.fn(() => child);
    const h = popupHost(fakeWin({ open }));
    expect(await h.popOut({ sessionId: "s1", pageId: "p1", aspect: 4 / 3 })).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    const [url, name, features] = open.mock.calls[0] as unknown as [string, string, string];
    expect(url).toBe("http://localhost:7792/?view=overlay&session=s1#t=abc");
    expect(name).toBe("livepad-overlay");
    expect(features).toMatch(/^popup,width=\d+,height=\d+$/);
    expect(h.state().poppedOut).toBe(true);
    expect(await h.popOut({ sessionId: "s1", pageId: "p1", aspect: 4 / 3 })).toBe(false);
    await h.popIn();
    expect(child.close).toHaveBeenCalled();
    expect(h.state().poppedOut).toBe(false);
  });
  it("reports a blocked popup and keeps the address for a link", async () => {
    const h = popupHost(fakeWin({ open: () => null }));
    expect(await h.popOut({ sessionId: "s9", pageId: "p", aspect: 1 })).toBe(false);
    expect(h.lastUrl()).toContain("session=s9");
    expect(h.state().poppedOut).toBe(false);
  });
});

describe("docPipHost", () => {
  it("mounts into the PiP window, refuses a second, and closing pops in", async () => {
    const pipDoc = document.implementation.createHTMLDocument("pip");
    const listeners: Record<string, () => void> = {};
    const pipWin = {
      document: pipDoc,
      close: vi.fn(() => listeners.pagehide?.()),
      addEventListener: (t: string, f: () => void) => (listeners[t] = f),
    } as unknown as Window;
    const docpip = { requestWindow: vi.fn(async () => pipWin), window: null as Window | null };
    const unmount = vi.fn();
    const mount = vi.fn(() => ({ unmount }));
    const h = docPipHost(fakeWin({ docpip }), mount);
    const states: boolean[] = [];
    h.onState((s) => states.push(s.poppedOut));
    expect(await h.popOut({ sessionId: "s", pageId: "p", aspect: 4 / 3 })).toBe(true);
    expect(mount).toHaveBeenCalledWith(pipWin, { sessionId: "s", pageId: "p", aspect: 4 / 3 });
    expect(pipDoc.documentElement.classList.contains("lp-pip")).toBe(true);
    expect(await h.popOut({ sessionId: "s", pageId: "p", aspect: 4 / 3 })).toBe(false);
    listeners.pagehide?.();
    expect(unmount).toHaveBeenCalled();
    expect(states).toEqual([true, false]);
  });
  it("a refused request leaves it popped in", async () => {
    const docpip = { requestWindow: vi.fn(async () => { throw new Error("NotAllowedError"); }), window: null };
    const h = docPipHost(fakeWin({ docpip }), () => ({ unmount() {} }));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await h.popOut({ sessionId: "s", pageId: "p", aspect: 1 })).toBe(false);
    expect(h.state().poppedOut).toBe(false);
  });
});

describe("electronHost", () => {
  it("fills missing capabilities with false and clamps opacity", async () => {
    const set = vi.fn(async () => {});
    const provided = { ...noneHost(), kind: "electron" as const, caps: { popOut: true } as never, setWindowOpacity: set };
    const h = electronHost(provided);
    expect(h.caps).toEqual({ ...NO_CAPS, popOut: true });
    await h.setWindowOpacity(0.05);
    expect(set).toHaveBeenCalledWith(0.2);
  });
  it("treats an unknown version as having no capabilities", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = electronHost({ ...noneHost(), v: 2 as never, caps: { ...NO_CAPS, transparent: true } });
    expect(h.caps.transparent).toBe(false);
  });
});
