// Pop out and pop in from the main view. One floating view at a time: the
// desktop app's overlay window, a Document PiP window, or a popup. While it is
// up, the main view shows a quiet "popped out" layer over its page with Pop in.
//
// Document PiP mounts the overlay view in the PiP document on a second
// connection (its own client of the session, like every other view), so the
// opener tab being hidden or throttled does not matter to it.
import type { Connection } from "../net/connection.js";
import type { CanvasView } from "../ui/canvas.js";
import { overlayStrings as s } from "../strings.overlay.js";
import { getHost, type LivepadHost } from "./host.js";
import { onHostCommand } from "./commands.js";
import type { PopupHost } from "./popup.js";
import { POPUP_NAME } from "./popup.js";
import { popupFeatures } from "../logic/overlay.js";
import { mountOverlay } from "../ui/overlay.js";
import { h, iconButton, outlineButton } from "../ui/kit.js";

export interface PopOutContext {
  conn: Connection;
  token: string;
  baseUrl: string;
  /** element the "popped out" layer covers (the page's stage) */
  stage: () => HTMLElement | null;
  /** the page in this window, for the way out and back */
  canvas?: CanvasView;
  /** called after pop in so the main view can fit its page again */
  onPopIn?: () => void;
}

export interface PopOut {
  host: LivepadHost;
  button: HTMLButtonElement;
  layer: HTMLDivElement;
  popOut(): Promise<boolean>;
  popIn(): Promise<void>;
}

export function mountPopOut(ctx: PopOutContext): PopOut {
  const host: LivepadHost = getHost({
    mountPip: (pipWin, o) => {
      const root = pipWin.document.createElement("div");
      root.id = "app";
      pipWin.document.body.append(root);
      return mountOverlay({ root, host, token: ctx.token, sessionId: o.sessionId, baseUrl: ctx.baseUrl });
    },
  });

  const button = iconButton("pip", s.popOutLabel, { class: "lp-icon-btn lp-popout-btn", id: "pop-out", "data-pop": host.kind });
  button.hidden = !host.caps.popOut;
  const layer = h("div", { class: "lp-popped", id: "popped", hidden: "", role: "status" });
  const title = h("div", { class: "lp-popped-title" }, s.poppedOut);
  const back = outlineButton(s.popIn, { id: "pop-in", "aria-label": s.popInLabel });
  // the second click of a double click would turn it round again
  back.onclick = (e) => void (e.detail > 1 || api.popIn());
  const note = h("div", { class: "lp-pop-note", id: "pop-note" });
  layer.append(title, back, note);

  const place = () => {
    const stage = ctx.stage();
    if (stage && layer.parentElement !== stage) stage.append(layer);
  };

  const render = () => {
    const up = host.state().poppedOut;
    layer.hidden = !up;
    button.setAttribute("aria-pressed", String(up));
    button.disabled = up;
    if (up) {
      place();
      title.textContent = s.poppedOut;
      back.style.display = "";
      note.replaceChildren();
      if (host.kind === "popup") note.textContent = s.popupNote;
    }
  };
  host.onState(() => {
    const was = !layer.hidden;
    render();
    if (was && layer.hidden) ctx.onPopIn?.();
  });

  const blocked = (url: string) => {
    place();
    layer.hidden = false;
    title.textContent = s.popupBlocked;
    back.style.display = "none"; // the kit button sets display, so [hidden] alone does not hide it
    const a = h("a", { href: url, target: POPUP_NAME, id: "pop-open" }, s.popupOpen);
    a.onclick = (e) => {
      e.preventDefault();
      const st = ctx.conn.state;
      const page = st?.pages.find((p) => p.id === st.currentPageId);
      const w = window.open(url, POPUP_NAME, popupFeatures(page?.aspect ?? 4 / 3));
      title.textContent = s.poppedOut;
      back.style.display = "";
      if (!(host as PopupHost).adopt?.(w)) render();
    };
    note.replaceChildren(a);
  };

  const api: PopOut = {
    host,
    button,
    layer,
    async popOut() {
      const st = ctx.conn.state;
      const page = st?.pages.find((p) => p.id === st.currentPageId);
      if (!st || !page || host.state().poppedOut) return false;
      const ok = await host.popOut({ sessionId: st.id, pageId: page.id, aspect: page.aspect });
      const url = !ok && host.kind === "popup" ? (host as PopupHost).lastUrl?.() : null;
      if (url && !host.state().poppedOut) blocked(url);
      else render();
      return ok;
    },
    async popIn() {
      await host.popIn();
      title.textContent = s.poppedOut;
      back.style.display = "";
      render();
    },
  };
  const canvas = ctx.canvas;
  if (canvas)
    host.setFlight?.({
      picture: (leaving) => {
        if (leaving) canvas.finish();
        return canvas.picture();
      },
      place: () => {
        canvas.refit();
        return canvas.place();
      },
    });
  button.onclick = () => void api.popOut();
  // the desktop app's Pop out shortcut, menu item and tray item
  onHostCommand(window, "popOut", () => api.popOut());
  // closing the main tab takes the popup with it
  window.addEventListener("pagehide", () => {
    if (host.kind === "popup" && host.state().poppedOut) void host.popIn();
  });
  render();
  (window as unknown as { livepadPopOut: unknown }).livepadPopOut = api;
  return api;
}
