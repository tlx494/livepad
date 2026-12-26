// Acceptance on the Mac, test instances only (docs/desktop-light.md).
//   node e2e/mac.mjs focus    --exe <LivePad>            hidden windows: no application becomes active, from launch to quit. Run it FIRST
//                                                        on every new build, with nobody at the Mac
//   node e2e/mac.mjs server   --exe <LivePad>            hidden windows: running server, own server, none, foreign port
//   node e2e/mac.mjs packaged --exe <...app/Contents/MacOS/LivePad> [--no-pack]   the same with what is inside the app
//   node e2e/mac.mjs overlay  --exe <LivePad>            SHOWN, at most 14 s: the caller holds the `screen` and `heavy` locks
//   node e2e/mac.mjs film     --exe <LivePad>            SHOWN, at most 14 s: the way out and back as PNG frames in out/film
//   node e2e/mac.mjs look     --exe <LivePad> --over light|dark   SHOWN, at most 14 s: the pop out, its menu and its edge over our own
//                                                        backdrop, in out/look. Both only while nothing but our windows is in the rectangle
//   node e2e/mac.mjs memory   --exe <LivePad>            SHOWN, about 40 s in all: footprint with both windows up
// The app must be built with the feature e2e. Every run: own folders under out/test-profile, web storage
// in memory, no focus, no shortcuts, no Dock icon, no menu-bar item. Only pixel colours are read from the
// screen, only from our own rectangle; only film and look write pictures of it.
import { execFileSync, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { lastOutput, checker, fresh, health, joined, launchApp, lightDir, portFree, reaper, repo, sessionsIn, sleep, startBackdrop, startServer, storedStrokes, stroke, until } from "./lib.mjs";

const mode = process.argv[2] ?? "server";
const arg = (k) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : null);
const exe = resolve(arg("--exe") ?? join(lightDir, "src-tauri", "target", "debug", "LivePad"));
const noPack = process.argv.includes("--no-pack");
const { results, check, skip } = checker();
const kill = reaper(["overlay", "film", "look"].includes(mode) ? 60000 : mode === "memory" ? 90000 : 180000);
// another project on this Mac sometimes holds 7841 or 7842: LIVEPAD_E2E_PORT moves the stub server
const PORTS = { running: Number(process.env.LIVEPAD_E2E_PORT ?? 7841), own: 7845, none: 7843, foreign: 7844 };
const OTHER = "https://example.invalid/";

async function ownServer(dir, port = PORTS.running) {
  if (!(await portFree(port))) throw new Error(`port ${port} is busy before the run`);
  const srv = startServer({ port, dataDir: join(dir, "server-data"), configDir: join(dir, "config") });
  kill.add(srv.proc.pid);
  if (!(await until(() => health(`http://127.0.0.1:${port}`), 15000))) throw new Error(`the stub server did not start:\n${srv.log()}`);
  return { ...srv, dataDir: join(dir, "server-data"), origin: `http://127.0.0.1:${port}` };
}

async function launch(o) {
  const app = await launchApp({ exe, ...o });
  kill.add(app.pid);
  return app;
}

// ------------------------------------------------------------ focus

async function focus() {
  const dir = fresh("focus");
  await ownServer(dir);
  const eyes = await startBackdrop(join(lightDir, "out", "bin", "backdrop"), 60000, { hidden: true });
  kill.add(eyes.proc.pid);
  const front = (await eyes.ask("front")).front;
  // also true behind a locked screen: the policy the system goes by, from the process's first moment
  const policies = new Set();
  let watching = true;
  const watch = async (pid) => {
    while (watching) {
      policies.add((await eyes.ask(`policy ${pid}`)).policy);
      await sleep(5);
    }
  };
  let watched;
  const app = await launch({ port: PORTS.running, userData: join(dir, "user"), configDir: join(dir, "config"), onStart: (pid) => (watched = watch(pid)) });
  const sid = await joined(app);
  const pageId = await app.eval("main", "return window.livepad.conn.state.currentPageId");
  await app.eval("main", (x) => window.livepadHost.popOut(x), { sessionId: sid, pageId, aspect: 4 / 3 });
  await joined(app, "overlay");
  await sleep(1500);
  const during = { front: (await eyes.ask("front")).front, active: (await eyes.ask(`active ${app.pid}`)).active };
  watching = false;
  await watched;
  await app.quit();
  await sleep(500);
  const { activated } = await eyes.ask("activated");
  eyes.stop();
  check("the system may never make this process the active app", policies.has(2) && [...policies].every((v) => v === 2 || v === -1), `policies seen: ${[...policies].join(", ")}`);
  if (eyes.ready.locked) skip("no application became active", "the Mac's screen is locked: nothing could have");
  else check("no application became active from launch to quit", sid && activated.length === 0 && during.front === front && !during.active, JSON.stringify({ front, during, activated, app: app.pid }));
}

