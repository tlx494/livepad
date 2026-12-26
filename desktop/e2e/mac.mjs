// Acceptance on the Mac, test instances only (docs/tasks/round3-d-desktop.md).
//   node e2e/mac.mjs server              hidden windows: running server used, bundled server, foreign port
//   node e2e/mac.mjs overlay [--fixture] overlay over a backdrop of our own (screen lock held by the caller)
//   node e2e/mac.mjs packaged            the packaged .app as a test instance: nothing on the port
//   node e2e/mac.mjs overlay --packaged  the overlay run with the packaged .app instead of the dev build
//   node e2e/mac.mjs daily               the packaged .app against the server already on 7777: uses it, starts none
// Every run: LIVEPAD_TEST=1, own user-data folder under desktop/out/test-profile, muted,
// no focus, no global shortcuts, no Dock icon. Shots go to docs/reports/shots/r3d-*.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  appState,
  checker,
  desktopDir,
  drawStroke,
  health,
  launchApp,
  mainPage,
  portFree,
  repo,
  sessionsIn,
  sleep,
  startBackdrop,
  startServer,
  storedStrokes,
  until,
  windowAlpha,
} from "./lib.mjs";

const mode = process.argv[2] ?? "server";
const fixture = process.argv.includes("--fixture");
const out = join(desktopDir, "out");
const prof = join(out, "test-profile");
const shots = join(repo, "docs", "reports", "shots");
mkdirSync(prof, { recursive: true });
mkdirSync(shots, { recursive: true });
const { results, check, skip } = checker();
const killers = [];
process.on("exit", () =>
  killers.forEach((k) => {
    try {
      k();
    } catch {
      /* already gone */
    }
  }),
);

function fresh(name) {
  const d = join(prof, name);
  rmSync(d, { recursive: true, force: true });
  mkdirSync(d, { recursive: true });
  return d;
}

async function serverChecks() {
  // 1. a server already on 7793: the app uses it and starts none
  {
    const dir = fresh("running");
    const port = 7793;
    if (!(await portFree(port))) throw new Error(`port ${port} is busy before the run`);
    const srv = startServer({ port, dataDir: join(dir, "server-data"), configDir: join(dir, "server-config") });
    killers.push(() => srv.proc.kill());
    await until(() => health(`http://127.0.0.1:${port}`), 15000);
    const app = await launchApp({ port, userData: join(dir, "user"), configDir: join(dir, "server-config") });
    const origin = `http://127.0.0.1:${port}`;
    const page = await mainPage(app, origin);
    const st = await appState(app);
    check("running server: the app uses it", st.chosen?.origin === origin && st.chosen.local && !st.chosen.bundled, JSON.stringify(st.chosen));
    check("running server: the app starts none", st.serverRunning === false);
    check("running server: no shortcuts on the Mac test instance", Object.keys(st.shortcuts).length === 0);
    if (page) {
      const sid = await page.evaluate(() => window.livepad.conn.state.id);
      const n0 = await drawStroke(page);
      await until(() => page.evaluate((n) => window.livepad.conn.state.strokes.length > n, n0), 5000);
      const stored = await until(() => storedStrokes(join(dir, "server-data"), sid).length > 0, 5000);
      check("running server: a stroke drawn in the main window is in the server's session", !!stored, `${storedStrokes(join(dir, "server-data"), sid).length} stored`);
      const caps = await page.evaluate(() => ({ host: !!window.livepadHost, kind: window.livepadHost?.kind, caps: window.livepadHost?.caps, v: window.livepadHost?.v }));
      check("main window gets the host seam", caps.host && caps.kind === "electron" && caps.v === 1 && caps.caps.popOut === true, JSON.stringify(caps));
      const sec = await page.evaluate(() => ({ require: typeof window.require, process: typeof window.process }));
      check("no Node in the page", sec.require === "undefined" && sec.process === "undefined", JSON.stringify(sec));
      // navigation away from the server's origin is refused
      await page.evaluate(() => (location.href = "https://example.com/")).catch(() => {});
      await sleep(400);
      check("navigation to another origin refused", page.url().startsWith(origin), page.url());
      const popup = await page.evaluate(() => !!window.open("https://example.com/"));
      check("new window to another origin refused", popup === false && app.windows().length === 1, `${app.windows().length} windows`);
    } else check("running server: main window shows the client", false);
    await app.close();
    check("running server: still up after the app quits", !!(await health(origin)));
    srv.proc.kill();
    await until(() => portFree(port), 5000);
  }

  // 2. nothing on a free port: the app starts the bundled server
  {
    const dir = fresh("bundled");
    const port = 7811;
    if (!(await portFree(port))) throw new Error(`port ${port} is busy before the run`);
    const t0 = Date.now();
    const app = await launchApp({ port, userData: join(dir, "user"), configDir: join(dir, "config") });
    const origin = `http://127.0.0.1:${port}`;
    const page = await mainPage(app, origin, 40000);
    const h = await health(origin);
    const st = await appState(app);
    check("bundled server: /healthz answers", h?.ok === true, `${JSON.stringify(h)}, ${Date.now() - t0} ms to the client`);
    check("bundled server: the app started it", st.chosen?.bundled === true && st.serverRunning === true);
    if (page) {
      const sid = await page.evaluate(() => window.livepad.conn.state.id);
      await drawStroke(page);
      const dataDir = join(dir, "user", "data");
      const stored = await until(() => storedStrokes(dataDir, sid).length > 0, 5000);
      check("bundled server: a stroke round-trips (stored in the app's data folder)", !!stored, `${sessionsIn(dataDir).length} session(s)`);
    } else check("bundled server: main window shows the client", false);
    const mem = await app.evaluate(({ app }) => app.getAppMetrics().reduce((a, m) => a + (m.memory?.workingSetSize ?? 0), 0));
    console.log(`memory of the app's processes: ${(mem / 1024).toFixed(0)} MB (working set, Electron's count)`);
    await app.close();
    const free = await until(() => portFree(port), 8000);
    check("bundled server: after quit the port is free", !!free);
  }

  // 3. a program that is not LivePad on the port: the window says so
  {
    const dir = fresh("foreign");
    const port = 7812;
    const foreign = createServer((_q, r) => r.end("not livepad")).listen(port, "127.0.0.1");
    await sleep(200);
    const app = await launchApp({ port, userData: join(dir, "user"), configDir: join(dir, "config") });
    const msg = await until(async () => {
      for (const p of app.windows()) {
        if (!p.url().includes("message.html")) continue;
        const t = await p.evaluate(() => document.getElementById("text")?.textContent ?? "").catch(() => "");
        if (t.includes(String(port))) return t;
      }
      return null;
    }, 15000);
    check("foreign program on the port: the window says so", !!msg, msg ?? "no message");
    const st = await appState(app);
    check("foreign program on the port: no server started", st.serverRunning === false && !st.chosen);
    await app.close();
    foreign.close();
  }
}

