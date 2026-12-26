// LivePad desktop app: an Electron shell around the web client the server
// serves (architecture-review-3, decisions 1 to 13 and 24). The drawing UI is
// the web client's; this file wires windows, the server, the host seam, menus,
// the tray, shortcuts and the capture.

import {
  app,
  BrowserWindow,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  session,
  systemPreferences,
  Tray,
  utilityProcess,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
  type UtilityProcess,
  type WebContents,
} from "electron";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, watch, writeFileSync, renameSync, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { cropRect, testBounds, type Rect } from "./geometry.js";
import { InputClock, navigationAllowed, originOf, permissionAllowed, permissionCheckAllowed, senderAllowed } from "./gate.js";
import { appMenu, trayMenu, type MenuActions, type MenuItem, type MenuState } from "./menu.js";
import { OverlayController, type DisplayInfo, type OverlayWin, type PopOutOptions } from "./overlay.js";
import { bundledEnv, chooseServer, configDir, localOrigin, readToken, resourcePaths, waitHealthy, type FetchLike } from "./server.js";
import { DEFAULT_SHORTCUTS, normalizeHost, parsePairLink, parseSettings, type DesktopSettings } from "./settings.js";
import { acceleratorLabel, shortcutsEnabled, ShortcutSet, type ShortcutAction } from "./shortcuts.js";
import { strings } from "./strings.js";

// ---------------------------------------------------------------- start-up

const TEST = process.env.LIVEPAD_TEST === "1";
/** a test instance whose windows are never shown (checks that need no picture of the screen) */
const HIDDEN = TEST && process.env.LIVEPAD_TEST_HIDDEN === "1";
const MAC = process.platform === "darwin";

if (process.env.LIVEPAD_USER_DATA) app.setPath("userData", resolve(process.env.LIVEPAD_USER_DATA));
app.commandLine.appendSwitch("mute-audio");
if (TEST && MAC) app.setActivationPolicy("accessory"); // no Dock icon for a test instance

const userData = app.getPath("userData");
const logDir = join(userData, "logs");
mkdirSync(logDir, { recursive: true });
const appLog = join(logDir, "desktop.log");
const serverLog = join(logDir, "server.log");
function trimLog(p: string): void {
  try {
    if (statSync(p).size > 1_000_000) renameSync(p, `${p}.1`);
  } catch {
    /* no log yet */
  }
}
trimLog(appLog);
trimLog(serverLog);
function log(m: string): void {
  const line = `${new Date().toISOString()} ${m}\n`;
  try {
    appendFileSync(appLog, line);
  } catch {
    /* disk full or read-only: the line still goes to stdout */
  }
  try {
    process.stdout.write(`[livepad-desktop] ${m}\n`);
  } catch {
    /* no console (a Windows app started from the Start menu) */
  }
}

if (!app.requestSingleInstanceLock()) {
  // exit, not quit: quit lets the start-up below run on and open a second set of windows
  app.exit(0);
}

// ---------------------------------------------------------------- settings

const settingsPath = join(userData, "desktop.json");
let settings: DesktopSettings = loadSettings();

function loadSettings(): DesktopSettings {
  try {
    return parseSettings(JSON.parse(readFileSync(settingsPath, "utf8")));
  } catch {
    return parseSettings({});
  }
}
let lastWritten = "";
function saveSettings(): void {
  const text = JSON.stringify(settings, null, 2) + "\n";
  lastWritten = text;
  try {
    mkdirSync(dirname(settingsPath), { recursive: true });
    writeFileSync(settingsPath, text);
  } catch (e) {
    log(`settings not saved: ${(e as Error).message}`);
  }
}
let saveTimer: NodeJS.Timeout | null = null;
function saveSoon(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(saveSettings, 400);
}

// The port to look on: desktop.json, or LIVEPAD_PORT for a run from a terminal or a test.
function effectivePort(): number {
  const env = Number(process.env.LIVEPAD_PORT);
  if (Number.isInteger(env) && env > 0 && env < 65536) return env;
  return TEST ? 7793 : settings.port;
}