// ------------------------------------------------------------ a server is running

/** A picture as the Finder gives one, and as a browser gives one from a page. */
const dropSources = () => ({ "a file from the Finder": { file: join(repo, "docs", "reports", "shots", "r5w-popout-420.png") }, "a picture from a browser": { url: PICTURE } });
const PICTURE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC";

async function dropIn(app, label, what, source, sid, pageId) {
  const images = () => app.eval(label, (p) => ((window.livepad ?? window.livepadOverlay).conn.state.images ?? []).filter((x) => x.pageId === p), pageId);
  const before = await images();
  const at = await app.eval(label, () => {
    const c = (window.livepad?.app?.canvas ?? window.livepadOverlay.view.canvas).place();
    return { x: Math.round(c.x + c.width * 0.6), y: Math.round(c.y + c.height * 0.5) };
  });
  const step = (s, o = {}) => app.call("drop", { window: label, step: s, ...at, ...source, ...o });
  await step("enter");
  await sleep(150);
  await step("move");
  await sleep(150);
  const ready = await step("move");
  const let_go = await step("drop");
  const after = await until(async () => {
    const i = await images();
    return i.length === before.length + 1 ? i : null;
  }, 6000);
  const i = after?.find((x) => !before.some((y) => y.id === x.id));
  check(`drop: ${what} on ${label} lands on the page where it was let go`, !!i && Math.abs(i.x - 600) < 12, JSON.stringify({ ready, let_go, picture: i && { x: i.x, y: i.y, w: i.w, h: i.h } }));
}

