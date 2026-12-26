/* global DOMException */
/* global navigator */
// Walks through the web client as a person would and takes a picture at every step, to look at.
// Usage: OUT=<dir> E2E_PORT=7861 ONLY=1,2 node web/e2e/walk.mjs  (web/dist built)
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { draw, house, launch, openPage, sleep, slowServer, until } from "./walk-lib.mjs";

const OUT = process.env.OUT ?? "walk";
mkdirSync(OUT, { recursive: true });
const only = process.env.ONLY?.split(",");
const want = (n) => !only || only.includes(n);
const srv = await slowServer(Number(process.env.E2E_PORT ?? 7861));
const browser = await launch(["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"]);
const shot = async (p, name) => {
  await p.screenshot({ path: join(OUT, `${name}.png`) });
  if (p.errors.length) console.log(`${name}: ${p.errors.splice(0).slice(0, 3).join(" | ")}`);
};
const click = (p, sel) => p.click(sel).catch((e) => console.log(`click ${sel}: ${e.message.split("\n")[0]}`));
const state = (p, fn) => p.evaluate(`(${fn})(window.livepad.conn.state)`);

const steps = {
  // first open ever, no computer
  1: async () => {
    const p = await openPage(browser, srv, { paired: false });
    await shot(p, "1a-first");
    await house(p);
    await click(p, '[data-tool="highlighter"]');
    await draw(p, [[0.4, 0.6], [0.6, 0.6]]);
    await click(p, "#style");
    await sleep(250);
    await shot(p, "1b-highlighter-style");
    await click(p, '[data-tool="pen"]');
    await click(p, "#style");
    await sleep(250);
    await shot(p, "1c-pen-style");
    await click(p, '.swatch[data-color="#FF3B30"]');
    await p.keyboard.press("Escape");
    await draw(p, [[0.42, 0.3], [0.5, 0.25], [0.58, 0.3]]);
    await click(p, '[data-tool="eraser"]');
    await draw(p, [[0.5, 0.2], [0.5, 0.3]]);
    await shot(p, "1d-erased");
    await click(p, "#undo");
    await sleep(100);
    console.log("1 undo after erase brings back:", await state(p, (s) => s.strokes.length));
    await shot(p, "1e-undo");
    for (const [n, sel] of [["live", "#live"], ["title", "#title"], ["examine", '[data-tool="examine"]'], ["mic", "#mic"]]) {
      await click(p, sel);
      await sleep(250);
      await shot(p, `1f-${n}`);
      await p.keyboard.press("Escape");
    }
    await p.reload();
    await sleep(500);
    await shot(p, "1g-reload");
    const q = await openPage(browser, srv, { paired: false, w: 412, h: 915, touch: true });
    await shot(q, "1h-phone");
  },
  // pairing: a wrong code; the computer not running; going away while drawing and coming back
  2: async () => {
    const real = srv.token;
    srv.token = "0".repeat(64);
    const p = await openPage(browser, srv, {});
    srv.token = real;
    await sleep(2500);
    await shot(p, "2a-wrong-token");
    const sid = await srv.session("Bus stop at night", "market-day");
    const q = await openPage(browser, srv, { sid });
    await house(q);
    await srv.down();
    await draw(q, [[0.3, 0.8], [0.6, 0.8]]);
    await sleep(400);
    await shot(q, "2b-just-gone");
    await sleep(3500);
    await shot(q, "2c-gone");
    await click(q, "#send");
    await click(q, "#live");
    await click(q, "#undo");
    await sleep(400);
    await shot(q, "2d-gone-send-live-undo");
    await click(q, "#gallery");
    await sleep(600);
    await shot(q, "2e-gone-gallery");
    await q.evaluate(() => window.livepadFeatures.actions.openSettings());
    await sleep(600);
    await shot(q, "2f-gone-settings");
    await q.keyboard.press("Escape");
    await q.reload().catch(() => {});
    await srv.up();
    const r = await openPage(browser, srv, { sid });
    await house(r);
    await srv.down();
    await draw(r, [[0.3, 0.8], [0.6, 0.8]]);
    await srv.up();
    await until(() => r.evaluate(() => window.livepad.conn.connected), 12000);
    await sleep(600);
    console.log("2 strokes after return:", await state(r, (s) => s.strokes.length));
    await shot(r, "2g-back");
  },
  // speech
  3: async () => {
    const sid = await srv.session("Bus stop at night", "market-day");
    const p = await openPage(browser, srv, { sid });
    await shot(p, "3a-empty");
    await click(p, "#mic");
    await sleep(800);
    await shot(p, "3b-mic-on-silent");
    await srv.cmd("say", { sid, id: "seg_1", text: "a bus shelter with a flickering", final: false });
    await sleep(200);
    await shot(p, "3c-partial");
    await srv.cmd("say", { sid, id: "seg_1", text: "a bus shelter with a flickering light and nobody under it", final: true });
    await house(p);
    const t = Date.now();
    for (let i = 0; i < 24; i++) await srv.cmd("say", { sid, id: `seg_l${i}`, text: ["the road is wet and the light comes from the left", "make the roof flatter", "there is one man standing at the back with his hat down and he should look like he has been there a while"][i % 3], final: true, t0: t + i * 9000 });
    await sleep(400);
    await shot(p, "3d-long");
    await p.$eval("#transcript", (e) => (e.scrollTop = 0));
    await sleep(100);
    await srv.cmd("say", { sid, id: "seg_x", text: "one more line while he reads the top", final: true, t0: t + 300000 });
    await sleep(200);
    console.log("3 scroll after a new line while reading the top:", await p.$eval("#transcript", (e) => [e.scrollTop, e.scrollHeight - e.clientHeight]));
    await p.evaluate(() => document.querySelector('[data-segment="seg_1"] .text').focus());
    await srv.cmd("say", { sid, id: "seg_y", text: "another while he edits", final: true, t0: t + 310000 });
    await sleep(200);
    await shot(p, "3e-edit");
    await click(p, "#mic");
    await sleep(300);
    await shot(p, "3f-mic-off");
    const q = await openPage(browser, srv, { sid, before: () => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("denied", "NotAllowedError")); } });
    await click(q, "#mic");
    await sleep(300);
    await shot(q, "3g-mic-refused");
    const n = await openPage(browser, srv, { sid, before: () => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("none", "NotFoundError")); } });
    await click(n, "#mic");
    await sleep(300);
    await shot(n, "3h-mic-none");
  },
  // Live
  4: async () => {
    await srv.cmd("coldStarts", { ms: [35000, 37000, 39000] });
    await srv.cmd("knobs", { set: { coldMs: 12000, delayMs: 400, stepMs: 1500, fail: [] } });
    await srv.cmd("gpu", { state: "cold" });
    const sid = await srv.session("Bus stop at night", "market-day");
    const p = await openPage(browser, srv, { sid });
    await house(p);
    await sleep(1500);
    await shot(p, "4a-cold-1s");
    await sleep(6000);
    await shot(p, "4b-cold-7s");
    await until(() => state(p, (s) => s.rounds.some((r) => r.options.some((o) => o.status === "ready"))), 20000);
    await sleep(300);
    await shot(p, "4c-first-option");
    await until(() => state(p, (s) => s.rounds.at(-1).options.every((o) => o.status === "ready")), 20000);
    await sleep(300);
    await shot(p, "4d-all");
    await click(p, '.thumb[data-slot="1"]');
    await sleep(500);
    await shot(p, "4e-picked");
    await click(p, '.thumb[data-slot="0"]');
    await sleep(500);
    await shot(p, "4f-picked-other");
    await p.hover('.thumb[data-slot="0"]');
    await click(p, '.thumb[data-slot="0"] .refine');
    await sleep(900);
    await shot(p, "4g-refining");
    await sleep(3500);
    await shot(p, "4h-refined");
    await srv.cmd("knobs", { set: { fail: [1], coldMs: 0, stepMs: 400 } });
    await draw(p, [[0.3, 0.8], [0.6, 0.8]]);
    await sleep(6000);
    await shot(p, "4i-one-failed-later");
    const sid2 = await srv.session("Fails", "market-day");
    const q = await openPage(browser, srv, { sid: sid2 });
    await house(q);
    await sleep(4500);
    await shot(q, "4j-one-failed-first");
    await srv.cmd("knobs", { set: { fail: "all" } });
    const sid3 = await srv.session("All fail", "market-day");
    const r = await openPage(browser, srv, { sid: sid3 });
    await house(r);
    await sleep(4500);
    await shot(r, "4k-all-failed");
    await srv.cmd("knobs", { set: { fail: [] } });
    const back = await state(p, (s) => s.pages[0].underlay?.optionId ?? null);
    console.log("4 underlay now:", back);
    await shot(p, "4l-before-back");
    await srv.cmd("knobs", { set: { priceAud: 1.1 } });
    const sid4 = await srv.session("Cap", "market-day");
    const c = await openPage(browser, srv, { sid: sid4 });
    await house(c);
    await sleep(4500);
    await shot(c, "4m-cap");
    await click(c, "#spend");
    await sleep(250);
    await shot(c, "4n-cap-spend");
    await c.keyboard.press("Escape");
    await click(c, "#budget-extend");
    await sleep(500);
    await shot(c, "4o-extended");
    await srv.cmd("knobs", { set: { priceAud: 0 } });
    const off = await openPage(browser, srv, { sid: await srv.session("Live off", "market-day") });
    await click(off, "#live");
    await house(off);
    await sleep(2500);
    await shot(off, "4p-live-off");
  },
  // Send
  5: async () => {
    const sid = await srv.session("Landing page hero", "website");
    const p = await openPage(browser, srv, { sid });
    await click(p, "#send");
    await sleep(300);
    await shot(p, "5a-send-empty");
    await house(p);
    await sleep(3000);
    await click(p, "#send");
    await sleep(400);
    await shot(p, "5b-sent");
    await sleep(21000);
    await shot(p, "5c-no-answer");
    await srv.cmd("ai", { sid, state: "received" });
    await sleep(300);
    await shot(p, "5d-received");
    await srv.cmd("ai", { sid, state: "received", text: "Reading the roof first, then the two notes about the light from the left side of the page" });
    await sleep(300);
    await shot(p, "5e-working");
    await srv.cmd("ai", { sid, state: "done", text: "Two changes made: the roof is flat now, and the light comes from the left. The man at the back needs a decision: hat on or off?" });
    await sleep(300);
    await shot(p, "5f-done");
    const png = Buffer.from(await p.screenshot());
    await srv.api(`/api/sessions/${sid}/refs`, { method: "POST", body: png });
    await sleep(700);
    await shot(p, "5g-page-from-ai");
  },
  // pages, gallery, history, names, export, import, clear, settings
  6: async () => {
    const sid = await srv.session("Landing page hero", "website");
    const p = await openPage(browser, srv, { sid });
    const F = (a) => p.evaluate((x) => window.livepadFeatures[x] ? window.livepadFeatures[x].open() : window.livepadFeatures.actions[x](), a);
    for (const a of ["gallery", "pages", "history", "names", "exporter", "settings", "shortcuts"]) {
      await F(a);
      await sleep(700);
      await shot(p, `6a-empty-${a}`);
    }
    await p.keyboard.press("Escape");
    await click(p, "#lp-more");
    await sleep(250);
    await shot(p, "6b-menu");
    await p.keyboard.press("Escape");
    await house(p);
    await sleep(4500);
    await click(p, "#add-page");
    await sleep(400);
    await shot(p, "6c-second-page");
    await draw(p, [[0.3, 0.3], [0.6, 0.6]]);
    await F("pages");
    await sleep(700);
    await shot(p, "6d-pages");
    await click(p, '.lp-page:last-child [data-action="menu"]');
    await sleep(200);
    await shot(p, "6e-page-menu");
    await click(p, '.lp-menu-open [data-menu="rename"]');
    await sleep(200);
    await shot(p, "6f-rename");
    await p.keyboard.type("Roof close up");
    await p.keyboard.press("Enter");
    await sleep(400);
    await click(p, '.lp-page:last-child [data-action="menu"]');
    await click(p, '.lp-menu-open [data-menu="delete"]');
    await sleep(200);
    await shot(p, "6g-page-deleted");
    await F("gallery");
    await sleep(700);
    await click(p, `[data-card="${sid}"] [data-action="menu"]`);
    await sleep(200);
    await shot(p, "6h-gallery-actions");
    await click(p, '.lp-menu-open [data-menu="delete"]');
    await sleep(800);
    await shot(p, "6j-gallery-deleted-open-one");
    await click(p, ".lp-toast-action");
    await sleep(800);
    await click(p, "#lp-gallery-new");
    await sleep(200);
    await shot(p, "6k-gallery-new");
    await p.keyboard.press("Escape");
    await p.keyboard.press("Escape");
    await p.evaluate(() => window.livepad.conn.send({ v: 1, type: "page.select", pageId: window.livepad.conn.state.pages[0].id }));
    await sleep(300);
    await F("history");
    await sleep(700);
    await shot(p, "6l-history");
    await F("names");
    await sleep(400);
    await p.type("#lp-name-new", "Juggling Woman");
    await p.keyboard.press("Enter");
    await sleep(500);
    await shot(p, "6m-names");
    await F("exporter");
    await sleep(200);
    await click(p, '[data-export="image"]');
    await sleep(500);
    await shot(p, "6n-export-no-option");
    await p.keyboard.press("Escape");
    const input = await p.$("#lp-import-file");
    await input.uploadFile(new URL(import.meta.url).pathname);
    await sleep(500);
    await shot(p, "6o-import-not-image");
  },
  // sizes and themes of the main view
  7: async () => {
    const sid = await srv.session("Bus stop at night with a long name", "market-day");
    const p = await openPage(browser, srv, { sid });
    await house(p);
    await srv.cmd("say", { sid, id: "seg_1", text: "a bus shelter with a flickering light", final: true });
    await sleep(5000);
    for (const [n, w, h] of [["1440", 1440, 900], ["1024", 1024, 768], ["phone", 412, 915], ["phone-land", 915, 412]]) {
      for (const dark of [false, true]) {
        const q = await openPage(browser, srv, { sid, w, h, dark, touch: n.startsWith("phone") });
        await sleep(300);
        await shot(q, `7-${n}-${dark ? "dark" : "light"}`);
        await q.browserContext().close();
      }
    }
  },
  // Examine, pop out, back to the drawing alone, and the keyboard by itself
  8: async () => {
    const sid = await srv.session("Bus stop at night", "market-day");
    const p = await openPage(browser, srv, { sid });
    await house(p);
    await until(() => state(p, (s) => s.rounds.at(-1)?.options.every((o) => o.status === "ready")), 15000);
    await click(p, '.thumb[data-slot="1"]');
    await sleep(400);
    await click(p, '[data-tool="examine"]');
    await draw(p, [[0.35, 0.3], [0.65, 0.3], [0.65, 0.5], [0.35, 0.5], [0.35, 0.31]]);
    await sleep(500);
    await shot(p, "8a-examined");
    await srv.cmd("say", { sid, id: "seg_ex", text: "make this bit a flat roof", final: true });
    await sleep(5000);
    await shot(p, "8b-examine-round");
    await click(p, "#tally-chip .lp-icon-btn");
    await sleep(400);
    await shot(p, "8c-drawing-alone");
    await click(p, "#pop-out");
    await sleep(1500);
    await shot(p, "8d-popped-out");
    await click(p, "#pop-in");
    await sleep(500);
    await shot(p, "8e-popped-in");
    const k = await openPage(browser, srv, { sid });
    const order = [];
    for (let i = 0; i < 28; i++) {
      await k.keyboard.press("Tab");
      order.push(await k.evaluate(() => {
        const e = document.activeElement;
        return `${e.id || e.dataset.tool || e.dataset.slot || e.className || e.tagName}`;
      }));
    }
    console.log("8 tab order:", order.join(" > "));
    await shot(k, "8f-keyboard-focus");
    await k.focus("#lp-more");
    await k.keyboard.press("Enter");
    await k.keyboard.press("ArrowDown");
    await shot(k, "8g-keyboard-menu");
    await k.keyboard.press("Enter");
    await sleep(500);
    console.log("8 focus in Pages:", await k.evaluate(() => document.activeElement.id || document.activeElement.className));
    await k.keyboard.press("Escape");
    console.log("8 focus after Escape:", await k.evaluate(() => document.activeElement.id || document.activeElement.className));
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
  // a window left open would pull the next step's pages to its own design (session.follow)
  for (const c of browser.browserContexts()) if (c !== browser.defaultBrowserContext()) await c.close();
}
await browser.close();
await srv.down();