function compile(src, bin) {
  if (!existsSync(bin)) execFileSync("swiftc", ["-O", "-o", bin, src], { stdio: "inherit" });
  return bin;
}

async function overlayChecks() {
  const dir = fresh(fixture ? "overlay-fixture" : "overlay");
  const port = fixture ? 7813 : 7793;
  const origin = `http://127.0.0.1:${port}`;
  if (!(await portFree(port))) throw new Error(`port ${port} is busy before the run`);
  let srv;
  if (fixture) {
    const { spawn } = await import("node:child_process");
    const p = spawn(process.execPath, [join(desktopDir, "e2e", "fake-server.mjs"), String(port)], { stdio: "ignore" });
    srv = { proc: p };
  } else srv = startServer({ port, dataDir: join(dir, "server-data"), configDir: join(dir, "server-config") });
  killers.push(() => srv.proc.kill());
  await until(() => health(origin), 15000);
  const winlist = compile(join(desktopDir, "e2e", "winlist.swift"), join(out, "winlist"));
  const preflight = spawnSync("swift", ["-e", "import CoreGraphics; print(CGPreflightScreenCaptureAccess())"], { encoding: "utf8" }).stdout.trim();
  console.log(`CGPreflightScreenCaptureAccess: ${preflight}`);

  // the app, main window hidden; the overlay is the only window of it that shows
  const packagedExe = join(out, "mac-arm64", "LivePad.app", "Contents", "MacOS", "LivePad");
  const usePackaged = process.argv.includes("--packaged");
  if (usePackaged && !existsSync(packagedExe)) throw new Error(`no packaged app at ${packagedExe}`);
  const app = await launchApp({ port, userData: join(dir, "user"), configDir: join(dir, "server-config"), ...(usePackaged ? { executablePath: packagedExe } : {}) });
  {
    const pid = app.process().pid;
    killers.push(() => process.kill(pid));
  }
  let main;
  if (fixture) main = await until(() => app.windows().find((p) => p.url().startsWith(origin)), 15000);
  else main = await mainPage(app, origin);
  if (!main) throw new Error("main window did not load");
  const sid = fixture ? "s_fixture" : await main.evaluate(() => window.livepad.conn.state.id);
  const pageId = fixture ? "p_fixture" : await main.evaluate(() => window.livepad.conn.state.currentPageId);
  const aspect = 4 / 3;
  // where the overlay will open: the test bounds for this aspect
  const rect = await app.evaluate(({ screen }) => {
    const w = screen.getPrimaryDisplay().workArea;
    return { x: w.x + w.width - 480, y: w.y + w.height - 360, width: 480, height: 360 };
  });

  // the overlay view's paper tint off, so the window is clear wherever there is no ink
  if (!fixture) await main.evaluate(() => localStorage.setItem("livepad.overlay", JSON.stringify({ tint: 0, showCapture: false })));

  // backdrop first, exactly under the overlay's rectangle
  const tShow = Date.now();
  const bd = startBackdrop(rect, 14000);
  killers.push(() => bd.proc.kill());
  const ready = await until(() => bd.lines.find((l) => l.startsWith("READY")), 8000);
  check("backdrop window up at the overlay's rectangle", !!ready, ready ?? "");

  const [overlayPage, popped] = await Promise.all([app.waitForEvent("window", { timeout: 8000 }), main.evaluate((o) => window.livepadHost.popOut(o), { sessionId: sid, pageId, aspect })]);
  check("pop out opens the overlay", popped === true);
  const second = await main.evaluate((o) => window.livepadHost.popOut(o), { sessionId: sid, pageId, aspect });
  check("no second pop-out while one is open", second === false);
  await overlayPage.waitForLoadState("load");
  await sleep(fixture ? 300 : 1200);
  const ovSeam = await overlayPage.evaluate(() => ({ kind: window.livepadHost?.kind, caps: window.livepadHost?.caps, state: window.livepadHost?.state() }));
  check("overlay gets the host seam with every capability", ovSeam.kind === "electron" && Object.values(ovSeam.caps ?? {}).every(Boolean), JSON.stringify(ovSeam));

  // ink in the overlay, drawn with Playwright's mouse (no input on the Mac's own pointer)
  const cy = 200;
  await overlayPage.mouse.move(120, cy);
  await overlayPage.mouse.down();
  for (let i = 1; i <= 16; i++) await overlayPage.mouse.move(120 + i * 15, cy + Math.sin(i / 2.5) * 30, { steps: 2 });
  await overlayPage.mouse.up();
  await sleep(fixture ? 150 : 500);

  // the window list: floating layer, above the backdrop
  const appPid = app.process().pid;
  const wl = spawnSync(winlist, [String(appPid), String(bd.proc.pid)], { encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  console.log(wl.map((w) => JSON.stringify(w)).join("\n"));
  // the window list's points can differ from Electron's on a scaled display, so match by process and layer
  const ovW = wl.filter((w) => w.pid === appPid).sort((a, b) => b.layer - a.layer)[0];
  const bdW = wl.find((w) => w.pid === bd.proc.pid);
  if (ovW && bdW) console.log(`overlay ${ovW.x},${ovW.y} ${ovW.width}x${ovW.height}; backdrop ${bdW.x},${bdW.y} ${bdW.width}x${bdW.height} (window-list points)`);
  check("window list: overlay on a floating layer above ordinary floating windows", !!ovW && ovW.layer > 3, ovW ? `layer ${ovW.layer}` : "not listed");
  check("window list: overlay above the backdrop", !!ovW && !!bdW && ovW.order < bdW.order && bdW.layer >= 3, ovW && bdW ? `orders ${ovW.order} < ${bdW.order}, backdrop layer ${bdW.layer}` : "");

  // the overlay's own picture: alpha 0 where there is no ink, ink where drawn
  const alpha = await windowAlpha(app, "view=overlay", [
    [30, 330],
    [440, 290],
    [120, cy],
  ]);
  if (alpha) writeFileSync(join(shots, `r3d-mac-overlay-capturepage${fixture ? "-fixture" : ""}.png`), Buffer.from(alpha.png, "base64"));
  check("overlay picture: alpha 0 where there is no ink", alpha && alpha.samples[0].a === 0 && alpha.samples[1].a === 0, JSON.stringify(alpha?.samples));
  check("overlay picture: ink is opaque", alpha && alpha.samples[2].a > 200, JSON.stringify(alpha?.samples?.[2]));

  // a picture of the screen, only of our backdrop's rectangle, only with access already granted
  const locked = spawnSync("swift", ["-e", 'import CoreGraphics; let d = CGSessionCopyCurrentDictionary() as? [String: Any]; print((d?["CGSSessionScreenIsLocked"] as? Int) ?? 0)'], { encoding: "utf8" }).stdout.trim() === "1";
  if (locked) skip("screen picture", "the Mac's screen is locked; screencapture would fail");
  else if (preflight === "true") {
    const r = bdW ? `${bdW.x},${bdW.y},${bdW.width},${bdW.height}` : "";
    const others = bdW ? spawnSync(winlist, ["--others-in-front", String(bd.proc.pid), String(appPid), r], { encoding: "utf8" }).stdout.trim() : "no backdrop";
    const sameRect = ovW && bdW && ovW.x === bdW.x && ovW.y === bdW.y && ovW.width === bdW.width && ovW.height === bdW.height;
    if (others === "0" && sameRect && ovW.order < bdW.order) {
      const f = join(shots, `r3d-mac-overlay-screen${fixture ? "-fixture" : ""}.png`);
      execFileSync("screencapture", ["-x", `-R${r}`, f]);
      check("screen picture of the backdrop's rectangle taken (look at it)", existsSync(f), f);
    } else skip("screen picture", `window list does not confirm only our windows in the rectangle (${others})`);
  } else skip("screen picture", "CGPreflightScreenCaptureAccess is false; no screencapture (it would prompt)");

  // capture under: only with screen access already granted to the test instance
  const access = await app.evaluate(({ systemPreferences }) => systemPreferences.getMediaAccessStatus("screen"));
  // one try only (run 1, 11 Dec): granted, but desktopCapturer gave no screen source; not repeated, so no
  // later macOS consent sheet can appear on the screen. LIVEPAD_MAC_CAPTURE=1 runs it again.
  if (access === "granted" && process.env.LIVEPAD_MAC_CAPTURE === "1") {
    await overlayPage.mouse.click(30, 330);
    const r = await overlayPage.evaluate(async () => {
      const b = await window.livepadHost.captureUnder({ x: 0, y: 0, width: 200, height: 150 });
      return b ? { size: b.size, type: b.type } : null;
    });
    check("capture under returns a PNG of the rect", r && r.type === "image/png" && r.size > 0, JSON.stringify(r));
  } else skip("capture under on the Mac", `screen access "${access}"; not run (see the comment above)`);
  const refused = await overlayPage.evaluate(async () => {
    await new Promise((r) => setTimeout(r, 1100));
    return (await window.livepadHost.captureUnder({ x: 0, y: 0, width: 50, height: 50 })) === null;
  });
  check("capture under refused without a real input in the last second", refused);

  // click-through state and the handle (no real click on the Mac)
  await overlayPage.evaluate(() => window.livepadHost.setClickThrough(true));
  const ct = await overlayPage.evaluate(() => window.livepadHost.state().clickThrough);
  const mainSees = await main.evaluate(() => window.livepadHost.state());
  check("click-through on, and the main window hears the state", ct === true && mainSees.poppedOut && mainSees.clickThrough, JSON.stringify(mainSees));
  await overlayPage.evaluate(() => window.livepadHost.setClickThrough(false));
  await overlayPage.evaluate(() => window.livepadHost.setWindowOpacity(0.6));
  const op = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((b) => b.webContents.getURL().includes("view=overlay"))?.getOpacity());
  check("window opacity set by the page", Math.abs(op - 0.6) < 0.01, String(op));
  await overlayPage.evaluate(() => window.livepadHost.setSize({ width: 300, height: 100 }));
  const sz = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((b) => b.webContents.getURL().includes("view=overlay"))?.getBounds());
  check("setSize keeps the page's shape", sz && Math.abs(sz.width / sz.height - aspect) < 0.02 && sz.width <= 480, JSON.stringify(sz));

  // pop in: the overlay goes, the ink is on the page in the main window
  const strokesBefore = fixture ? 0 : await main.evaluate(() => window.livepad.conn.state.strokes.length);
  await overlayPage.evaluate(() => window.livepadHost.popIn()).catch(() => {});
  const gone = await until(async () => !(await appState(app)).overlay.poppedOut, 5000);
  const tHidden = Date.now();
  check("pop in: the overlay is gone", !!gone && app.windows().length === 1, `${app.windows().length} window(s)`);
  if (!fixture) {
    check("pop in: the ink drawn in the overlay is on the page in the main window", strokesBefore >= 1, `${strokesBefore} stroke(s)`);
  } else skip("ink after pop in", "fixture page keeps its ink locally; rerun with builder W's view");
  bd.proc.kill();
  await app.close();
  console.log(`windows on screen for ${((tHidden - tShow) / 1000).toFixed(1)} s`);
  srv.proc.kill();
}