async function runningServer() {
  const dir = fresh("running");
  const srv = await ownServer(dir);
  const app = await launch({ port: PORTS.running, userData: join(dir, "user"), configDir: join(dir, "config") });
  const sid = await joined(app);
  const ms = Date.now() - app.started;
  const st = await app.state();
  check("running server: the app uses it and starts none", st.chosen?.origin === srv.origin && st.chosen.local && !st.chosen.bundled && st.serverPid === null, JSON.stringify(st.chosen));
  check("running server: the client is joined", !!sid, `${ms} ms after the start, window hidden`);
  check("running server: no shortcuts in a Mac test instance", Object.keys(st.shortcuts).length === 0);
  const err = await stroke(app, "main");
  const stored = await until(() => storedStrokes(srv.dataDir, sid).length > 0, 5000);
  check("running server: a stroke drawn in the hidden main window is in its events.jsonl", !err && stored, err ?? `${storedStrokes(srv.dataDir, sid).length} stored`);
  const seam = await app.eval("main", () => ({ kind: window.livepadHost?.kind, v: window.livepadHost?.v, role: window.livepadHost?.role, caps: window.livepadHost?.caps }));
  const c = seam.caps ?? {};
  check("main window: the host seam with the main window's capabilities", seam.kind === "desktop" && seam.v === 1 && seam.role === "main" && c.popOut && !c.captureUnder && !c.clickThrough, JSON.stringify(seam));
  const asked = await app.eval("main", () => window.__TAURI_INTERNALS__.invoke("app_strings").then(() => "answered", (e) => String(e)));
  check("main window: the app's own commands are refused to the server's page", asked !== "answered", asked.slice(0, 80));
  const own = await app.eval("main", () => window.__TAURI_INTERNALS__.invoke("seam_opacity", { v: 0.5 }));
  check("main window: an overlay command does nothing from here", own === null && (await app.state()).overlay.windowOpacity === 1, JSON.stringify(own));
  await app.eval("main", (u) => void setTimeout(() => (location.href = u), 0), OTHER);
  await sleep(500);
  const at = (await app.windows()).find((w) => w.label === "main");
  check("navigation to another origin refused", at.origin === srv.origin && (await joined(app)) === sid, at.origin);
  const popup = await app.eval("main", (u) => window.open(u) === null, OTHER);
  check("a new window to another origin refused", popup && (await app.windows()).length === 1);
  await app.eval("main", () => void setTimeout(() => (location.href = "tauri://localhost/connect.html"), 0));
  await sleep(400);
  check("the server's page cannot go to the app's own pages", (await app.windows())[0].origin === srv.origin);
  await app.eval("main", () => void setTimeout(() => location.reload(), 0));
  await sleep(300);
  check("after a reload the seam is there again", (await joined(app)) === sid && (await app.eval("main", "return window.livepadHost.state().poppedOut")) === false);
  // the overlay's window exists in a hidden instance too, only never on the screen
  const pageId = await app.eval("main", "return window.livepad.conn.state.currentPageId");
  const pop = (o) => app.eval("main", (x) => window.livepadHost.popOut(x), o);
  check("hidden: pop out opens the overlay's page", (await pop({ sessionId: sid, pageId, aspect: 4 / 3 })) === true && (await joined(app, "overlay")) === sid);
  check("hidden: no second pop-out", (await pop({ sessionId: sid, pageId, aspect: 4 / 3 })) === false);
  const t0 = Date.now();
  const none = await app.eval("overlay", "return await window.livepadHost.captureUnder({x:0,y:0,width:100,height:80})");
  check("hidden: capture without a real input is refused at once", none === null && Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
  const wait = async (want) => !!(await until(async () => (await app.call("trip")).stage === null && (await app.state()).overlay.poppedOut === want, 6000, 20));
  check("hidden: it has landed and the overlay is there", await wait(true));
  const edge = await app.call("edge");
  check("hidden: the edge is glass the size of the window, solid under the page", /Glass|VisualEffect/.test(edge?.class ?? "") && !edge.ring && edge.size[0] === (await app.windows()).find((w) => w.label === "overlay").bounds.width, JSON.stringify(edge));
  check("hidden: the page has its edge", (await app.eval("overlay", "const r=document.querySelector('.lp-ov-sheet').getBoundingClientRect(); return [r.x,r.y,innerWidth-r.right,innerHeight-r.bottom]")).every((v) => v === 12));
  await app.eval("overlay", "await window.livepadHost.setWindowOpacity(0.5)");
  check("hidden: see-through leaves glass only round the page", !!(await until(async () => (await app.call("edge")).ring, 2000, 30)));
  await app.eval("overlay", "await window.livepadHost.setWindowOpacity(1)");
  // the way back, turned round, and back again; a line drawn just before and one still under the hand
  await app.call("trip", { slow: 3 });
  const n0 = storedStrokes(srv.dataDir, sid).length;
  await stroke(app, "overlay", { y: 0.4 });
  await app.eval("overlay", () => {
    const c = document.getElementById("canvas");
    const r = c.getBoundingClientRect();
    for (const [t, f] of [["pointerdown", 0.3], ["pointermove", 0.4], ["pointermove", 0.5], ["pointermove", 0.6]]) c.dispatchEvent(new PointerEvent(t, { pointerId: 1, pointerType: "mouse", isPrimary: true, button: t === "pointerdown" ? 0 : -1, buttons: 1, clientX: r.left + r.width * f, clientY: r.top + r.height * 0.6, pressure: 0.5, bubbles: true }));
  });
  await app.call("togglePop");
  const flying = await until(async () => ((await app.call("trip")).stage === "Flying" ? app.call("trip") : null), 2000, 10);
  check("hidden: the way back ends on the page's place in the main window", flying?.way === "In" && (await app.eval("main", (m) => {
    const r = window.livepad.app.canvas.place();
    return Math.abs(r.width - m.width) < 1 && Math.abs(r.height - m.height) < 1;
  }, flying.main)), JSON.stringify(flying));
  await app.call("togglePop");
  const back = await app.call("trip");
  check("hidden: pressed again it turns round", back.way === "Out", JSON.stringify(back));
  check("hidden: and is popped out again", await wait(true));
  check("hidden: both lines are kept, the unfinished one too", !!(await until(() => storedStrokes(srv.dataDir, sid).length === n0 + 2, 3000)), `${storedStrokes(srv.dataDir, sid).length - n0} of 2`);
  await app.call("togglePop");
  await app.call("trip", { slow: 1 });
  check("hidden: home", await wait(false));
  check("hidden: pop out again", (await pop({ sessionId: sid, pageId, aspect: 4 / 3 })) === true && (await wait(true)));
  await app.call("popIn");
  await until(async () => !(await app.state()).overlay.poppedOut, 4000, 5);
  check("hidden: pop in and straight out again", (await pop({ sessionId: sid, pageId, aspect: 4 / 3 })) === true && !!(await until(async () => (await app.state()).overlay.poppedOut, 5000)) && (await joined(app, "overlay")) === sid);
  await wait(true);
  for (const label of ["main", "overlay"]) {
    if (label === "main") {
      await app.call("popIn");
      await wait(false);
    } else {
      await pop({ sessionId: sid, pageId, aspect: 4 / 3 });
      await wait(true);
      await joined(app, "overlay");
    }
    for (const [what, source] of Object.entries(dropSources())) await dropIn(app, label, what, source, sid, pageId);
  }
  check("quits", await app.quit());
  check("running server: still up after the app quits", !!(await health(srv.origin)));
  check("the log holds no token", !/token=/.test(app.log()), app.log().split("\n").length + " lines");
  srv.proc.kill();
  await until(() => portFree(PORTS.running), 5000);
}

// ------------------------------------------------------------ nothing runs, the app has a server

async function frameHasInk(app, origin, sid, pageId) {
  const r = await fetch(`${origin}/api/local/sessions/${sid}/pages/${pageId}/frame?w=800&h=600&format=png`, { headers: { "X-LivePad-Local": "1" } });
  if (!r.ok) return { status: r.status };
  const b64 = Buffer.from(await r.arrayBuffer()).toString("base64");
  return app.eval(
    "main",
    async (s) => {
      const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(s), (c) => c.charCodeAt(0))], { type: "image/png" }));
      const c = document.createElement("canvas");
      [c.width, c.height] = [bmp.width, bmp.height];
      const g = c.getContext("2d");
      g.drawImage(bmp, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let dark = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 300 && d[i + 3] > 200) dark++;
      return { status: 200, w: bmp.width, h: bmp.height, dark };
    },
    b64,
  );
}

