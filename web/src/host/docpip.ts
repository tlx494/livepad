// Document Picture-in-Picture: a floating window above other apps, with a
// thin title bar, in Chrome and Edge on a secure origin (localhost counts).
// The overlay view is mounted into the PiP document by the page's mounter;
// closing the PiP window is a pop in.

import { HostStateBox, NO_CAPS, type FloatingMount, type LivepadHost, type PipMounter, type PopOutOptions } from "./host.js";
import { pipSize } from "../logic/overlay.js";

interface DocPipApi {
  requestWindow(o?: { width?: number; height?: number; disallowReturnToOpener?: boolean; preferInitialWindowPlacement?: boolean }): Promise<Window>;
  window: Window | null;
}

function api(win: Window): DocPipApi | undefined {
  return (win as unknown as { documentPictureInPicture?: DocPipApi }).documentPictureInPicture;
}

export function hasDocPip(win: Window): boolean {
  return !!api(win) && win.isSecureContext !== false;
}

/** Copy every style sheet of the opener into the PiP document. */
export function copyStyles(from: Document, to: Document): void {
  for (const sheet of Array.from(from.styleSheets)) {
    try {
      const style = to.createElement("style");
      style.textContent = Array.from(sheet.cssRules).map((r) => r.cssText).join("\n");
      to.head.appendChild(style);
    } catch {
      // cross-origin sheet: link it instead
      if (sheet.href) {
        const link = to.createElement("link");
        link.rel = "stylesheet";
        link.href = sheet.href;
        to.head.appendChild(link);
      }
    }
  }
  // the theme lives in attributes and inline custom properties on <html>
  const src = from.documentElement;
  for (const a of Array.from(src.attributes)) to.documentElement.setAttribute(a.name, a.value);
}

export function docPipHost(win: Window, mount: PipMounter): LivepadHost {
  const box = new HostStateBox();
  let pip: Window | null = null;
  let mounted: FloatingMount | null = null;
  let opening = false;

  const closeDown = () => {
    try {
      mounted?.unmount();
    } catch {
      /* already gone with its window */
    }
    mounted = null;
    pip = null;
    box.set({ poppedOut: false });
  };

  return {
    v: 1,
    kind: "docpip",
    caps: { ...NO_CAPS, popOut: true, alwaysOnTop: true, resize: true },
    async popOut(o: PopOutOptions) {
      const a = api(win);
      if (!a || pip || opening || a.window) return false;
      opening = true;
      try {
        const size = pipSize(o.aspect);
        const w = await a.requestWindow({ width: size.width, height: size.height });
        pip = w;
        copyStyles(win.document, w.document);
        w.document.documentElement.classList.add("lp-pip");
        w.addEventListener("pagehide", closeDown, { once: true });
        mounted = mount(w, o);
        box.set({ poppedOut: true });
        return true;
      } catch (e) {
        console.warn("Document PiP refused", e);
        closeDown();
        return false;
      } finally {
        opening = false;
      }
    },
    async popIn() {
      const w = pip;
      if (!w) return;
      w.close();
      closeDown();
    },
    state: () => box.get(),
    onState: (fn) => box.on(fn),
    setClickThrough: async () => {},
    setWindowOpacity: async () => {},
    async setSize(o) {
      // PiP windows may be resized only from a user gesture inside them; try and ignore refusal
      try {
        pip?.resizeTo(Math.round(o.width), Math.round(o.height));
      } catch {
        /* refused without a gesture */
      }
    },
    captureUnder: async () => null,
  };
}
