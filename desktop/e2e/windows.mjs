// Acceptance on the Windows runner (GitHub Actions, .github/workflows/desktop.yml).
// Nobody uses that machine: real clicks, real keys and whole-screen pictures are fine.
//   node desktop/e2e/windows.mjs [--fixture]
// --fixture: the overlay loads test/fixtures/overlay.html from e2e/fake-server.mjs
// (for runs before builder W's overlay view is on main). The bundled-server checks
// always use the real server inside the packaged app.
// Shots and a results.json go to desktop/out/win-shots.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { appState, checker, desktopDir, drawStroke, health, launchApp, mainPage, portFree, sleep, startBackdrop, storedStrokes, until, windowAlpha } from "./lib.mjs";

const fixture = process.argv.includes("--fixture");
const out = join(desktopDir, "out");
const shots = join(out, "win-shots");
const prof = join(out, "test-profile", "win");
mkdirSync(shots, { recursive: true });
mkdirSync(prof, { recursive: true });
const exe = join(out, "win-unpacked", "LivePad.exe");
const { results, check, skip } = checker();
const ps1 = join(desktopDir, "e2e", "win-input.ps1");
const input = (...args) => execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps1, ...args.map(String)], { encoding: "utf8" }).trim();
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

/** Pixels of a PNG file, read with Electron's nativeImage inside the app (BGRA). */
async function pngPixels(app, file, points) {
  return app.evaluate(
    ({ nativeImage }, { file, points }) => {
      const img = nativeImage.createFromPath(file);
      const { width, height } = img.getSize();
      const bmp = img.toBitmap();
      return {
        width,
        height,
        samples: points.map(([x, y]) => {
          const i = (Math.round(y) * width + Math.round(x)) * 4;
          return { r: bmp[i + 2], g: bmp[i + 1], b: bmp[i], a: bmp[i + 3] };
        }),
      };
    },
    { file, points },
  );
}
const isPattern = (p) => p && ((p.b > 180 && p.r < 90) || (p.g > 150 && p.r < 90 && p.b < 150) || (p.r > 200 && p.g > 180 && p.b < 80)); // blue, green or the yellow bar