async function startsItsOwn(env) {
  const dir = fresh("own");
  const port = PORTS.own;
  const origin = `http://127.0.0.1:${port}`;
  if (!(await portFree(port))) throw new Error(`port ${port} is busy before the run`);
  const start = () => launch({ port, userData: join(dir, "user"), configDir: join(dir, "config"), env });
  const app = await start();
  const up = await until(() => health(origin), 30000, 50);
  const ms = Date.now() - app.started;
  const sid = await joined(app, "main", 30000);
  const st = await app.state();
  check("own server: the app starts it, /healthz answers", up?.ok && st.chosen?.bundled === true && st.serverPid > 0, `${ms} ms after the start`);
  await stroke(app, "main");
  const data = join(dir, "user", "data");
  check("own server: a stroke round-trips into the app's data folder", sid && (await until(() => storedStrokes(data, sid).length > 0, 5000)), `${sessionsIn(data).length} session(s)`);
  const pageId = await app.eval("main", "return window.livepad.conn.state.currentPageId");
  const f = await frameHasInk(app, origin, sid, pageId);
  check("own server: the rendered frame shows the stroke (the native canvas loads)", f.status === 200 && f.dark > 20, JSON.stringify(f));
  check("own server: quits", await app.quit());
  check("own server: the port is free after quit", await until(() => portFree(port), 5000));

  const again = await start();
  await until(() => health(origin), 30000, 50);
  await joined(again);
  process.kill(again.pid, "SIGKILL");
  const t0 = Date.now();
  check("own server: ends by itself within 3 s of the shell being killed", await until(() => portFree(port), 3000, 50), `${Date.now() - t0} ms`);

  const third = await start();
  const server = await until(async () => ((await joined(third, "main", 200)) ? (await third.state()).serverPid : null), 30000);
  process.kill(server, "SIGKILL");
  const said = await until(async () => (await third.state()).message, 5000);
  check("own server: when it dies the window says so", /stopped/.test(said ?? ""), said ?? "no message");
  await third.quit();
}

// ------------------------------------------------------------ nothing to use

const words = (app) => until(() => app.eval("main", "return document.getElementById('text')?.textContent || null").catch(() => null), 10000);

async function noServer(env) {
  const dir = fresh("none");
  const app = await launch({ port: PORTS.none, userData: join(dir, "user"), configDir: join(dir, "config"), env });
  await until(async () => !(await app.state()).searching, 10000);
  await sleep(300);
  const text = await words(app);
  const buttons = await until(() => app.eval("main", "const b=[...document.querySelectorAll('button')].filter((b)=>!b.hidden).map((b)=>b.textContent); return b.length===2&&b.every(Boolean)?b:null"), 4000);
  check("no server and none inside: the window says so and offers both ways on", /is not running/.test(text ?? "") && !!buttons, `${text} ${JSON.stringify(buttons)}`);
  check("no server and none inside: nothing is started", (await app.state()).serverPid === null && (await portFree(PORTS.none)));
  const srv = await ownServer(dir, PORTS.none);
  await app.eval("main", "document.getElementById('retry').click()");
  check("Try again finds a server started meanwhile", !!(await joined(app)));
  await app.quit();
  srv.proc.kill();
  await until(() => portFree(PORTS.none), 5000);
}