const cfgDir = TEST && !process.env.LIVEPAD_CONFIG_DIR ? join(userData, "config") : configDir(process.env, homedir());
const nodeFetch = globalThis.fetch as unknown as FetchLike;
const readFileOrUndef = (p: string) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return undefined;
  }
};

// ---------------------------------------------------------------- state

interface Chosen {
  origin: string;
  token: string;
  local: boolean;
  bundled: boolean;
}
let chosen: Chosen | null = null;
let serverProc: UtilityProcess | null = null;
let serverExited = false;
let mainWin: BrowserWindow | null = null;
let pairWin: BrowserWindow | null = null;
let connectWin: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
const inputClock = new InputClock(1000);
let lastInputAt = 0;
const shortcutSet = new ShortcutSet(globalShortcut);
let shortcutLabels: Partial<Record<ShortcutAction, string>> = {};

const staticDir = join(__dirname, "..", "static");
const preloadPath = join(__dirname, "preload.js");
const localPreloadPath = join(__dirname, "local-preload.js");
const resourceRoot = process.env.LIVEPAD_RESOURCES ? resolve(process.env.LIVEPAD_RESOURCES) : app.isPackaged ? process.resourcesPath : join(__dirname, "..", "..");
const trayDir = app.isPackaged ? join(process.resourcesPath, "tray") : join(__dirname, "..", "build", "tray");

function secureWebPreferences(preload?: string): Electron.WebPreferences {
  return {
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    spellcheck: false,
    backgroundThrottling: false,
    ...(preload ? { preload } : {}),
  };
}

// ---------------------------------------------------------------- displays

function displayInfo(d: Electron.Display): DisplayInfo {
  return { id: String(d.id), workArea: d.workArea, bounds: d.bounds, scaleFactor: d.scaleFactor };
}

// ---------------------------------------------------------------- overlay

const overlay = new OverlayController({
  testMode: TEST,
  overlayUrl: (o: PopOutOptions) => `${chosen!.origin}/?view=overlay&session=${encodeURIComponent(o.sessionId)}#token=${encodeURIComponent(chosen!.token)}`,
  displayFor: (b: Rect) => displayInfo(screen.getDisplayMatching(b)),
  anchorDisplay: () => displayInfo(mainWin && !mainWin.isDestroyed() ? screen.getDisplayMatching(mainWin.getBounds()) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())),
  primaryDisplay: () => displayInfo(screen.getPrimaryDisplay()),
  saved: (id) => settings.overlay.byDisplay[id],
  save: (id, v) => {
    settings.overlay.byDisplay[id] = v;
    saveSoon();
  },
  onPopIn: () => showMainWindow(),
  create: ({ bounds, url }) => createOverlayWindow(bounds, url),
});

function overlayBrowserWindow(): BrowserWindow | null {
  const w = overlay.window as unknown as BrowserWindow | null;
  return w && !w.isDestroyed() ? w : null;
}

function createOverlayWindow(bounds: Rect, url: string): OverlayWin {
  const win = new BrowserWindow({
    ...bounds,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    backgroundColor: "#00000000",
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    roundedCorners: true,
    acceptFirstMouse: true,
    title: strings.overlayTitle,
    ...(MAC ? { type: "panel" } : {}),
    webPreferences: secureWebPreferences(preloadPath),
  });
  // above ordinary floating windows; on the Mac also over fullscreen apps
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  lockNavigation(win.webContents);
  win.webContents.on("input-event", (_e, ev) => {
    if (["mouseDown", "mouseUp", "keyDown", "rawKeyDown", "touchStart", "touchEnd", "gestureTap"].includes(ev.type)) {
      inputClock.mark(Date.now());
      lastInputAt = Date.now();
    }
  });
  // end of a move: Windows says so ("moved"); on the Mac "moved" fires all along, so wait for a pause
  if (MAC) {
    let t: NodeJS.Timeout | null = null;
    win.on("move", () => {
      if (t) clearTimeout(t);
      t = setTimeout(() => overlay.moved(), 400);
    });
  } else win.on("moved", () => overlay.moved());
  win.on("closed", () => overlay.closed());
  win.on("show", () => refreshMenus());
  win.on("hide", () => refreshMenus());
  void win.loadURL(url);
  log(`overlay at ${JSON.stringify(bounds)}`);
  return win as unknown as OverlayWin;
}

