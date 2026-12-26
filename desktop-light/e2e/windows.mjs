// Acceptance on the Windows runner (GitHub Actions, job windows-light). Nobody
// uses that machine: real clicks, real keys and whole-screen pictures are fine.
//   node desktop-light/e2e/windows.mjs --exe <LivePad.exe built with the feature e2e>
// Two ways in: the app's control channel, and the web view's own DevTools port
// (LIVEPAD_TEST_CDP) for real mouse and pen events. Pictures and results.json go
// to desktop-light/out/win-shots.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { checker, fresh, health, joined, launchApp, lightDir, portFree, reaper, sleep, storedStrokes, until } from "./lib.mjs";

const exe = resolve(process.argv[process.argv.indexOf("--exe") + 1]);
const shots = join(lightDir, "out", "win-shots");
mkdirSync(shots, { recursive: true });
const { results, check, skip } = checker();
const kill = reaper(8 * 60000);
const ps = (file, ...args) => ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(lightDir, "e2e", file), ...args.map(String)];
const input = (...args) => execFileSync("powershell", ps("win-input.ps1", ...args), { encoding: "utf8" }).trim();
const powershell = (code) => execFileSync("powershell", ["-NoProfile", "-Command", code], { encoding: "utf8" }).trim();
const isPattern = (p) => p && ((p.b > 180 && p.r < 90) || (p.g > 150 && p.r < 90 && p.b < 150) || (p.r > 200 && p.g > 180 && p.b < 80)); // blue, green or the yellow bar

/** Colours of a PNG file at some points, read by the page. */
const pixels = (page, file, points) =>
  page.evaluate(
    async ({ b64, points }) => {
      const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" }));
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext("2d");
      g.drawImage(bmp, 0, 0);
      return points.map(([x, y]) => {
        const d = g.getImageData(Math.round(x), Math.round(y), 1, 1).data;
        return { r: d[0], g: d[1], b: d[2] };
      });
    },
    { b64: readFileSync(file).toString("base64"), points },
  );

async function backdrop(r) {
  const p = spawn("powershell", ps("win-backdrop.ps1", r.x, r.y, r.width, r.height), { stdio: ["ignore", "pipe", "inherit"] });
  kill.add(p.pid);
  const lines = [];
  let buf = "";
  p.stdout.on("data", (d) => {
    buf += d;
    const parts = buf.split(/\r?\n/);
    buf = parts.pop();
    lines.push(...parts);
  });
  const ready = await until(() => lines.find((l) => l.startsWith("READY")), 30000);
  return { proc: p, ready, clicks: () => lines.filter((l) => l.startsWith("CLICK")).length };
}

