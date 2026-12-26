// Walks through the overlay view at its usual sizes with a fake desktop host, a picture at every step.
// Usage: OUT=<dir> E2E_PORT=7862 ONLY=1,2 node web/e2e/walk-overlay.mjs  (web/dist built)
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { desktopHost as host, house, launch, openPage, sleep, slowServer, until } from "./walk-lib.mjs";

const OUT = process.env.OUT ?? "walk";
mkdirSync(OUT, { recursive: true });
const only = process.env.ONLY?.split(",");
const want = (n) => !only || only.includes(n);
const srv = await slowServer(Number(process.env.E2E_PORT ?? 7862));
const browser = await launch();
const shot = async (p, name) => {
  await p.screenshot({ path: join(OUT, `${name}.png`) });
  if (p.errors.length) console.log(`${name}: ${p.errors.splice(0).slice(0, 3).join(" | ")}`);
};
const click = (p, sel) => p.click(sel).catch((e) => console.log(`click ${sel}: ${e.message.split("\n")[0]}`));

/** Something behind the window, so see-through can be judged. */
const behind = () => document.documentElement.style.setProperty("background", "repeating-linear-gradient(45deg,#cfd8dc 0 14px,#eceff1 14px 28px)", "important");

const open = async (sid, { w = 480, h = 360, capture = "ok", dark = false, bare = false } = {}) => {
  const p = await openPage(browser, srv, { w, h, dark, path: `/?view=overlay&session=${sid}`, before: bare ? undefined : host, beforeArgs: [capture] });
  if (!bare) await p.evaluate(behind);
  return p;
};
const hover = async (p) => {
  await p.mouse.move(30, 150);
  await p.mouse.move(60, 160);
  await sleep(300);
};

const steps = {
  1: async () => {
    const sid = await srv.session("Bus stop at night", "market-day");
    for (const [n, w, h] of [["480", 480, 360], ["240", 240, 180], ["320", 320, 240], ["720", 720, 540]]) {
      for (const dark of [false, true]) {
        const p = await open(sid, { w, h, dark });
        if (n === "480" && !dark) {
          await shot(p, "o1-480-rest-empty");
          await house(p);
          await sleep(4500);
        }
        await p.mouse.move(w + 50, h + 50);
        await hover(p);
        await shot(p, `o1-${n}-${dark ? "dark" : "light"}-bar`);
        await click(p, '[data-ctl="colour"]');
        await sleep(250);
        await shot(p, `o1-${n}-${dark ? "dark" : "light"}-colour`);
        await p.keyboard.press("Escape");
        if (await p.$eval(".lp-ov-more", (e) => !e.hidden)) {
          await click(p, ".lp-ov-more");
          await sleep(250);
          await shot(p, `o1-${n}-${dark ? "dark" : "light"}-more`);
          await click(p, '.lp-ov-drop [data-ctl="sizes"]');
          await sleep(250);
          await shot(p, `o1-${n}-${dark ? "dark" : "light"}-sizes`);
        }
        await p.browserContext().close();
      }
    }
  },
  // Send, with the picture taken, refused, slow, never, and the upload failing
  2: async () => {
    for (const capture of ["ok", "refused", "slow", "never", "upload"]) {
      const sid = await srv.session(`Send ${capture}`, "market-day");
      const p = await open(sid, { capture: capture === "upload" ? "ok" : capture });
      if (capture === "upload") {
        await p.setRequestInterception(true);
        p.on("request", (r) => (r.method() === "PUT" ? r.abort() : r.continue()));
      }
      await house(p);
      await hover(p);
      await click(p, '[data-ctl="send"]');
      await sleep(300);
      await shot(p, `o2-${capture}-0.3s`);
      await until(async () => !(await p.evaluate(() => window.livepadOverlay.view.sending)), 9000);
      await sleep(250);
      await shot(p, `o2-${capture}-after`);
      if (capture === "ok") {
        await p.mouse.move(470, 355);
        await sleep(300);
        await srv.cmd("ai", { sid, state: "received", text: "Reading the page" });
        await sleep(200);
        await shot(p, "o2-received");
        await srv.cmd("ai", { sid, state: "done", text: "The roof is flat now. The man at the back needs a decision: hat on or off?" });
        await sleep(200);
        await shot(p, "o2-done");
      }
    }
  },
  // the computer goes away; no token; click-through; live off
  3: async () => {
    const sid = await srv.session("Away", "market-day");
    const p = await open(sid);
    await house(p);
    await srv.down();
    await sleep(2500);
    await hover(p);
    await shot(p, "o3-gone");
    await click(p, '[data-ctl="send"]');
    await sleep(500);
    await shot(p, "o3-gone-send");
    await house(p, 0.7, 0.6, 0.08);
    await srv.up();
    await until(() => p.evaluate(() => window.livepadOverlay.conn.connected), 9000);
    await sleep(500);
    await hover(p);
    await shot(p, "o3-back");
    await click(p, ".lp-ov-more");
    await sleep(200);
    await click(p, '.lp-ov-drop [data-ctl="clickThrough"]');
    await sleep(250);
    await shot(p, "o3-clickthrough");
    const q = await openPage(browser, srv, { w: 480, h: 360, paired: false, path: "/?view=overlay", before: host, beforeArgs: ["ok"] });
    await shot(q, "o3-no-token");
    const small = await open(sid, { w: 240, h: 180 });
    await small.evaluate(() => window.livepadHost.setClickThrough(true));
    await sleep(200);
    await shot(small, "o3-clickthrough-240");
  },
};
for (const [n, f] of Object.entries(steps)) {
  if (!want(n)) continue;
  console.log(`--- ${n}`);
  try {
    await f();
  } catch (e) {
    console.log(`step ${n} stopped: ${e.stack}`);
  }
}
await browser.close();
await srv.down();