overlay.onState((s) => {
  for (const wc of seamContents()) wc.send("livepad:state", s);
  refreshMenus();
});

function seamContents(): WebContents[] {
  const out: WebContents[] = [];
  if (mainWin && !mainWin.isDestroyed()) out.push(mainWin.webContents);
  const ow = overlayBrowserWindow();
  if (ow) out.push(ow.webContents);
  return out;
}

/** Shortcut, menu or tray: pop out (the page knows its session and page) or pop in. */
async function togglePop(): Promise<void> {
  if (overlay.window) return overlay.popIn();
  if (!mainWin || mainWin.isDestroyed() || !chosen) return;
  // ask the page; if it has no handler, read the session from the client's state
  mainWin.webContents.send("livepad:command", "popOut");
  await new Promise((r) => setTimeout(r, 600));
  if (overlay.window) return;
  const o = (await mainWin.webContents
    .executeJavaScript(
      "(() => { const s = window.livepad && window.livepad.conn && window.livepad.conn.state; if (!s) return null; const p = (s.pages || []).find((p) => p.id === s.currentPageId); return { sessionId: s.id, pageId: s.currentPageId, aspect: p ? p.aspect : 0.75 }; })()",
    )
    .catch(() => null)) as PopOutOptions | null;
  if (o && o.sessionId) overlay.popOut(o);
}

function captureCommand(): void {
  const ow = overlayBrowserWindow();
  if (!ow || !ow.isVisible()) return;
  inputClock.mark(Date.now());
  ow.webContents.send("livepad:command", "capture");
}

// ---------------------------------------------------------------- capture

async function screenAccess(): Promise<string> {
  if (!MAC) return "granted";
  try {
    return systemPreferences.getMediaAccessStatus("screen");
  } catch {
    return "unknown";
  }
}

async function captureUnder(rect: Rect): Promise<Uint8Array | null> {
  const ow = overlayBrowserWindow();
  if (!ow) return null;
  if (!inputClock.allowed(Date.now())) {
    log("capture refused: no real input in the last second");
    return null;
  }
  const access = await screenAccess();
  if (access !== "granted" && (TEST || access === "denied" || access === "restricted")) {
    log(`capture skipped: screen access ${access}`);
    return null;
  }
  const wb = ow.getBounds();
  const disp = screen.getDisplayMatching(wb);
  const want = { width: Math.round(disp.bounds.width * disp.scaleFactor), height: Math.round(disp.bounds.height * disp.scaleFactor) };
  const mode = settings.overlay.captureMode;
  const opacity = overlay.state().windowOpacity;
  if (mode === "protect") ow.setContentProtection(true);
  else ow.setOpacity(0);
  try {
    await new Promise((r) => setTimeout(r, mode === "protect" ? 80 : 150));
    const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: want });
    const src = sources.find((s) => s.display_id === String(disp.id)) ?? (sources.length === 1 ? sources[0] : undefined);
    if (!src || src.thumbnail.isEmpty()) {
      log(`capture: no frame for display ${disp.id} (${sources.length} sources)`);
      return null;
    }
    const frame = src.thumbnail.getSize();
    const scale = frame.width / disp.bounds.width;
    const c = cropRect(rect, wb, disp.bounds, scale, frame);
    if (c.width < 1 || c.height < 1) return null;
    // the whole frame stays in memory; only the crop leaves this function
    const png = src.thumbnail.crop(c).toPNG();
    log(`capture: ${c.width}x${c.height} px, ${png.length} bytes (${mode})`);
    return new Uint8Array(png);
  } finally {
    if (!ow.isDestroyed()) {
      if (mode === "protect") ow.setContentProtection(false);
      else ow.setOpacity(opacity);
    }
  }
}