async function run() {
  // ---- the app with its bundled server
  const port = 7801;
  if (!(await portFree(port))) throw new Error(`port ${port} is busy`);
  const origin = `http://127.0.0.1:${port}`;
  const t0 = Date.now();
  const app = await launchApp({ port, userData: join(prof, "user"), configDir: join(prof, "config"), executablePath: exe, hidden: false });
  {
    const pid = app.process().pid;
    killers.push(() => process.kill(pid));
  }
  const main = await mainPage(app, origin, 60000);
  const h = await health(origin);
  check("bundled server starts, /healthz reports win32", h?.ok === true && h.platform === "win32", `${JSON.stringify(h)}, ${Date.now() - t0} ms`);
  const st0 = await appState(app);
  check("the app started the bundled server", st0.chosen?.bundled === true && st0.serverRunning);
  check("global shortcuts registered (test instance on Windows)", Object.keys(st0.shortcuts).length === 4, JSON.stringify(st0.shortcuts));
  if (!main) throw new Error("main window did not show the client");
  const dataDir = join(prof, "user", "data");
  const sid = await main.evaluate(() => window.livepad.conn.state.id);
  const pageId = await main.evaluate(() => window.livepad.conn.state.currentPageId);

  // mouse stroke
  await drawStroke(main, 0.4);
  const mouseStroke = await until(() => storedStrokes(dataDir, sid).at(-1), 5000);
  const mp = mouseStroke?.points?.map((p) => p.p) ?? [];
  check("mouse stroke round-trips with pressure 0.5", mp.length > 2 && mp.every((p) => Math.abs(p - 0.5) < 1e-6), `${mp.length} points, p ${[...new Set(mp)].join(",")}`);

  // pen stroke with pressure through CDP (pointerType pen, force 0.2 to 0.9)
  const cdp = await main.context().newCDPSession(main);
  const box = await main.$eval("#canvas", (c) => c.getBoundingClientRect().toJSON());
  const y = box.y + box.height * 0.6;
  const n = 15;
  const pts = Array.from({ length: n }, (_, i) => ({ x: box.x + box.width * (0.25 + (i * 0.5) / (n - 1)), y: y + Math.sin(i / 2) * 15, force: 0.2 + (0.7 * i) / (n - 1) }));
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pts[0].x, y: pts[0].y, pointerType: "pen", force: 0 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: pts[0].x, y: pts[0].y, button: "left", buttons: 1, clickCount: 1, pointerType: "pen", force: pts[0].force });
  for (const p of pts.slice(1)) {
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y, button: "left", buttons: 1, pointerType: "pen", force: p.force });
    await sleep(16);
  }
  const last = pts.at(-1);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: last.x, y: last.y, button: "left", buttons: 0, clickCount: 1, pointerType: "pen", force: 0 });
  const penStroke = await until(() => {
    const s = storedStrokes(dataDir, sid);
    return s.length >= 2 ? s.at(-1) : null;
  }, 5000);
  const pp = penStroke?.points?.map((p) => p.p) ?? [];
  const inRange = pp.length > 2 && pp.every((p) => p >= 0.19 && p <= 0.91) && Math.max(...pp) - Math.min(...pp) > 0.3;
  check("pen stroke round-trips with its pressures (0.2 to 0.9)", inRange, `${pp.length} points, p ${pp.map((p) => p.toFixed(2)).join(" ")}`);

  // ---- overlay over a backdrop
  let overlayOrigin = origin;
  let fake;
  if (fixture) {
    // fixture run: a second test instance pointed at the fake server, for the overlay only
    skip("overlay with the real view", "run with --fixture");
  }
  const work = await app.evaluate(({ screen }) => {
    const d = screen.getPrimaryDisplay();
    return { work: d.workArea, scale: d.scaleFactor, bounds: d.bounds };
  });
  const aspect = 4 / 3;
  const rect = { x: work.work.x + work.work.width - 480, y: work.work.y + work.work.height - 360, width: 480, height: 360 };
  const bd = startBackdrop(rect, 120000);
  killers.push(() => bd.proc.kill());
  check("backdrop window up", !!(await until(() => bd.lines.find((l) => l.startsWith("READY")), 15000)));

  let ovApp = app;
  let ovMain = main;
  if (fixture) {
    const fport = 7802;
    fake = spawn(process.execPath, [join(desktopDir, "e2e", "fake-server.mjs"), String(fport)], { stdio: "ignore" });
    killers.push(() => fake.kill());
    overlayOrigin = `http://127.0.0.1:${fport}`;
    await until(() => health(overlayOrigin), 10000);
    ovApp = await launchApp({ port: fport, userData: join(prof, "user-fixture"), configDir: join(prof, "config"), executablePath: exe, hidden: true, env: { LIVEPAD_NO_SHORTCUTS: "1" } });
    {
      const pid = ovApp.process().pid;
      killers.push(() => process.kill(pid));
    }
    ovMain = await until(() => ovApp.windows().find((p) => p.url().startsWith(overlayOrigin)), 20000);
  }
  if (!fixture) await ovMain.evaluate(() => localStorage.setItem("livepad.overlay", JSON.stringify({ tint: 0, showCapture: false })));
  const [ov, popped] = await Promise.all([
    ovApp.waitForEvent("window", { timeout: 15000 }),
    ovMain.evaluate((o) => window.livepadHost.popOut(o), { sessionId: fixture ? "s_fixture" : sid, pageId: fixture ? "p_fixture" : pageId, aspect }),
  ]);
  check("pop out opens the overlay", popped === true);
  await ov.waitForLoadState("load");
  await sleep(1500);
  const ovBounds = await ovApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((b) => b.webContents.getURL().includes("view=overlay"))?.getBounds());
  check("overlay exactly over the backdrop", JSON.stringify(ovBounds) === JSON.stringify(rect), `${JSON.stringify(ovBounds)} vs ${JSON.stringify(rect)}`);
  // count the overlay's own pointer-downs from here on
  await ov.evaluate(() => {
    window.__downs = 0;
    addEventListener("pointerdown", () => window.__downs++, true);
  });

  // ink, drawn with the real mouse would also work; Playwright's mouse keeps it exact
  const inkY = 200;
  await ov.mouse.move(120, inkY);
  await ov.mouse.down();
  for (let i = 1; i <= 16; i++) await ov.mouse.move(120 + i * 15, inkY + Math.sin(i / 2.5) * 30, { steps: 2 });
  await ov.mouse.up();
  await sleep(800);
  await ov.evaluate(() => (window.__downs = 0));
  const alpha = await windowAlpha(ovApp, "view=overlay", [
    [30, 330],
    [440, 290],
  ]);
  if (alpha) writeFileSync(join(shots, "r3d-win-overlay-capturepage.png"), Buffer.from(alpha.png, "base64"));
  check("overlay picture: alpha 0 where there is no ink", alpha && alpha.samples.every((s) => s.a === 0), JSON.stringify(alpha?.samples));

  // whole-screen picture: the pattern through the overlay, the ink on top
  const shot = join(shots, "r3d-win-screen-overlay.png");
  input("shot", shot);
  const s = work.scale;
  const px = (x, y) => [(rect.x + x) * s - work.bounds.x * s, (rect.y + y) * s - work.bounds.y * s];
  const inkPoints = [];
  for (let i = 2; i <= 14; i += 3) inkPoints.push(px(120 + i * 15, inkY + Math.sin(i / 2.5) * 30));
  const pic = await pngPixels(app, shot, [px(30, 330), px(440, 290), px(240, 300), ...inkPoints]);
  const through = pic.samples.slice(0, 3);
  check("screen picture: the backdrop pattern shows through the overlay", through.filter(isPattern).length >= 2, JSON.stringify(through));
  const inkSeen = pic.samples.slice(3);
  check("screen picture: the ink is on top", inkSeen.filter((p) => !isPattern(p)).length >= 3, JSON.stringify(inkSeen));

  // click-through: a real click lands on the backdrop when on, on the overlay when off
  const clickAt = px(300, 320);
  await ov.evaluate(() => window.livepadHost.setClickThrough(true));
  await sleep(300);
  const bdBefore = bd.lines.filter((l) => l.startsWith("CLICK")).length;
  input("click", Math.round(clickAt[0]), Math.round(clickAt[1]));
  await sleep(700);
  const bdAfterOn = bd.lines.filter((l) => l.startsWith("CLICK")).length;
  const ovDownsOn = await ov.evaluate(() => window.__downs);
  check("click-through on: a real click reaches the backdrop, not the overlay", bdAfterOn === bdBefore + 1 && ovDownsOn === 0, `backdrop ${bdAfterOn - bdBefore}, overlay ${ovDownsOn}`);
  await ov.evaluate(() => window.livepadHost.setClickThrough(false));
  await sleep(300);
  input("click", Math.round(clickAt[0]), Math.round(clickAt[1]));
  await sleep(700);
  const bdAfterOff = bd.lines.filter((l) => l.startsWith("CLICK")).length;
  const ovDownsOff = await ov.evaluate(() => window.__downs);
  check("click-through off: a real click reaches the overlay, not the backdrop", bdAfterOff === bdAfterOn && ovDownsOff === 1, `backdrop ${bdAfterOff - bdAfterOn}, overlay ${ovDownsOff}`);

  // the global shortcut toggles it (Ctrl+Alt+Shift+T), twice
  if (!fixture) {
    input("keys", "ctrl+alt+shift+t");
    const on = await until(() => ov.evaluate(() => window.livepadHost.state().clickThrough), 3000);
    input("keys", "ctrl+alt+shift+t");
    const off = await until(async () => !(await ov.evaluate(() => window.livepadHost.state().clickThrough)), 3000);
    check("global shortcut toggles click-through", !!on && !!off);
  } else skip("global shortcut", "the fixture instance registers none; the main instance holds them");

  // the handle: with click-through on, a real move over it brings clicks back and a click turns it off
  await ov.evaluate(() => window.livepadHost.setClickThrough(true));
  await sleep(400);
  const handle = await ov.evaluate(() => {
    const el = document.querySelector("[data-lp-clickable]");
    if (!el || el.hidden || getComputedStyle(el).display === "none") return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  if (handle) {
    const hp = px(handle.x, handle.y);
    input("move", Math.round(hp[0]) - 5, Math.round(hp[1]));
    await sleep(150);
    input("move", Math.round(hp[0]), Math.round(hp[1]));
    const over = await until(async () => (await appState(ovApp)).overHandle, 2000);
    check("the handle: a real pointer over it brings clicks back", !!over, `handle at ${JSON.stringify(handle)}`);
    input("click", Math.round(hp[0]), Math.round(hp[1]));
    const back = await until(async () => !(await ov.evaluate(() => window.livepadHost.state().clickThrough)), 3000);
    check("the handle: a real click on it turns click-through off", !!back);
  } else {
    await ov.evaluate(() => window.livepadHost.setClickThrough(false));
    skip("the handle", "no visible [data-lp-clickable] element in this overlay view");
  }

  // capture what is under: after a real click in the overlay, within a second
  await ov.evaluate(() => window.livepadHost.setClickThrough(false));
  await sleep(200);
  // (not the top bar: a drag region is the system's, and the page never sees that click)
  input("click", Math.round(px(300, 300)[0]), Math.round(px(300, 300)[1]));
  console.log(`input seen by the app: ${JSON.stringify((await appState(ovApp)).lastInputAgoMs)} ms ago`);
  const cap = await ov.evaluate(async () => {
    const blob = await window.livepadHost.captureUnder({ x: 0, y: 0, width: 480, height: 360 });
    if (!blob) return null;
    const bmp = await createImageBitmap(blob);
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext("2d");
    g.drawImage(bmp, 0, 0);
    const at = (x, y) => {
      const d = g.getImageData(Math.round(x * (bmp.width / 480)), Math.round(y * (bmp.height / 360)), 1, 1).data;
      return { r: d[0], g: d[1], b: d[2], a: d[3] };
    };
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { type: blob.type, w: bmp.width, h: bmp.height, size: blob.size, samples: [at(30, 330), at(240, 60), at(120 + 5 * 15, 200 + Math.sin(5 / 2.5) * 30)], b64: btoa(bin) };
  });
  if (cap) writeFileSync(join(shots, "r3d-win-capture-under.png"), Buffer.from(cap.b64, "base64"));
  check("capture under returns a PNG of the rect", cap && cap.type === "image/png" && cap.w === Math.round(480 * s), cap ? `${cap.w}x${cap.h}, ${cap.size} bytes` : "null");
  check("capture under: the backdrop pattern, without the overlay's ink", cap && cap.samples.every(isPattern), JSON.stringify(cap?.samples));
  if (cap && !fixture) {
    const put = await ov.evaluate(
      async ({ b64, sid, pageId }) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const token = localStorage.getItem("livepad.token") ?? "";
        const r = await fetch(`/api/sessions/${sid}/pages/${pageId}/ref?token=${encodeURIComponent(token)}`, { method: "PUT", body: new Blob([bytes], { type: "image/png" }) });
        return r.status;
      },
      { b64: cap.b64, sid, pageId },
    );
    const ref = await until(() => main.evaluate((pid) => window.livepad.conn.state.pages.find((p) => p.id === pid)?.refImage ?? null, pageId), 5000);
    check("the capture becomes the page's picture on the server", put === 200 && !!ref, `PUT ${put}, refImage ${ref}`);
  } else skip("capture becomes the page's picture", fixture ? "fixture run" : "no capture");

  // pop in
  await ov.evaluate(() => window.livepadHost.popIn()).catch(() => {});
  const gone = await until(async () => !(await appState(ovApp)).overlay.poppedOut, 5000);
  check("pop in: the overlay is gone", !!gone);
  if (!fixture) {
    const strokes = await main.evaluate(() => window.livepad.conn.state.strokes.length);
    check("pop in: the ink drawn in the overlay is on the page in the main window", strokes >= 3, `${strokes} strokes`);
  }
  input("shot", join(shots, "r3d-win-after-popin.png"));
  const mem = await app.evaluate(({ app }) => app.getAppMetrics().reduce((a, m) => a + (m.memory?.workingSetSize ?? 0), 0));
  console.log(`memory of the app's processes: ${(mem / 1024).toFixed(0)} MB`);
  bd.proc.kill();
  if (ovApp !== app) await ovApp.close();
  await app.close();
  check("after quit the port is free", !!(await until(() => portFree(port), 10000)));
}

try {
  if (!existsSync(exe)) throw new Error(`no unpacked app at ${exe}`);
  await run();
} catch (e) {
  check("windows run finished", false, e.stack ?? String(e));
  try {
    input("shot", join(shots, "r3d-win-failure.png"));
  } catch {
    /* no picture */
  }
}
writeFileSync(join(shots, "results.json"), JSON.stringify(results, null, 2));
const failed = results.filter((r) => r.ok === false).length;
console.log(`\n${results.filter((r) => r.ok).length} passed, ${failed} failed, ${results.filter((r) => r.ok === null).length} skipped`);
process.exit(failed ? 1 : 0);
