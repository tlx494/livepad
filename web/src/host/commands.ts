// Commands from the desktop app's shortcuts, menu and tray. The Electron preload
// dispatches them on the page's window as plain events (desktop/src/preload/preload.ts):
// "livepadhost:capture" goes to the overlay view, "livepadhost:popout" to the main view.

export const HOST_COMMAND_EVENTS = {
  capture: "livepadhost:capture",
  popOut: "livepadhost:popout",
} as const;

export type HostCommand = keyof typeof HOST_COMMAND_EVENTS;

/**
 * Runs fn on each command of this name. A command that arrives while the last run of fn
 * is still going is dropped (a held shortcut repeats). Returns the unbind function.
 */
export function onHostCommand(win: Window, cmd: HostCommand, fn: () => unknown): () => void {
  let busy = false;
  const listener = () => {
    if (busy) return;
    busy = true;
    Promise.resolve()
      .then(fn)
      .catch(() => undefined)
      .finally(() => {
        busy = false;
      });
  };
  const name = HOST_COMMAND_EVENTS[cmd];
  win.addEventListener(name, listener);
  return () => win.removeEventListener(name, listener);
}