// ---------------------------------------------------------------- IPC (the host seam)

type Role = "main" | "overlay";

function roleOf(e: IpcMainEvent | IpcMainInvokeEvent): Role | null {
  const frame = e.senderFrame;
  if (!frame || frame !== e.sender.mainFrame) return null;
  if (!senderAllowed(frame.origin, chosen?.origin ?? null)) return null;
  if (mainWin && !mainWin.isDestroyed() && e.sender === mainWin.webContents) return "main";
  const ow = overlayBrowserWindow();
  if (ow && e.sender === ow.webContents) return "overlay";
  return null;
}

const CAPS = { popOut: true, alwaysOnTop: true, transparent: true, clickThrough: true, windowOpacity: true, captureUnder: true, resize: true };

function registerIpc(): void {
  ipcMain.on("livepad:init", (e) => {
    const role = roleOf(e);
    if (!role) {
      e.returnValue = null;
      return;
    }
    const labels: Record<string, string> = {};
    for (const [k, v] of Object.entries(shortcutLabels)) if (v) labels[k] = acceleratorLabel(v, process.platform);
    e.returnValue = {
      role,
      caps: role === "overlay" ? CAPS : { ...CAPS, captureUnder: false, clickThrough: false, windowOpacity: false, resize: false },
      state: overlay.state(),
      ...(labels.clickThrough ? { clickThroughShortcut: labels.clickThrough } : {}),
      shortcuts: labels,
    };
  });
  const handle = <T>(channel: string, roles: Role[], fn: (role: Role, ...args: unknown[]) => T | Promise<T>, refused: T) => {
    ipcMain.handle(channel, async (e, ...args) => {
      const role = roleOf(e);
      if (!role || !roles.includes(role)) {
        log(`${channel} refused for ${e.senderFrame?.origin ?? "?"} (${role ?? "no role"})`);
        return refused;
      }
      return fn(role, ...args);
    });
  };
  handle(
    "livepad:popOut",
    ["main"],
    (_r, o) => {
      const p = o as PopOutOptions;
      if (!chosen || typeof p?.sessionId !== "string" || !p.sessionId) return false;
      return overlay.popOut({ sessionId: p.sessionId, pageId: String(p.pageId ?? ""), aspect: Number(p.aspect) });
    },
    false,
  );
  handle("livepad:popIn", ["main", "overlay"], () => overlay.popIn(), undefined);
  handle("livepad:setClickThrough", ["overlay"], (_r, on) => overlay.setClickThrough(!!on), undefined);
  handle("livepad:setWindowOpacity", ["overlay"], (_r, v) => overlay.setOpacity(Number(v)), undefined);
  handle(
    "livepad:setSize",
    ["overlay"],
    (_r, o) => {
      const s = o as { width: number; height: number };
      overlay.setSize({ width: Number(s?.width), height: Number(s?.height) });
    },
    undefined,
  );
  handle(
    "livepad:captureUnder",
    ["overlay"],
    async (_r, r) => {
      const q = r as Rect;
      const rect = { x: Number(q?.x), y: Number(q?.y), width: Number(q?.width), height: Number(q?.height) };
      if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return null;
      return captureUnder(rect);
    },
    null,
  );
  ipcMain.on("livepad:handleHover", (e, over) => {
    if (roleOf(e) !== "overlay") return;
    overlay.setHandleHover(!!over);
    if (TEST) log(`handle hover ${!!over}`);
  });

  // the app's own pages (message, connect)
  const localOnly = (e: IpcMainInvokeEvent) => {
    const url = e.senderFrame?.url ?? "";
    return url.startsWith(pathToFileURL(staticDir).href + "/");
  };
  const local = <T>(channel: string, fn: (...args: unknown[]) => T | Promise<T>) =>
    ipcMain.handle(channel, async (e, ...args) => (localOnly(e) ? fn(...args) : null));
  local("app:strings", () => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(strings)) if (typeof v === "string") out[k] = v;
    return out;
  });
  local("app:retry", () => void connect());
  local("app:parseLink", (link) => parsePairLink(String(link)));
  local("app:cancel", () => connectWin?.close());
  local("app:connect", async (host, token) => {
    const h = normalizeHost(String(host));
    const t = String(token).trim();
    if (!h || !t) return { ok: false, error: strings.connectMissing };
    settings.remote = { host: h, token: t };
    saveSettings();
    connectWin?.close();
    await switchServer();
    return { ok: true };
  });
}