/** LivePad servers running on this Mac (process list), for "starts none". */
function liveServers() {
  const ps = spawnSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).stdout;
  return ps.split("\n").filter((l) => /server\/dist\/main\.js|Resources\/server\/.*main\.js/.test(l) && !/ps -axo/.test(l)).map((l) => l.trim());
}

/**
 * The packaged app as a test instance against the server already running on 7777
 * (a LaunchAgent, the token from ~/.config/livepad): it uses that server and
 * starts none. Main window hidden; nothing is drawn (its sessions stay untouched).
 */
async function dailyChecks() {
  const exe = join(out, "mac-arm64", "LivePad.app", "Contents", "MacOS", "LivePad");
  if (!existsSync(exe)) throw new Error(`no packaged app at ${exe}`);
  const origin = "http://127.0.0.1:7777";
  const h0 = await health(origin);
  if (!h0?.ok) throw new Error("no LivePad server on 7777");
  const before = liveServers();
  const dir = fresh("daily");
  // a test instance keeps its config under its user data; point it at the real token folder, as the installed app uses
  const app = await launchApp({ port: 7777, userData: join(dir, "user"), configDir: join(homedir(), ".config", "livepad"), executablePath: exe });
  {
    const pid = app.process().pid;
    killers.push(() => process.kill(pid));
  }
  const page = await mainPage(app, origin, 20000);
  const st = await appState(app);
  check("7777: the packaged app uses the running server", st.chosen?.origin === origin && st.chosen.local && !st.chosen.bundled, JSON.stringify(st.chosen));
  check("7777: the app starts no server of its own", st.serverRunning === false);
  check("7777: the main window shows the client, joined", !!page, page ? page.url().replace(/#.*/, "#<token>") : "no page");
  const during = liveServers();
  check("7777: one LivePad server in the process list before and while the app runs", before.length === 1 && during.length === 1, `before ${before.length}, during ${during.length}`);
  await app.close();
  const after = liveServers();
  const h1 = await health(origin);
  check("7777: the server is still up after the app quits, still one", h1?.ok === true && after.length === 1, `after ${after.length}`);
}

async function packagedChecks() {
  const exe = join(out, "mac-arm64", "LivePad.app", "Contents", "MacOS", "LivePad");
  if (!existsSync(exe)) throw new Error(`no packaged app at ${exe}`);
  const dir = fresh("packaged");
  const port = 7814;
  if (!(await portFree(port))) throw new Error(`port ${port} is busy`);
  const app = await launchApp({ port, userData: join(dir, "user"), configDir: join(dir, "config"), executablePath: exe });
  const origin = `http://127.0.0.1:${port}`;
  const page = await mainPage(app, origin, 40000);
  const h = await health(origin);
  check("packaged app: bundled server's /healthz answers", h?.ok === true, JSON.stringify(h));
  const st = await appState(app);
  check("packaged app: server runs from the app's resources", st.chosen?.bundled === true);
  if (page) {
    const sid = await page.evaluate(() => window.livepad.conn.state.id);
    await drawStroke(page);
    const stored = await until(() => storedStrokes(join(dir, "user", "data"), sid).length > 0, 5000);
    check("packaged app: a stroke round-trips", !!stored);
  } else check("packaged app: main window shows the client", false);
  const mem = await app.evaluate(({ app }) => app.getAppMetrics().reduce((a, m) => a + (m.memory?.workingSetSize ?? 0), 0));
  console.log(`packaged app memory (all processes, working set): ${(mem / 1024).toFixed(0)} MB`);
  await app.close();
  check("packaged app: after quit the port is free", !!(await until(() => portFree(port), 8000)));
}

try {
  if (mode === "server") await serverChecks();
  else if (mode === "overlay") await overlayChecks();
  else if (mode === "packaged") await packagedChecks();
  else if (mode === "daily") await dailyChecks();
  else throw new Error(`unknown mode ${mode}`);
} catch (e) {
  check(`run ${mode} finished`, false, e.stack ?? String(e));
}
const failed = results.filter((r) => r.ok === false).length;
console.log(`\n${results.filter((r) => r.ok).length} passed, ${failed} failed, ${results.filter((r) => r.ok === null).length} skipped`);
process.exit(failed ? 1 : 0);