async function foreignProgram(env) {
  const dir = fresh("foreign");
  const other = createServer((_q, r) => r.end("not livepad")).listen(PORTS.foreign, "127.0.0.1");
  await sleep(200);
  const app = await launch({ port: PORTS.foreign, userData: join(dir, "user"), configDir: join(dir, "config"), env });
  await until(async () => !(await app.state()).searching, 10000);
  await sleep(300);
  const text = await words(app);
  check("another program on the port: the window says so", text?.includes(`Port ${PORTS.foreign} is in use`), text ?? "no text");
  check("another program on the port: nothing is started", (await app.state()).serverPid === null);
  await app.call("menu", { id: "connect" });
  const opened = await until(() => app.eval("connect", "return document.getElementById('go')?.textContent || null").catch(() => null), 5000);
  const bad = await app.eval("connect", "const l=document.getElementById('link'); l.value='nonsense'; l.dispatchEvent(new Event('input')); await new Promise((r)=>setTimeout(r,400)); return document.getElementById('err').textContent");
  const good = await app.eval("connect", `const l=document.getElementById('link'); l.value='livepad://pair?host=127.0.0.1%3A${PORTS.running}&token=abc'; l.dispatchEvent(new Event('input')); await new Promise((r)=>setTimeout(r,400)); return [document.getElementById('host').value, document.getElementById('token').value]`);
  check("the connect window reads a pairing link and refuses nonsense", opened && bad && good[0] === `127.0.0.1:${PORTS.running}` && good[1] === "abc", JSON.stringify({ opened, bad, good }));
  // the chosen address is another origin: the main window is made again for it
  const srv = await ownServer(fresh("foreign-remote"));
  const token = spawnSync("cat", [join(lightDir, "out", "test-profile", "foreign-remote", "config", "token")], { encoding: "utf8" }).stdout.trim();
  await app.eval("connect", (h, t) => void window.livepadApp.connect(h, t), `127.0.0.1:${PORTS.running}`, token);
  const sid = await joined(app);
  const st = await app.state();
  check("connect to another computer: the client from there, with the seam, not called this computer", !!sid && st.chosen?.origin === srv.origin && !st.chosen.local && (await app.eval("main", "return window.livepadHost?.kind")) === "desktop", JSON.stringify(st.chosen));
  check("the connect window has closed", (await app.windows()).length === 1);
  await app.quit();
  srv.proc.kill();
  other.close();
}

// ------------------------------------------------------------ shown: the overlay over a backdrop

const near = (a, c, d = 40) => Array.isArray(a) && a.every((v, i) => Math.abs(v - c[i]) < d);
const GREEN = [0, 255, 0];
const ORANGE = [255, 153, 0];