// ---------------------------------------------------------------- windows

function lockNavigation(wc: WebContents): void {
  wc.on("will-navigate", (e, url) => {
    if (!navigationAllowed(url, chosen?.origin ?? null)) {
      log(`navigation refused: ${originOf(url) ?? "?"}`);
      e.preventDefault();
    }
  });
  wc.on("will-redirect", (e, url) => {
    if (!navigationAllowed(url, chosen?.origin ?? null)) e.preventDefault();
  });
  wc.setWindowOpenHandler(({ url }) => {
    if (navigationAllowed(url, chosen?.origin ?? null)) {
      return { action: "allow", overrideBrowserWindowOptions: { webPreferences: secureWebPreferences() } };
    }
    log(`new window refused: ${originOf(url) ?? "?"}`);
    return { action: "deny" };
  });
  wc.on("did-create-window", (w) => lockNavigation(w.webContents));
}

function windowBounds(want: { width: number; height: number }): Partial<Rect> {
  // a hidden test window is never on screen, so it keeps its real size
  if (TEST && !HIDDEN) return testBounds(want, screen.getPrimaryDisplay().workArea);
  return want;
}

function showWin(w: BrowserWindow, focus: boolean): void {
  if (HIDDEN) return;
  if (TEST || !focus) w.showInactive();
  else {
    w.show();
    w.focus();
  }
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    ...windowBounds({ width: 1200, height: 820 }),
    minWidth: TEST ? 200 : 480,
    minHeight: TEST ? 200 : 360,
    show: false,
    title: strings.appName,
    backgroundColor: "#ffffff",
    ...(MAC ? {} : { icon: join(trayDir, "tray.png") }),
    webPreferences: secureWebPreferences(preloadPath),
  });
  lockNavigation(win.webContents);
  win.once("ready-to-show", () => showWin(win, true));
  win.on("closed", () => {
    if (mainWin === win) mainWin = null;
    refreshMenus();
  });
  return win;
}

function showMainWindow(): void {
  // macOS sends "activate" (and a second start "second-instance") while the app is still starting;
  // no window can be made before "ready", and whenReady() below makes the first one anyway
  if (!app.isReady()) return;
  if (!mainWin || mainWin.isDestroyed()) {
    mainWin = createMainWindow();
    loadMain();
  } else showWin(mainWin, true);
}

function showMessage(text: string, o: { retry?: boolean; busy?: boolean } = {}): void {
  if (!mainWin || mainWin.isDestroyed()) mainWin = createMainWindow();
  void mainWin.loadFile(join(staticDir, "message.html"), { query: { text, ...(o.retry ? { retry: "1" } : {}), ...(o.busy ? { busy: "1" } : {}) } });
}

function loadMain(): void {
  if (!mainWin || mainWin.isDestroyed()) mainWin = createMainWindow();
  if (!chosen) return showMessage(strings.starting, { busy: true });
  void mainWin.loadURL(`${chosen.origin}/#token=${encodeURIComponent(chosen.token)}`);
}