async function run() {
  // ---- the app with its own server
  const port = 7845;
  const cdpPort = 7846;
  if (!(await portFree(port))) throw new Error(`port ${port} is busy`);
  const origin = `http://127.0.0.1:${port}`;
  const dir = fresh("win");
  const app = await launchApp({ exe, port, userData: join(dir, "user"), configDir: join(dir, "config"), hidden: false, env: { LIVEPAD_TEST_CDP: String(cdpPort) } });
  kill.add(app.pid);
  const h = await until(() => health(origin), 60000, 50);
  const ms = Date.now() - app.started;
  check("own server starts, /healthz reports win32", h?.ok === true && h.platform === "win32", JSON.stringify(h));
  // the first time this copy of Node runs, Windows reads all 90 MB of it (5.7 s on 24 December); the next start is held to 5 s below
  check("own server answers within 10 s of its very first start", ms <= 10000, `${ms} ms`);
  const sid = await joined(app, "main", 60000);
  console.log(`client joined ${Date.now() - app.started} ms after the start`);
  const st0 = await app.state();
  check("the app started that server", st0.chosen?.bundled === true && st0.serverPid > 0);
  check("global shortcuts registered (test instance on Windows)", Object.keys(st0.shortcuts).length === 4, JSON.stringify(st0.shortcuts));
  if (!sid) throw new Error("the main window did not show the client");
  const seam = await app.eval("main", "return {kind:livepadHost.kind,role:livepadHost.role,ua:navigator.userAgent}");
  check("the page reaches the shell: the host seam, kind desktop", seam.kind === "desktop" && seam.role === "main", JSON.stringify(seam));

  const browser = await until(() => chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`).catch(() => null), 20000, 500);
  if (!browser) throw new Error("no DevTools port");
  const pages = () => browser.contexts().flatMap((c) => c.pages());
  const main = await until(() => pages().find((p) => p.url().startsWith(origin) && !p.url().includes("view=overlay")), 10000);
  const dataDir = join(dir, "user", "data");
  const pageId = await main.evaluate(() => window.livepad.conn.state.currentPageId);

  // mouse stroke
  const box = await main.$eval("#canvas", (c) => c.getBoundingClientRect().toJSON());
  const my = box.y + box.height * 0.4;
  await main.mouse.move(box.x + box.width * 0.25, my);
  await main.mouse.down();
  for (let i = 1; i <= 20; i++) await main.mouse.move(box.x + box.width * (0.25 + i * 0.025), my + Math.sin(i / 2.5) * 10);
  await main.mouse.up();
  const mouseStroke = await until(() => storedStrokes(dataDir, sid).at(-1), 5000);
  const mp = mouseStroke?.points?.map((p) => p.p) ?? [];
  check("mouse stroke round-trips with pressure 0.5", mp.length > 2 && mp.every((p) => Math.abs(p - 0.5) < 1e-6), `${mp.length} points, p ${[...new Set(mp)].join(",")}`);

  // pen stroke with pressure through CDP (pointerType pen, force 0.2 to 0.9)
  const cdp = await main.context().newCDPSession(main);
  const y = box.y + box.height * 0.6;
  const n = 15;
  const pts = Array.from({ length: n }, (_, i) => ({ x: box.x + box.width * (0.25 + (i * 0.5) / (n - 1)), y: y + Math.sin(i / 2) * 15, force: 0.2 + (0.7 * i) / (n - 1) }));
  const pen = (type, p, o = {}) => cdp.send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, pointerType: "pen", force: p.force, ...o });
  await pen("mouseMoved", { ...pts[0], force: 0 });
  await pen("mousePressed", pts[0], { button: "left", buttons: 1, clickCount: 1 });
  for (const p of pts.slice(1)) {
    await pen("mouseMoved", p, { button: "left", buttons: 1 });
    await sleep(16);
  }
  await pen("mouseReleased", { ...pts.at(-1), force: 0 }, { button: "left", buttons: 0, clickCount: 1 });
  const penStroke = await until(() => (storedStrokes(dataDir, sid).length >= 2 ? storedStrokes(dataDir, sid).at(-1) : null), 5000);
  const pp = penStroke?.points?.map((p) => p.p) ?? [];
  check("pen stroke round-trips with its pressures (0.2 to 0.9)", pp.length > 2 && pp.every((p) => p >= 0.19 && p <= 0.91) && Math.max(...pp) - Math.min(...pp) > 0.3, `${pp.length} points, p ${pp.map((p) => p.toFixed(2)).join(" ")}`);

  // ---- the overlay
  const aspect = 4 / 3;
  await main.evaluate(() => localStorage.setItem("livepad.overlay", JSON.stringify({ v: 2, tint: 0, showCapture: false })));
  const front0 = input("front");
  check("pop out opens the overlay", (await main.evaluate((o) => window.livepadHost.popOut(o), { sessionId: sid, pageId, aspect })) === true);
  const ov = await until(() => pages().find((p) => p.url().includes("view=overlay")), 15000);
  if (!ov) throw new Error("the overlay's page did not open");
  await joined(app, "overlay");
  await sleep(1000);
  const front1 = input("front");
  check("pop out leaves the foreground window alone", front1 === front0 && (await app.call("key")) === false, `${front0} then ${front1}`);
  const win = (await app.windows()).find((w) => w.label === "overlay");
  const s = win.scale;
  const rect = win.bounds;
  const work = JSON.parse(powershell("Add-Type -AssemblyName System.Windows.Forms; $w=[System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea; \"[$($w.Right),$($w.Bottom)]\""));
  // at most 480 by 360 in a test; the page keeps its shape inside the edge
  const edge = 2 * ((await ov.evaluate(() => window.livepadHost.frame?.width)) ?? 0);
  check("the overlay is at the bottom right, 360 high, its page in shape", rect.height === 360 && Math.abs(rect.width - edge - (360 - edge) * aspect) <= 1 && Math.abs((rect.x + rect.width) * s - work[0]) <= 1 && Math.abs((rect.y + 360) * s - work[1]) <= 1, `${JSON.stringify(rect)} scale ${s}, work area ends at ${work}`);
  const bd = await backdrop({ x: Math.round(rect.x * s), y: Math.round(rect.y * s), width: 480 * s, height: 360 * s });
  check("backdrop window up", !!bd.ready, bd.ready ?? "");
  // the backdrop is on top now: away and back puts the overlay above it, again without taking the keyboard
  const front2 = input("front");
  await app.call("menu", { id: "hide" });
  await sleep(200);
  check("hide overlay hides it", (await app.windows()).find((w) => w.label === "overlay").visible === false);
  await app.call("menu", { id: "hide" });
  await sleep(300);
  const front3 = input("front");
  check("show overlay leaves the foreground window alone", front3 === front2, `${front2} then ${front3}`);
  const px = (x, y) => [(rect.x + x) * s, (rect.y + y) * s];
  const at = (x, y) => px(x, y).map(Math.round);

  // ink
  const inkY = 200;
  await ov.mouse.move(120, inkY);
  await ov.mouse.down();
  for (let i = 1; i <= 16; i++) await ov.mouse.move(120 + i * 15, inkY + Math.sin(i / 2.5) * 30, { steps: 2 });
  await ov.mouse.up();
  await sleep(800);
  await ov.evaluate(() => {
    window.__downs = 0;
    addEventListener("pointerdown", () => window.__downs++, true);
  });
  const origin0 = JSON.parse(powershell("Add-Type -AssemblyName System.Windows.Forms; $v=[System.Windows.Forms.SystemInformation]::VirtualScreen; \"[$($v.Left),$($v.Top)]\""));
  const onShot = (x, y) => px(x, y).map((v, i) => v - origin0[i]);
  const shot = join(shots, "r4d-win-screen-overlay.png");
  input("shot", shot);
  const inkPoints = [];
  for (let i = 2; i <= 14; i += 3) inkPoints.push(onShot(120 + i * 15, inkY + Math.sin(i / 2.5) * 30));
  const pic = await pixels(main, shot, [onShot(30, 330), onShot(440, 290), onShot(240, 300), ...inkPoints]);
  check("screen picture: the backdrop pattern shows through the overlay", pic.slice(0, 3).every(isPattern), JSON.stringify(pic.slice(0, 3)));
  check("screen picture: the ink is on top", pic.slice(3).filter((p) => !isPattern(p)).length >= 3, JSON.stringify(pic.slice(3)));

  // click-through: a real click lands on the backdrop when on, on the overlay when off
  const clickAt = at(300, 320);
  const downs = () => ov.evaluate(() => window.__downs);
  await ov.evaluate(() => window.livepadHost.setClickThrough(true));
  await sleep(300);
  const c0 = bd.clicks();
  input("click", ...clickAt);
  await sleep(700);
  const c1 = bd.clicks();
  check("click-through on: a real click reaches the backdrop, not the overlay", c1 === c0 + 1 && (await downs()) === 0, `backdrop ${c1 - c0}, overlay ${await downs()}`);
  check("click-through on: the main window hears it", await main.evaluate(() => window.livepadHost.state().clickThrough));
  await ov.evaluate(() => window.livepadHost.setClickThrough(false));
  await sleep(300);
  input("click", ...clickAt);
  await sleep(700);
  check("click-through off: a real click reaches the overlay, not the backdrop", bd.clicks() === c1 && (await downs()) === 1, `backdrop ${bd.clicks() - c1}, overlay ${await downs()}`);

  // the global shortcut, twice; the first one also must not bring the overlay forward
  input("click", ...at(300, -40)); // whatever lies above the overlay gets the keyboard
  await sleep(300);
  const front4 = input("front");
  input("keys", "ctrl+alt+shift+t");
  const on = await until(() => ov.evaluate(() => window.livepadHost.state().clickThrough), 3000);
  const front5 = input("front");
  input("keys", "ctrl+alt+shift+t");
  const off = await until(async () => !(await ov.evaluate(() => window.livepadHost.state().clickThrough)), 3000);
  check("global shortcut toggles click-through", !!on && !!off);
  check("toggling click-through leaves the foreground window alone", front4 === front5, `${front4} then ${front5}`);

  // the handle: with click-through on, a real pointer over it brings clicks back and a click turns it off
  await ov.evaluate(() => window.livepadHost.setClickThrough(true));
  await sleep(700);
  const handle = await ov.evaluate(() => {
    const el = document.querySelector("[data-lp-clickable]");
    if (!el || el.hidden || getComputedStyle(el).display === "none") return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  if (handle) {
    input("move", ...at(handle.x - 5, handle.y));
    await sleep(150);
    input("move", ...at(handle.x, handle.y));
    const over = await until(async () => (await app.state()).overHandle, 2000);
    check("the handle: a real pointer over it brings clicks back", !!over, JSON.stringify(handle));
    input("click", ...at(handle.x, handle.y));
    check("the handle: a real click on it turns click-through off", !!(await until(async () => !(await ov.evaluate(() => window.livepadHost.state().clickThrough)), 3000)));
  } else check("the handle is drawn while click-through is on", false);
  await ov.evaluate(() => window.livepadHost.setClickThrough(false));
  await sleep(1200);

  // capture what is under: refused cold, then after a real click in the overlay
  input("move", ...at(240, -60));
  await sleep(1300);
  check("capture refused without a real input in the overlay", (await ov.evaluate(() => window.livepadHost.captureUnder({ x: 0, y: 0, width: 50, height: 50 }))) === null);
  // the page takes the picture itself on that click, as Send does, so a slow runner cannot miss the second
  await ov.evaluate(() => {
    window.__cap = null;
    addEventListener(
      "pointerdown",
      () => {
        const t0 = performance.now();
        window.__cap = window.livepadHost.captureUnder({ x: 0, y: 0, width: 480, height: 360 }).then((blob) => ({ blob, ms: Math.round(performance.now() - t0) }));
      },
      { once: true, capture: true },
    );
  });
  input("click", ...at(300, 300));
  const cap = await ov.evaluate(async () => {
    const { blob, ms } = (await window.__cap) ?? {};
    if (!blob) return { ms };
    const bmp = await createImageBitmap(blob);
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext("2d");
    g.drawImage(bmp, 0, 0);
    const at = (x, y) => {
      const d = g.getImageData(Math.round(x * (bmp.width / 480)), Math.round(y * (bmp.height / 360)), 1, 1).data;
      return { r: d[0], g: d[1], b: d[2] };
    };
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { ms, type: blob.type, w: bmp.width, size: blob.size, samples: [at(30, 330), at(240, 60), at(120 + 5 * 15, 200 + Math.sin(5 / 2.5) * 30)], b64: btoa(bin) };
  });
  if (cap.b64) writeFileSync(join(shots, "r4d-win-capture-under.png"), Buffer.from(cap.b64, "base64"));
  check("capture under returns a PNG of the rect within 1.5 s", cap.type === "image/png" && cap.w === Math.round(rect.width * s) && cap.ms <= 1500, `${cap.w} px wide, ${cap.size} bytes, ${cap.ms} ms`);
  check("capture under: the backdrop pattern, without the overlay's ink", cap.samples?.every(isPattern), JSON.stringify(cap.samples));
  // Send, as he uses it: every one takes its own picture first, whether he clicks or presses a key
  const log = join(dir, "user", "logs", "desktop.log");
  const pictures = () => (readFileSync(log, "utf8").match(/ capture: /g) ?? []).length;
  const picture = () => main.evaluate((pid) => window.livepad.conn.state.pages.find((p) => p.id === pid)?.refImage ?? null, pageId);
  // Send is there only while a Claude Code session is connected: one listens here as Claude Code does
  const token = await main.evaluate(() => localStorage.getItem("livepad.token") ?? "");
  const agent = new AbortController();
  const heard = await fetch(`${origin}/api/claude/events?token=${encodeURIComponent(token)}`, { signal: agent.signal });
  void heard.body?.pipeTo(new WritableStream()).catch(() => {});
  const there = await until(() => ov.evaluate(() => document.querySelector('[data-ctl="send"]').getBoundingClientRect().width > 0), 5000);
  check("Send shows once a Claude Code session is connected", heard.ok && !!there, `HTTP ${heard.status}`);
  const send = await ov.evaluate(() => {
    const r = document.querySelector('[data-ctl="send"]').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  for (const [how, act] of [
    ["a real click on Send", () => input("click", ...at(send.x, send.y))],
    ["a real key press on Send", () => input("keys", "space")],
  ]) {
    const [n, old] = [pictures(), await picture()];
    const t0 = Date.now();
    act();
    const now = await until(async () => {
      const p = await picture();
      return pictures() > n && p && p !== old && p.startsWith("refs/cap_") ? p : null;
    }, 6000);
    check(`${how} takes a fresh picture of what is under the overlay`, !!now, `${now ?? (await picture())}, ${pictures() - n} capture(s), ${Date.now() - t0} ms with the press`);
    await until(() => ov.evaluate(() => !document.querySelector('[data-ctl="send"]').hasAttribute("aria-busy")), 6000);
  }

  agent.abort();

  if (cap.b64) {
    const put = await ov.evaluate(
      async ({ b64, sid, pageId }) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const token = localStorage.getItem("livepad.token") ?? "";
        const r = await fetch(`/api/sessions/${sid}/pages/${pageId}/ref?token=${encodeURIComponent(token)}`, { method: "PUT", body: new Blob([bytes], { type: "image/png" }) });
        return r.status;
      },
      { b64: cap.b64, sid, pageId },
    );
    const ref = await until(async () => ((await picture())?.startsWith("refs/ref_") ? picture() : null), 5000);
    check("the capture becomes the page's picture on the server", put === 200 && !!ref, `PUT ${put}, refImage ${ref}`);
  } else skip("capture becomes the page's picture", "no capture");

  // dragging by the bar with the real mouse; it lands away from every edge, so it does not snap
  input("move", ...at(240, 200));
  await sleep(600);
  const grip = await ov.evaluate(() => {
    const bar = document.querySelector("[data-lp-drag]");
    const r = bar.getBoundingClientRect();
    const free = (x, y) => {
      const e = document.elementFromPoint(x, y);
      return e && bar.contains(e) && !e.closest("button, input, select, textarea, a, label, [data-lp-clickable], .lp-ov-drop, .lp-ov-grip");
    };
    // with room around it: not the rounded edge, where a pixel decides
    for (const m of [3, 2, 1])
      for (let y = Math.ceil(r.top) + m; y < r.bottom; y++)
        for (let x = Math.ceil(r.left) + m; x < r.right; x++) if ([-m, 0, m].every((dx) => [-m, 0, m].every((dy) => free(x + dx, y + dy)))) return { x, y, room: m };
    return null;
  });
  if (grip) {
    await ov.evaluate(() => {
      window.__pressed = 0;
      addEventListener("mousedown", () => window.__pressed++, { capture: true });
    });
    const [gx, gy] = at(grip.x, grip.y);
    const ended = input("drag", gx, gy, gx - 200, gy - 150);
    await sleep(900);
    console.log(`the drag: pointer from ${gx},${gy} to ${ended}, ${await ov.evaluate(() => window.__pressed)} press(es) seen by the page, app-region ${await ov.evaluate(() => getComputedStyle(document.querySelector("[data-lp-drag]")).getPropertyValue("-webkit-app-region"))}`);
    const b = (await app.windows()).find((w) => w.label === "overlay").bounds;
    check("a real drag on the bar moves the window", Math.abs(b.x - rect.x + 200 / s) <= 12 && Math.abs(b.y - rect.y + 150 / s) <= 12, `${JSON.stringify(rect)} to ${JSON.stringify(b)}, held at ${JSON.stringify(grip)}`);
    check("its size did not change", b.width === rect.width && b.height === rect.height);
    input("shot", join(shots, "r4d-win-after-drag.png"));
  } else check("the bar has a place to hold it by", false);

  // pop in
  await ov.evaluate(() => void window.livepadHost.popIn()).catch(() => {});
  check("pop in: the overlay is gone", !!(await until(async () => !(await app.state()).overlay.poppedOut && (await app.windows()).length === 1, 5000)));
  const strokes = await main.evaluate(() => window.livepad.conn.state.strokes.length);
  check("pop in: the ink drawn in the overlay is on the page in the main window", strokes >= 3, `${strokes} strokes`);
  input("shot", join(shots, "r4d-win-after-popin.png"));
  const mem = powershell("(Get-Process LivePad,msedgewebview2,node -ErrorAction SilentlyContinue | Group-Object Name | ForEach-Object { \"$($_.Name) $($_.Count)x $([math]::Round(($_.Group | Measure-Object PrivateMemorySize64 -Sum).Sum/1MB)) MB\" }) -join ', '");
  console.log(`private memory: ${mem}`);
  await browser.close().catch(() => {});
  process.kill(bd.proc.pid);
  check("quits", await app.quit());
  check("after quit the port is free", !!(await until(() => portFree(port), 10000)));

  // the shell killed: its server goes too
  const again = await launchApp({ exe, port, userData: join(dir, "user"), configDir: join(dir, "config"), hidden: true });
  kill.add(again.pid);
  await until(() => health(origin), 30000, 50);
  check("the second start answers within 5 s", Date.now() - again.started <= 5000, `${Date.now() - again.started} ms`);
  process.kill(again.pid, "SIGKILL");
  const t0 = Date.now();
  check("the server ends within 3 s of the shell being killed", !!(await until(() => portFree(port), 3000, 50)), `${Date.now() - t0} ms`);
}

try {
  if (!existsSync(exe)) throw new Error(`no app at ${exe}`);
  await run();
} catch (e) {
  check("windows run finished", false, e.stack ?? String(e));
  try {
    input("shot", join(shots, "r4d-win-failure.png"));
  } catch {
    /* no picture */
  }
}
writeFileSync(join(shots, "results.json"), JSON.stringify(results, null, 2));
const failed = results.filter((r) => r.ok === false).length;
console.log(`\n${results.filter((r) => r.ok).length} passed, ${failed} failed, ${results.filter((r) => r.ok === null).length} skipped`);
process.exit(failed ? 1 : 0);