async function overlayShown() {
  const bin = join(lightDir, "out", "bin", "backdrop");
  const dir = fresh("overlay");
  const srv = await ownServer(dir);
  const eyes = await startBackdrop(bin, 60000, { hidden: true });
  kill.add(eyes.proc.pid);
  const front = (await eyes.ask("front")).front;

  const t0 = Date.now();
  const hard = setTimeout(() => {
    check("the windows were gone within 14 s", false);
    process.exit(3);
  }, 14000);
  const bd = await startBackdrop(bin, 13500);
  kill.add(bd.proc.pid);
  const app = await launch({ port: PORTS.running, userData: join(dir, "user"), configDir: join(dir, "config"), hidden: false });
  const sid = await joined(app);
  const onScreen = await until(async () => (await app.windows()).find((w) => w.label === "main")?.visible, 3000, 20);
  check("main window shown with the client", !!sid && onScreen, `${Date.now() - app.started} ms after the start`);
  const pageId = await app.eval("main", "return window.livepad.conn.state.currentPageId");
  await app.eval("main", "localStorage.setItem('livepad.overlay', JSON.stringify({v:2,tint:0,showCapture:false}))");
  const o = { sessionId: sid, pageId, aspect: 4 / 3 };
  const pop = () => app.eval("main", (x) => window.livepadHost.popOut(x), o);
  check("pop out opens the overlay", (await pop()) === true);
  check("a second pop-out is refused", (await pop()) === false);
  await joined(app, "overlay");
  const seam = await app.eval("overlay", "return {kind:livepadHost.kind,role:livepadHost.role,caps:livepadHost.caps,state:livepadHost.state()}");
  check("overlay: the seam with every capability", seam.role === "overlay" && Object.values(seam.caps).every(Boolean) && seam.state.poppedOut, JSON.stringify(seam));
  await stroke(app, "overlay", { y: 0.75, x0: 0.2, x1: 0.8 });
  await sleep(350);

  const wl = (await bd.ask(`list ${app.pid}`)).windows;
  const ov = wl.find((w) => w.pid === app.pid && w.layer === 1000);
  const b = wl.find((w) => w.pid === bd.proc.pid);
  check("window list: the overlay on layer 1000, above the backdrop", ov && b && ov.order < b.order, JSON.stringify({ overlay: ov, backdrop: b }));
  const others = (await bd.ask(`others ${app.pid}`)).others;
  // what the system holds for the two windows: right behind a locked screen too, but not a look at pixels
  const [so, sm] = [await app.call("seeThrough"), await app.call("seeThrough", { window: "main" })];
  check("window and page without a background in the overlay, with one in the main window", so.opaque === false && so.backgroundAlpha === 0 && so.pageBackground === false && sm.opaque === true && sm.pageBackground === true, JSON.stringify({ overlay: so, main: sm }));
  // our two windows as the window server puts them together: right behind a locked screen too
  const ours = async (x, y) => (await bd.ask(`together ${x} ${y} ${ov?.num} ${b?.num}`)).rgb;
  if (bd.ready.access && !bd.ready.locked) {
    const [a, c, ink, under] = [await ours(60, 120), await ours(400, 330), await ours(240, 270), (await bd.ask(`together 240 270 ${b?.num}`)).rgb];
    check("pixels, our two windows together: the backdrop's colours at empty points", near(a, GREEN) && near(c, ORANGE), JSON.stringify([a, c]));
    check("pixels, our two windows together: the ink on the stroke, the backdrop under it", Array.isArray(ink) && Array.isArray(under) && near(under, ORANGE) && !near(ink, under, 60), JSON.stringify({ ink, under }));
  } else skip("pixels, our two windows together", bd.ready.locked ? "the screen is locked, every window reads as black" : "no screen recording access");
  const clear = bd.ready.access && others === 0 && !bd.ready.locked;
  if (clear) {
    const [a, c] = [(await bd.ask("sample 60 120")).rgb, (await bd.ask("sample 400 330")).rgb];
    check("pixels on the screen itself: the backdrop's colours at empty points", near(a, GREEN) && near(c, ORANGE), JSON.stringify([a, c]));
  } else skip("pixels on the screen itself", bd.ready.locked ? "the screen is locked" : `${others} other window(s) over our rectangle`);
  const f = (await bd.ask("front")).front;
  const active = (await bd.ask(`active ${app.pid}`)).active;
  const key = await app.call("key");
  check("the front app is unchanged, LivePad not active, the panel not key", f === front && !active && key === false, `${f}, active ${active}, key ${key}`);

  // capture
  const cap = `const t0=performance.now(); const b=await window.livepadHost.captureUnder({x:0,y:60,width:480,height:300}); const ms=Math.round(performance.now()-t0); if(!b) return {ms};
    const m=await createImageBitmap(b); const c=document.createElement('canvas'); [c.width,c.height]=[m.width,m.height]; const g=c.getContext('2d'); g.drawImage(m,0,0); const s=m.width/480;
    const at=(x,y)=>[...g.getImageData(Math.round(x*s),Math.round((y-60)*s),1,1).data].slice(0,3);
    return {ms,type:b.type,size:b.size,w:m.width,h:m.height,px:[at(60,120),at(400,330),at(240,270)]}`;
  const refused = await app.eval("overlay", cap);
  check("capture refused without a real input", !refused.type && refused.ms < 1000, `${refused.ms} ms`);
  // the menu item is one of the three ways the clock is marked; the page's own capture then runs too
  await app.call("menu", { id: "clickThrough" });
  await app.call("menu", { id: "clickThrough" });
  const got = await app.eval("overlay", cap);
  const times = [got.ms];
  for (let i = 0; i < 2; i++) {
    await app.call("menu", { id: "clickThrough" });
    await app.call("menu", { id: "clickThrough" });
    times.push((await app.eval("overlay", cap)).ms);
  }
  if (clear) {
    check("capture: a PNG of the rectangle at the display's scale", got.type === "image/png" && got.w === 480 * bd.ready.scale && got.h === 300 * bd.ready.scale, JSON.stringify(got));
    check("capture: the backdrop's colours, without the overlay's ink", got.px && near(got.px[0], GREEN) && near(got.px[1], ORANGE) && !near(got.px[2], [0, 0, 0], 60), JSON.stringify(got.px));
    check("capture: within a second, three times", times.every((ms) => ms < 1000), `${times.join(", ")} ms`);
  } else {
    skip("capture: the picture", bd.ready.locked ? "the screen is locked" : "no access, or another window over our rectangle");
    check("capture: an answer within a second all the same, three times", times.every((ms) => ms < 1000), `${times.join(", ")} ms, ${got.type ?? "no picture"}`);
  }

  // click-through, the handle
  await app.eval("overlay", "await window.livepadHost.setClickThrough(true)");
  const heard = await until(() => app.eval("main", "const s=window.livepadHost.state(); return s.clickThrough&&s.poppedOut"), 2000, 30);
  check("click-through on: the main window hears it", heard);
  await sleep(120);
  const h = await app.eval("overlay", "const e=document.querySelector('[data-lp-clickable]:not([hidden])'); if(!e) return null; const r=e.getBoundingClientRect(); return r.width?{x:r.x+r.width/2,y:r.y+r.height/2}:null");
  if (h) {
    const on = await app.call("pointer", h);
    const off = await app.call("pointer", { x: 240, y: 200 });
    check("the pointer over the handle brings clicks back, away from it they pass", on.overHandle === true && off.overHandle === false, JSON.stringify(h));
  } else check("the handle is drawn while click-through is on", false);
  await app.eval("overlay", "await window.livepadHost.setClickThrough(false)");

  // opacity, size, snap
  await app.eval("overlay", "await window.livepadHost.setWindowOpacity(0.6)");
  check("opacity 0.6 reaches the page's root", (await app.eval("overlay", "return getComputedStyle(document.documentElement).opacity")) === "0.6");
  await app.eval("overlay", "await window.livepadHost.setWindowOpacity(1)");
  if (bd.ready.locked) skip("animation frames in the overlay", "the screen is locked, nothing is drawn");
  else {
    const hz = await app.eval("overlay", "return await new Promise((res)=>{let n=0;const t0=performance.now();const f=()=>{n++;const t=performance.now()-t0;if(t<1000)requestAnimationFrame(f);else res(Math.round(n*1000/t))};requestAnimationFrame(f)})");
    check("animation frames in the overlay: 100 a second or more", hz >= 100, `${hz} on a ${bd.ready.hz} Hz display`);
  }
  await app.eval("overlay", "await window.livepadHost.setSize({width:240,height:180})");
  const sized = async () => (await app.windows()).find((w) => w.label === "overlay").bounds;
  const s1 = await until(async () => ((await sized()).width === 240 ? sized() : null), 1500, 30);
  check("setSize 240 by 180 keeps 4:3", s1 && s1.height === 180, JSON.stringify(s1 ?? (await sized())));

  const all = webkitOf(app.pid);
  console.log(`memory with both windows on the screen: ${all.reduce((x, p) => x + p.mb, 0).toFixed(0)} MB (${all.map((p) => `${p.name} ${p.mb.toFixed(0)}`).join(", ")})`);
  const n = await app.eval("main", "return window.livepad.conn.state.strokes.length");
  await app.eval("overlay", "void window.livepadHost.popIn()").catch(() => {});
  const gone = await until(async () => (await app.windows()).length === 1 && !(await app.state()).overlay.poppedOut, 4000, 30);
  check("pop in: the overlay is gone, its stroke is in the main window's session", gone && n === 1 && storedStrokes(srv.dataDir, sid).length === 1, `${n} stroke(s)`);
  const { activated } = await eyes.ask("activated");
  check("no application became active in the whole run", (await bd.ask("front")).front === front && activated.length === 0, JSON.stringify(activated));
  check("quits", await app.quit());
  bd.stop();
  clearTimeout(hard);
  console.log(`windows on screen for ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

// ------------------------------------------------------------ shown: pictures to look at

/** Our backdrop and the app on it, both gone after 14 s whatever happens. */
async function shown(name, over) {
  const dir = fresh(name);
  await ownServer(dir);
  const t0 = Date.now();
  setTimeout(() => {
    check("the windows were gone within 14 s", false);
    process.exit(3);
  }, 14000).unref();
  const bd = await startBackdrop(join(lightDir, "out", "bin", "backdrop"), 14000, { look: over });
  kill.add(bd.proc.pid);
  const app = await launch({ port: PORTS.running, userData: join(dir, "user"), configDir: join(dir, "config"), hidden: false });
  const sid = await joined(app);
  const pageId = await app.eval("main", "return window.livepad.conn.state.currentPageId");
  const aspect = await app.eval("main", "const s=window.livepad.conn.state; return s.pages.find((p)=>p.id===s.currentPageId).aspect");
  await stroke(app, "main", { y: 0.4, wave: 18 });
  await stroke(app, "main", { y: 0.6, x0: 0.35, x1: 0.6 });
  const out = join(lightDir, "out", name);
  mkdirSync(out, { recursive: true });
  const settled = (want) => until(async () => (await app.call("trip")).stage === null && (await app.state()).overlay.poppedOut === want, 5000, 20);
  const done = async () => {
    await app.quit();
    bd.stop();
    console.log(`windows on screen for ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  };
  return { app, bd, out, settled, done, pop: { sessionId: sid, pageId, aspect } };
}