function openPairWindow(): void {
  if (!chosen?.local) return;
  if (pairWin && !pairWin.isDestroyed()) return showWin(pairWin, true);
  pairWin = new BrowserWindow({
    ...windowBounds({ width: 420, height: 640 }),
    show: false,
    title: strings.pairTitle,
    minimizable: false,
    webPreferences: secureWebPreferences(),
  });
  lockNavigation(pairWin.webContents);
  pairWin.once("ready-to-show", () => pairWin && showWin(pairWin, true));
  pairWin.on("closed", () => (pairWin = null));
  void pairWin.loadURL(`${chosen.origin}/pair`);
}

function openConnectWindow(): void {
  if (connectWin && !connectWin.isDestroyed()) return showWin(connectWin, true);
  connectWin = new BrowserWindow({
    ...windowBounds({ width: 460, height: 380 }),
    show: false,
    title: strings.connectTitle,
    minimizable: false,
    maximizable: false,
    webPreferences: secureWebPreferences(localPreloadPath),
  });
  connectWin.webContents.on("will-navigate", (e) => e.preventDefault());
  connectWin.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  connectWin.once("ready-to-show", () => connectWin && showWin(connectWin, true));
  connectWin.on("closed", () => (connectWin = null));
  void connectWin.loadFile(join(staticDir, "connect.html"));
}

// ---------------------------------------------------------------- menus, tray, shortcuts

function menuState(): MenuState {
  return {
    platform: process.platform,
    serverLocal: !!chosen?.local,
    remote: !!settings.remote,
    poppedOut: !!overlay.window,
    clickThrough: overlay.state().clickThrough,
    overlayHidden: overlay.hidden,
    canPopOut: !!chosen && !!mainWin && !mainWin.isDestroyed(),
    shortcuts: {
      popOut: shortcutLabels.popOut ?? "",
      clickThrough: shortcutLabels.clickThrough ?? "",
      hide: shortcutLabels.hide ?? "",
      capture: shortcutLabels.capture ?? "",
    },
  };
}

const actions: MenuActions = {
  pairPhone: openPairWindow,
  connectOther: openConnectWindow,
  useThisComputer: () => {
    delete settings.remote;
    saveSettings();
    void switchServer();
  },
  togglePop: () => void togglePop(),
  toggleClickThrough: () => {
    inputClock.mark(Date.now());
    overlay.toggleClickThrough();
  },
  toggleHidden: () => {
    overlay.toggleHidden();
    refreshMenus();
  },
  captureUnder: captureCommand,
  showWindow: showMainWindow,
  quit: () => app.quit(),
};

function toElectron(items: MenuItem[]): MenuItemConstructorOptions[] {
  return items.map((i) => {
    const o: MenuItemConstructorOptions = {};
    if (i.label !== undefined) o.label = i.label;
    if (i.type) o.type = i.type;
    if (i.checked !== undefined) o.checked = i.checked;
    if (i.enabled !== undefined) o.enabled = i.enabled;
    if (i.accelerator) o.accelerator = i.accelerator;
    if (i.registerAccelerator !== undefined) o.registerAccelerator = i.registerAccelerator;
    if (i.role) o.role = i.role as MenuItemConstructorOptions["role"];
    if (i.id) o.id = i.id;
    if (i.click) o.click = i.click;
    if (i.submenu) o.submenu = toElectron(i.submenu);
    return o;
  });
}

let menuTimer: NodeJS.Timeout | null = null;
function refreshMenus(): void {
  if (menuTimer) return;
  menuTimer = setTimeout(() => {
    menuTimer = null;
    if (quitting) return;
    const s = menuState();
    Menu.setApplicationMenu(Menu.buildFromTemplate(toElectron(appMenu(s, actions))));
    tray?.setContextMenu(Menu.buildFromTemplate(toElectron(trayMenu(s, actions))));
  }, 30);
}

function createTray(): void {
  // a test instance on the Mac puts nothing in the menu bar
  if (TEST && MAC) return;
  const icon = MAC ? nativeImage.createFromPath(join(trayDir, "trayTemplate.png")) : nativeImage.createFromPath(join(trayDir, "tray.png"));
  if (MAC) icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip(strings.trayTooltip);
  if (!MAC) tray.on("double-click", showMainWindow);
  refreshMenus();
}

