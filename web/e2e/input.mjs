/* global PointerEvent */
// Drawing on the computer, proven (round 3 brief W, item 4). Headless Chrome
// (muted) against this worktree's server on E2E_PORT (7792) with stub providers.
//   1. pen pointer with pressure 0.2..0.9 stores those pressures; mouse stores 0.5; the pen's eraser end erases
//   2. a phone-role WebSocket client and the page draw in the same second: both strokes on both;
//      a screenshot mid-stroke shows the other device's ink in progress
//   3. trackpad: wheel pans, ctrl-wheel zooms about the pointer, neither draws
//   4. a pen reporting pressure 0 on its first sample does not start with a blob
// Usage: node web/e2e/input.mjs   (server/dist and web/dist built)
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { base, checker, CHROME, launchArgs, SHOTS, sleep, startServer, until, wsClient } from "./lib.mjs";

const { results, check } = checker();
const srv = await startServer();
const { token, api } = srv;
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: launchArgs() });
const fail = async (e) => {
  console.log(`\n${e.stack ?? e}\n--- server log ---\n${srv.log().split("\n").slice(-20).join("\n")}`);
  await browser.close().catch(() => {});
  srv.stop();
  process.exit(1);
};
process.on("unhandledRejection", fail);

try {
  const { id: sessionId } = await (await api("/api/sessions", { method: "POST", body: JSON.stringify({ title: "Input check", project: "r3w" }) })).json();
  const page = await browser.newPage();
  await page.setViewport({ width: 1000, height: 760 });
  const logs = [];
  page.on("console", (m) => m.type() === "error" && logs.push(m.text()));
  await page.evaluateOnNewDocument((sid) => localStorage.setItem("livepad.session", sid), sessionId);
  await page.goto(`${base}/#token=${token}`);
  const state = () => page.evaluate(() => window.livepad?.conn?.state ?? null);
  await until(async () => (await state())?.id === sessionId);
  check("page joined the session", (await state())?.id === sessionId);
  const cdp = await page.createCDPSession();
  const box = await page.$eval("#canvas", (c) => {
    const r = c.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const strokes = async () => (await state())?.strokes ?? [];
  const lastStroke = async () => (await strokes()).slice(-1)[0];

  /** A pen drag through CDP: pointerType "pen", force per sample. */
  async function penDrag(pts, forces, opts = {}) {
    const base = { pointerType: "pen", ...(opts.buttons ? { buttons: opts.buttons } : {}) };
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pts[0][0], y: pts[0][1], ...base, force: 0, button: "none" });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: pts[0][0], y: pts[0][1], button: opts.button ?? "left", clickCount: 1, force: forces[0], ...base });
    for (let i = 1; i < pts.length; i++) {
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pts[i][0], y: pts[i][1], button: opts.button ?? "left", force: forces[i], ...base, buttons: opts.buttons ?? 1 });
      await sleep(16);
    }
    const l = pts[pts.length - 1];
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: l[0], y: l[1], button: opts.button ?? "left", clickCount: 1, force: 0, ...base });
  }

  // ---- 1. pen pressure ----
  const forces = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];
  const penPts = forces.map((_, i) => [cx - 200 + i * 30, cy - 150]);
  const before = (await strokes()).length;
  await penDrag(penPts, forces);
  await until(async () => (await strokes()).length > before, 3000);
  const ps = (await lastStroke())?.points.map((p) => p.p) ?? [];
  console.log(`  pen stroke pressures stored: [${ps.join(", ")}]`);
  const near = (a, b) => Math.abs(a - b) < 0.01;
  check("pen pressures 0.2..0.9 stored in the stroke", ps.length === forces.length && forces.every((f, i) => near(ps[i], f)), `[${ps.join(", ")}]`);

  await page.mouse.move(cx - 200, cy - 80);
  await page.mouse.down();
  await page.mouse.move(cx + 20, cy - 80, { steps: 8 });
  await page.mouse.up();
  await until(async () => (await strokes()).length > before + 1, 3000);
  const mp = (await lastStroke())?.points.map((p) => p.p) ?? [];
  console.log(`  mouse stroke pressures stored: [${[...new Set(mp)].join(", ")}] over ${mp.length} points`);
  check("mouse stores 0.5", mp.length > 1 && mp.every((p) => p === 0.5), `${mp.length} points`);

  // eraser end: CDP's pen with buttons=32 (the eraser bit of PointerEvent.buttons)
  const penStrokeId = (await strokes()).find((s) => s.points.length === forces.length)?.id;
  const nBefore = (await strokes()).length;
  await penDrag([[cx - 200 - 5, cy - 150], [cx - 140, cy - 150], [cx - 80, cy - 150]], [0.5, 0.5, 0.5], { buttons: 32 });
  await sleep(400);
  let erased = !(await strokes()).some((s) => s.id === penStrokeId);
  let eraserHow = "CDP pen buttons=32";
  if (!erased) {
    // CDP may drop the eraser bit; then send the pointer events the browser makes for an eraser end
    eraserHow = "synthetic PointerEvent button 5, buttons 32 (CDP Input.dispatchMouseEvent drops buttons=32: probe gave buttons 1)";
    await page.evaluate(
      (pts) => {
        const c = document.getElementById("canvas");
        // a synthetic pointer is not an active pointer, so capture would throw; a real eraser end captures fine
        c.setPointerCapture = () => {};
        const ev = (type, x, y, buttons) => new PointerEvent(type, { pointerId: 9, pointerType: "pen", clientX: x, clientY: y, button: type === "pointermove" ? -1 : 5, buttons, pressure: 0.5, bubbles: true });
        c.dispatchEvent(ev("pointerdown", pts[0][0], pts[0][1], 32));
        for (const p of pts.slice(1)) c.dispatchEvent(ev("pointermove", p[0], p[1], 32));
        c.dispatchEvent(ev("pointerup", pts[pts.length - 1][0], pts[pts.length - 1][1], 0));
      },
      [[cx - 205, cy - 150], [cx - 140, cy - 150], [cx - 80, cy - 150]],
    );
    await sleep(400);
    erased = !(await strokes()).some((s) => s.id === penStrokeId);
  }
  const added = (await strokes()).length - nBefore + (erased ? 1 : 0);
  check("pen eraser end erases", erased && added === 0, eraserHow);

  // ---- 4. pressure 0 on the first sample ----
  const zf = [0, 0.3, 0.35, 0.4, 0.45];
  const n4 = (await strokes()).length;
  await penDrag(zf.map((_, i) => [cx - 200 + i * 30, cy + 40]), zf);
  await until(async () => (await strokes()).length > n4, 3000);
  const zp = (await lastStroke())?.points.map((p) => p.p) ?? [];
  console.log(`  zero-first pen stroke pressures stored: [${zp.join(", ")}]`);
  check("pen with pressure 0 on its first sample starts at the next real pressure, no 0.5 blob", zp.length >= 2 && near(zp[0], 0.3) && !zp.includes(0.5), `[${zp.join(", ")}]`);

  // ---- 2. two devices in the same second ----
  const phone = wsClient(token, { role: "phone", clientId: "phone_r3w", sessionId });
  await phone.hello();
  const st0 = await state();
  const pageId = st0.currentPageId;
  // page coordinates of the phone stroke: a horizontal line across the lower part of the page
  const aspect = st0.pages.find((p) => p.id === pageId).aspect;
  const py = Math.round((1000 / aspect) * 0.8);
  const phonePts = Array.from({ length: 12 }, (_, i) => ({ x: 150 + i * 60, y: py, p: 0.6, t: Date.now() % 1e6 }));
  const phoneId = "st_phone_r3w";
  const webStart = [cx - 100, cy + 120];
  const webPts = Array.from({ length: 12 }, (_, i) => [webStart[0] + i * 18, webStart[1] + Math.sin(i / 2) * 20]);
  const t0 = Date.now();
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: webPts[0][0], y: webPts[0][1], pointerType: "pen", force: 0, button: "none" });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: webPts[0][0], y: webPts[0][1], button: "left", clickCount: 1, force: 0.5, pointerType: "pen" });
  let shotMid = null;
  let midPixel = null;
  for (let i = 1; i < 12; i++) {
    phone.send({ v: 1, type: "stroke.progress", id: phoneId, pageId, tool: "pen", color: "#0040DD", width: 6, points: phonePts.slice(i - 1, i + 1) });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: webPts[i][0], y: webPts[i][1], button: "left", buttons: 1, force: 0.5, pointerType: "pen" });
    await sleep(60);
    if (i === 8) {
      // mid-stroke: the page shows the phone's ink in progress, and the phone has the page's progress
      await sleep(80);
      shotMid = join(SHOTS, "r3w-input-midstroke.png");
      await page.screenshot({ path: shotMid });
      midPixel = await page.evaluate(
        (pt) => {
          const app = window.livepad.app;
          const vp = app.canvas.vp;
          const c = document.getElementById("canvas");
          const r = c.getBoundingClientRect();
          const x = Math.round((vp.ox + pt.x * vp.scale) * devicePixelRatio);
          const y = Math.round((vp.oy + pt.y * vp.scale) * devicePixelRatio);
          const d = app.canvas.flat().getContext("2d").getImageData(x, y, 1, 1).data;
          return { rgb: [d[0], d[1], d[2]], at: [r.x + x / devicePixelRatio, r.y + y / devicePixelRatio] };
        },
        phonePts[4],
      );
    }
  }
  const phoneSawProgress = phone.msgs.filter((m) => m.type === "stroke.progress").length;
  phone.send({ v: 1, type: "stroke.add", stroke: { id: phoneId, pageId, tool: "pen", color: "#0040DD", width: 6, points: phonePts } });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: webPts[11][0], y: webPts[11][1], button: "left", clickCount: 1, force: 0, pointerType: "pen" });
  const elapsed = Date.now() - t0;
  const blue = midPixel && midPixel.rgb[2] > 150 && midPixel.rgb[0] < 80;
  check("mid-stroke screenshot shows the phone's ink in progress on the page", blue, `pixel ${midPixel?.rgb} at phone point 5; ${shotMid}`);
  check("the phone received the page's stroke.progress while it drew", phoneSawProgress > 0, `${phoneSawProgress} messages`);
  await until(async () => (await strokes()).some((s) => s.id === phoneId), 3000);
  const webStroke = (await strokes()).slice(-2).find((s) => s.id !== phoneId);
  await until(() => phone.msgs.some((m) => m.type === "op" && m.op?.type === "stroke.add" && m.op.stroke?.id === webStroke?.id), 3000);
  const pageHas = (await strokes()).some((s) => s.id === phoneId) && !!webStroke;
  const phoneHas = phone.msgs.some((m) => m.type === "op" && m.op?.type === "stroke.add" && m.op.stroke?.id === webStroke?.id);
  // the phone's own stroke comes back in the state it gets on a fresh hello
  const phone2 = wsClient(token, { role: "phone", clientId: "phone_r3w_b", sessionId });
  await phone2.hello();
  const fresh = phone2.msgs.find((m) => m.type === "state")?.state;
  const freshHasBoth = !!fresh?.strokes?.some((s) => s.id === phoneId) && !!fresh?.strokes?.some((s) => s.id === webStroke?.id);
  check("both strokes in the state both clients hold", pageHas && phoneHas && freshHasBoth, `drawn within ${elapsed} ms; page has phone stroke ${pageHas}, phone got page stroke ${phoneHas}, server state has both ${freshHasBoth}`);
  phone.close();
  phone2.close();

  // ---- 3. trackpad ----
  const vp = () => page.evaluate(() => ({ ...window.livepad.app.canvas.vp }));
  const n3 = (await strokes()).length;
  const v0 = await vp();
  await page.mouse.move(cx, cy);
  await page.mouse.wheel({ deltaX: 30, deltaY: 80 });
  await sleep(200);
  const v1 = await vp();
  check("wheel pans", Math.abs(v1.oy - (v0.oy - 80)) < 0.5 && Math.abs(v1.ox - (v0.ox - 30)) < 0.5 && v1.scale === v0.scale, `oy ${v0.oy.toFixed(1)} -> ${v1.oy.toFixed(1)}, ox ${v0.ox.toFixed(1)} -> ${v1.ox.toFixed(1)}`);
  const px = cx + 60;
  const pyy = cy - 40;
  const toPage = (v, x, y) => ({ x: (x - box.x - v.ox) / v.scale, y: (y - box.y - v.oy) / v.scale });
  const under0 = toPage(v1, px, pyy);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: px, y: pyy, deltaX: 0, deltaY: -120, modifiers: 2 });
  await sleep(200);
  const v2 = await vp();
  const under1 = toPage(v2, px, pyy);
  check("ctrl-wheel zooms about the pointer", v2.scale > v1.scale * 1.2 && Math.hypot(under1.x - under0.x, under1.y - under0.y) < 0.5, `scale ${v1.scale.toFixed(3)} -> ${v2.scale.toFixed(3)}; page point under pointer moved ${Math.hypot(under1.x - under0.x, under1.y - under0.y).toFixed(2)} units`);
  check("neither draws", (await strokes()).length === n3, `${n3} strokes before and after`);

  check("no console errors on the page", logs.length === 0, logs.slice(0, 3).join(" | "));
} catch (e) {
  await fail(e);
}

await browser.close();
srv.stop();
writeFileSync(join(SHOTS, "..", "..", "..", "web", "e2e", ".tmp", "input-results.json"), JSON.stringify(results, null, 1));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
