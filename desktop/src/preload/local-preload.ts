// Preload for the app's own pages (static/connect.html, static/message.html),
// loaded from the app's files. The main process checks that the sender is one
// of those files.

import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("livepadApp", {
  strings: () => ipcRenderer.invoke("app:strings") as Promise<Record<string, string>>,
  retry: () => ipcRenderer.invoke("app:retry"),
  parseLink: (link: string) => ipcRenderer.invoke("app:parseLink", String(link)) as Promise<{ host: string; token: string } | null>,
  connect: (host: string, token: string) => ipcRenderer.invoke("app:connect", String(host), String(token)) as Promise<{ ok: boolean; error?: string }>,
  cancel: () => ipcRenderer.invoke("app:cancel"),
});