function applyShortcuts(): void {
  const enabled = shortcutsEnabled(process.env, process.platform);
  const r = shortcutSet.apply(
    settings.shortcuts,
    {
      popOut: actions.togglePop,
      clickThrough: actions.toggleClickThrough,
      hide: actions.toggleHidden,
      capture: actions.captureUnder,
    },
    enabled,
  );
  shortcutLabels = r.registered;
  if (Object.keys(r.failed).length) log(`shortcuts taken by another app: ${JSON.stringify(r.failed)}`);
  log(enabled ? `shortcuts: ${JSON.stringify(r.registered)}` : "shortcuts: none (test instance)");
  refreshMenus();
}

let settingsWatcher: FSWatcher | null = null;
function watchSettings(): void {
  if (!existsSync(settingsPath)) saveSettings();
  try {
    settingsWatcher = watch(settingsPath, () => {
      setTimeout(() => {
        const text = readFileOrUndef(settingsPath);
        if (text === undefined || text === lastWritten) return;
        const next = loadSettings();
        const shortcutsChanged = JSON.stringify(next.shortcuts) !== JSON.stringify(settings.shortcuts);
        settings = { ...next, overlay: { ...next.overlay, byDisplay: { ...settings.overlay.byDisplay, ...next.overlay.byDisplay } } };
        if (shortcutsChanged) {
          applyShortcuts();
          // the overlay's hints read the shortcuts when it loads
          overlayBrowserWindow()?.webContents.reload();
        }
      }, 200);
    });
  } catch (e) {
    log(`settings not watched: ${(e as Error).message}`);
  }
}

// ---------------------------------------------------------------- the server

async function stopBundled(): Promise<void> {
  const p = serverProc;
  if (!p || serverExited) return;
  await new Promise<void>((done) => {
    const t = setTimeout(done, 4000);
    p.once("exit", () => {
      clearTimeout(t);
      done();
    });
    p.kill();
  });
  serverProc = null;
}

async function startBundled(port: number): Promise<"up" | "exited" | "timeout" | "missing"> {
  const paths = resourcePaths(resourceRoot);
  if (!existsSync(paths.serverMain)) {
    log(`bundled server missing at ${paths.serverMain}`);
    return "missing";
  }
  const env = bundledEnv({ base: process.env, port, dataDir: join(userData, "data"), webDist: paths.webDist, configDir: cfgDir, platform: process.platform });
  serverExited = false;
  log(`starting bundled server ${paths.serverMain} on ${port}`);
  const p = utilityProcess.fork(paths.serverMain, [], { env, stdio: "pipe", serviceName: "LivePad server", cwd: paths.serverDir });
  serverProc = p;
  const write = (d: Buffer) => {
    try {
      appendFileSync(serverLog, d);
    } catch {
      /* ignore */
    }
  };
  p.stdout?.on("data", write);
  p.stderr?.on("data", write);
  p.on("exit", (code) => {
    serverExited = true;
    log(`bundled server exited ${code}`);
    if (!quitting && chosen?.bundled) showMessage(strings.serverStopped(serverLog), { retry: true });
  });
  return waitHealthy(nodeFetch, localOrigin(port), { timeoutMs: 30000, exited: () => serverExited });
}