async function film() {
  const { app, bd, out, settled, done, pop } = await shown("film", "light low");
  const slow = Number(arg("--slow") ?? 2);
  await app.call("trip", { slow, width: 200, height: 220 });
  for (const way of ["out", "in"]) {
    const dir = join(out, way);
    mkdirSync(dir, { recursive: true });
    const frames = bd.ask(`film ${dir} 36 ${Math.round((700 * slow) / 36)} ${app.pid}`);
    await sleep(60);
    if (way === "out") await app.eval("main", (x) => void window.livepadHost.popOut(x), pop);
    else await app.call("popIn");
    await sleep(120);
    console.log(way, JSON.stringify(await app.call("trip")));
    const { times } = await frames;
    check(`film: ${way}`, times?.length > 20 && (await settled(way === "out")), `${times?.length} frames, at ${times?.join(" ")} ms, ${slow} times slower than it is`);
  }
  await done();
}

async function look() {
  const over = arg("--over") ?? "light";
  const { app, bd, out, settled, done, pop } = await shown("look", over);
  await app.eval("main", (x) => void window.livepadHost.popOut(x), pop);
  check("popped out", await settled(true));
  await app.call("hideMain");
  if (over === "dark") await app.eval("overlay", "document.documentElement.dataset.scheme='dark'");
  const shot = async (name) => {
    await sleep(350);
    const { saved } = await bd.ask(`shot ${join(out, `${over}-${name}.png`)} ${app.pid}`);
    check(`picture: ${over} ${name}`, saved, JSON.stringify(await app.call("edge")));
  };
  const enter = (sel) =>
    app.eval(
      "overlay",
      (q) => {
        const e = document.querySelector(q);
        const r = e.getBoundingClientRect();
        for (const t of ["pointerenter", "pointerover", "pointermove"]) (t === "pointerenter" ? document.querySelector(".lp-ov") : e).dispatchEvent(new PointerEvent(t, { pointerType: "mouse", pointerId: 1, bubbles: t !== "pointerenter", clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }));
      },
      sel,
    );
  await shot("idle");
  await enter(".lp-ov-canvas");
  await sleep(250);
  await enter('.lp-ov-bar [data-ctl="popIn"]');
  await sleep(300);
  await shot("label");
  await app.eval("overlay", "document.querySelector('.lp-ov-more').click()");
  await shot("menu");
  await app.eval("overlay", "document.querySelector('.lp-ov-item[data-ctl=seeThrough]').click(); const i=document.querySelector('.lp-ov-slider input'); i.value=30; i.dispatchEvent(new Event('input',{bubbles:true}));");
  await shot("seethrough");
  await done();
}

