// The desktop side of the host seam (web/src/host/host.ts, architecture-review-3
// section 4). Runs sandboxed in the main window and the overlay. The main
// process answers `livepad:init` only for those two windows on the chosen
// server's origin; anywhere else nothing is exposed. Every handler in the main
// process checks the sender's origin again.

import { contextBridge, ipcRenderer } from "electron";

interface HostState {
  poppedOut: boolean;
  clickThrough: boolean;
  windowOpacity: number;
}

interface Init {
  role: "main" | "overlay";
  caps: Record<string, boolean>;
  state: HostState;
  clickThroughShortcut?: string;
  shortcuts?: Record<string, string>;
}

const init = ipcRenderer.sendSync("livepad:init") as Init | null;

if (init) {
  let state: HostState = { ...init.state };
  const stateFns = new Set<(s: HostState) => void>();
  const commandFns = new Set<(c: string) => void>();
  ipcRenderer.on("livepad:state", (_e, s: HostState) => {
    state = { ...s };
    for (const fn of [...stateFns]) fn({ ...state });
  });
  ipcRenderer.on("livepad:command", (_e, c: string) => {
    const cmd = String(c);
    for (const fn of [...commandFns]) fn(cmd);
    // the page's own world sees these as plain DOM events: "livepadhost:capture", "livepadhost:popout"
    window.dispatchEvent(new Event(`livepadhost:${cmd.toLowerCase()}`));
  });

  // The handle: while click-through is on, mouse moves are still forwarded to
  // the page; when the pointer is over an element marked data-lp-clickable
  // (the overlay view's handle), clicks come back until it leaves.
  if (init.role === "overlay") {
    let over = false;
    const check = (e: MouseEvent) => {
      const t = e.target as Element | null;
      const now = !!(t && typeof t.closest === "function" && t.closest("[data-lp-clickable]"));
      if (now !== over) {
        over = now;
        ipcRenderer.send("livepad:handleHover", now);
      }
    };
    window.addEventListener("mousemove", check, { capture: true, passive: true });
    window.addEventListener("mouseover", check, { capture: true, passive: true });
    document.addEventListener("mouseleave", () => {
      if (over) {
        over = false;
        ipcRenderer.send("livepad:handleHover", false);
      }
    });
  }

  const host = {
    v: 1 as const,
    kind: "electron" as const,
    caps: { ...init.caps },
    role: init.role,
    popOut: (o: { sessionId: string; pageId: string; aspect: number }): Promise<boolean> =>
      ipcRenderer.invoke("livepad:popOut", { sessionId: String(o?.sessionId ?? ""), pageId: String(o?.pageId ?? ""), aspect: Number(o?.aspect) }),
    popIn: (): Promise<void> => ipcRenderer.invoke("livepad:popIn"),
    state: (): HostState => ({ ...state }),
    onState: (fn: (s: HostState) => void): (() => void) => {
      stateFns.add(fn);
      return () => {
        stateFns.delete(fn);
      };
    },
    setClickThrough: (on: boolean): Promise<void> => ipcRenderer.invoke("livepad:setClickThrough", !!on),
    setWindowOpacity: (v: number): Promise<void> => ipcRenderer.invoke("livepad:setWindowOpacity", Number(v)),
    setSize: (o: { width: number; height: number }): Promise<void> =>
      ipcRenderer.invoke("livepad:setSize", { width: Number(o?.width), height: Number(o?.height) }),
    captureUnder: async (r: { x: number; y: number; width: number; height: number }): Promise<Blob | null> => {
      const bytes = (await ipcRenderer.invoke("livepad:captureUnder", {
        x: Number(r?.x),
        y: Number(r?.y),
        width: Number(r?.width),
        height: Number(r?.height),
      })) as Uint8Array | null;
      return bytes ? new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "image/png" }) : null;
    },
    /** not in review section 4: the page says the pointer is over its handle, so clicks come back while it is */
    setHandleHover: (over: boolean): void => ipcRenderer.send("livepad:handleHover", !!over),
    /** not in review section 4: commands from the shortcut or the tray ("capture") */
    onCommand: (fn: (c: string) => void): (() => void) => {
      commandFns.add(fn);
      return () => {
        commandFns.delete(fn);
      };
    },
    ...(init.clickThroughShortcut ? { clickThroughShortcut: init.clickThroughShortcut } : {}),
    shortcuts: { ...(init.shortcuts ?? {}) },
  };
  contextBridge.exposeInMainWorld("livepadHost", host);
}