let connecting = false;
async function connect(): Promise<void> {
  if (connecting) return;
  connecting = true;
  try {
    chosen = null;
    showMessage(strings.starting, { busy: true });
    const port = effectivePort();
    const c = await chooseServer({ ...settings, port }, { fetch: nodeFetch, readFile: readFileOrUndef, configDir: cfgDir });
    log(`server choice: ${c.kind}${"origin" in c ? ` ${c.origin}` : ""}`);
    switch (c.kind) {
      case "remote":
        if (!c.up) return showMessage(strings.remoteDown(c.host), { retry: true });
        chosen = { origin: c.origin, token: c.token, local: false, bundled: false };
        break;
      case "running":
        chosen = { origin: c.origin, token: c.token, local: true, bundled: false };
        break;
      case "noToken":
        return showMessage(strings.noToken(c.path), { retry: true });
      case "foreign":
        return showMessage(strings.portForeign(c.port), { retry: true });
      case "start": {
        if (serverProc && !serverExited) await stopBundled();
        const r = await startBundled(c.port);
        if (r === "missing") return showMessage(strings.bundleMissing(resourcePaths(resourceRoot).serverMain));
        if (r === "exited") {
          // something else may have taken the port meanwhile
          return showMessage(strings.serverStopped(serverLog), { retry: true });
        }
        if (r === "timeout") return showMessage(strings.serverSlow(serverLog), { retry: true });
        const token = readToken(readFileOrUndef, cfgDir);
        if (!token) return showMessage(strings.noToken(join(cfgDir, "token")), { retry: true });
        chosen = { origin: c.origin, token, local: true, bundled: true };
        break;
      }
    }
    log(`using ${chosen!.origin} (${chosen!.bundled ? "bundled" : chosen!.local ? "this computer" : "another computer"})`);
    loadMain();
  } finally {
    connecting = false;
    refreshMenus();
  }
}

async function switchServer(): Promise<void> {
  if (overlay.window) overlay.popIn();
  await stopBundled();
  await connect();
}

// ---------------------------------------------------------------- permissions

function setupSession(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, permission, cb, details) => {
    const origin = originOf(details.requestingUrl);
    const mediaTypes = (details as { mediaTypes?: string[] }).mediaTypes;
    const ok = permissionAllowed(permission, { origin, ...(mediaTypes ? { mediaTypes } : {}) }, chosen?.origin ?? null);
    if (!ok) log(`permission refused: ${permission} for ${origin ?? "?"}`);
    cb(ok);
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) =>
    permissionCheckAllowed(permission, originOf(requestingOrigin), (details as { mediaType?: string }).mediaType, chosen?.origin ?? null),
  );
  ses.setDisplayMediaRequestHandler((_req, cb) => cb({}));
}

// ---------------------------------------------------------------- app events

app.on("second-instance", () => showMainWindow());

app.whenReady().then(async () => {
  log(`LivePad desktop ${app.getVersion()} on ${process.platform} ${process.arch}, electron ${process.versions.electron}${TEST ? ", test instance" : ""}${HIDDEN ? " (hidden)" : ""}`);
  log(`user data ${userData}, config ${cfgDir}, resources ${resourceRoot}`);
  setupSession();
  registerIpc();
  mainWin = createMainWindow();
  refreshMenus();
  createTray();
  applyShortcuts();
  watchSettings();
  await connect();
});

app.on("activate", () => {
  if (!mainWin || mainWin.isDestroyed()) showMainWindow();
});

app.on("window-all-closed", () => {
  // the Mac keeps the app (and its menu-bar item); Windows quits with its last window
  if (!MAC) app.quit();
});

let stopped = false;
app.on("before-quit", (e) => {
  quitting = true;
  if (stopped) return;
  e.preventDefault();
  stopped = true;
  settingsWatcher?.close();
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveSettings();
  }
  void stopBundled().finally(() => app.quit());
});

app.on("will-quit", () => {
  shortcutSet.clear();
  globalShortcut.unregisterAll();
});

// re-exported for the e2e harness (read through the main-process evaluate)
(globalThis as Record<string, unknown>).__livepad = {
  state: () => ({ chosen: chosen ? { origin: chosen.origin, local: chosen.local, bundled: chosen.bundled } : null, overlay: overlay.state(), overHandle: overlay.pointerOverHandle, lastInputAgoMs: Date.now() - lastInputAt, shortcuts: shortcutLabels, settingsPath, serverRunning: !!serverProc && !serverExited }),
  overlay,
  inputClock,
  captureUnder,
  defaults: DEFAULT_SHORTCUTS,
};