// ------------------------------------------------------------ shown: memory

/** Every WebKit process this app started: launchd is their parent, so ask who is responsible. */
function webkitOf(pid) {
  const bin = join(lightDir, "out", "bin", "responsible");
  if (!existsSync(bin)) execFileSync("swiftc", ["-O", "-o", bin, join(lightDir, "e2e", "responsible.swift")]);
  return spawnSync(bin, [String(pid)], { encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

async function memory() {
  const idle = Number(arg("--idle") ?? 30) * 1000;
  const dir = fresh("memory");
  await ownServer(dir);
  const t0 = Date.now();
  const app = await launch({ port: PORTS.running, userData: join(dir, "user"), configDir: join(dir, "config"), hidden: process.argv.includes("--hidden") });
  const sid = await joined(app);
  const pageId = await app.eval("main", "return window.livepad.conn.state.currentPageId");
  await app.eval("main", (x) => window.livepadHost.popOut(x), { sessionId: sid, pageId, aspect: 4 / 3 });
  await joined(app, "overlay");
  await stroke(app, "overlay");
  await sleep(idle);
  const all = webkitOf(app.pid);
  const sum = all.reduce((a, p) => a + p.mb, 0);
  console.log(all.map((p) => `${p.mb.toFixed(1)} MB ${p.name}`).join("\n"));
  check("memory: the shell and its WebKit processes, 170 MB or less", all.some((p) => p.name.includes("WebContent")) && sum <= 170, `${sum.toFixed(0)} MB in ${all.length} processes`);
  await app.quit();
  console.log(`windows on screen for ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

mkdirSync(join(lightDir, "out", "bin"), { recursive: true });
try {
  if (!existsSync(exe)) throw new Error(`no app at ${exe}`);
  const empty = { LIVEPAD_RESOURCES: fresh("no-resources") };
  if (mode === "focus") await focus();
  else if (mode === "server") {
    await runningServer();
    await startsItsOwn({ LIVEPAD_RESOURCES: join(lightDir, "out") });
    await noServer(empty);
    await foreignProgram(empty);
  } else if (mode === "packaged") {
    await runningServer();
    if (noPack) await noServer({});
    else await startsItsOwn({});
  } else if (mode === "overlay") await overlayShown();
  else if (mode === "film") await film();
  else if (mode === "look") await look();
  else if (mode === "memory") await memory();
  else throw new Error(`unknown mode ${mode}`);
} catch (e) {
  check(`run ${mode} finished`, false, e.stack ?? String(e));
  console.log(lastOutput().replace(/token=[^&\s"]+/g, "token=…").slice(-1500));
}
const failed = results.filter((r) => r.ok === false).length;
console.log(`\n${results.filter((r) => r.ok).length} passed, ${failed} failed, ${results.filter((r) => r.ok === null).length} skipped`);
process.exit(failed ? 1 : 0);
