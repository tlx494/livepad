// Checks of the round 4 refinement (brief row Y): what one person meets on the page and over another app.
// Usage: E2E_PORT=7863 node web/e2e/refine.mjs   (server and web built; stub providers, no spend)
import { checker } from "./lib.mjs";
import { canvasBox, desktopHost, draw, house, launch, openPage, slowServer, sleep, until } from "./walk-lib.mjs";

const { results, check } = checker();
const srv = await slowServer(Number(process.env.E2E_PORT ?? 7863));
const browser = await launch();
const only = process.env.ONLY?.split(",");
const steps = {};
const strokes = (page) => page.evaluate(() => window.livepad.conn.state.strokes.length);
const joined = (page) => until(() => page.evaluate(() => !!window.livepad?.conn?.state), 8000);

steps.touch = async () => {
  const sid = await srv.session("Touch");
  const page = await openPage(browser, srv, { w: 420, h: 860, touch: true, sid });
  await joined(page);
  const cdp = await page.createCDPSession();
  const b = await canvasBox(page);
  const P = (x, y, id = 1) => ({ x: b.x + b.width * x, y: b.y + b.height * y, id });
  const touch = (type, ...touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  const view = () => page.evaluate(() => ({ ...window.livepad.app.canvas.vp }));
  const v0 = JSON.stringify(await view());
  await touch("touchStart", P(0.3, 0.4));
  for (let i = 1; i <= 8; i++) await touch("touchMove", P(0.3 + i * 0.04, 0.4));
  await touch("touchEnd");
  await sleep(250);
  check("one finger draws a line", (await strokes(page)) === 1);
  check("one finger does not move the page", JSON.stringify(await view()) === v0);
  await touch("touchStart", P(0.3, 0.6, 1));
  await touch("touchStart", P(0.3, 0.6, 1), P(0.6, 0.6, 2));
  for (let i = 1; i <= 8; i++) await touch("touchMove", P(0.3 - i * 0.02, 0.6, 1), P(0.6 + i * 0.02, 0.6, 2));
  await touch("touchEnd");
  await sleep(250);
  check("two fingers zoom", JSON.stringify(await view()) !== v0);
  check("two fingers leave no ink", (await strokes(page)) === 1);
};

const text = (page, sel) => page.$eval(sel, (e) => (e.hidden ? "" : (e.innerText ?? e.textContent))).catch(() => "");
const visible = (page, sel) => page.$eval(sel, (e) => e.getClientRects().length > 0).catch(() => false);
const long = "Two changes made: the roof is flat now, and the light comes from the left. The wall behind him is brick, which fights with the sign, so it is plain in option two. The man at the back needs a decision: hat on or off?";

steps.away = async () => {
  const sid = await srv.session("Away");
  const page = await openPage(browser, srv, { sid });
  await joined(page);
  await house(page);
  await sleep(300);
  await srv.down();
  await until(() => visible(page, "#lp-offline"), 6000);
  const inLane = await page.evaluate(() => document.getElementById("lane").contains(document.getElementById("lp-offline")));
  check("the offline line is in the lane, not over the page", inLane, await text(page, "#lp-offline"));
  await page.click("#send");
  check("Send says it did not go", /Not sent/.test(await text(page, ".lp-popover")), await text(page, ".lp-popover"));
  await page.keyboard.press("Escape");
  const live = await page.$eval("#live", (e) => e.getAttribute("aria-checked"));
  await page.click("#live");
  check("the Live switch moves at once", (await page.$eval("#live", (e) => e.getAttribute("aria-checked"))) !== live);
  await draw(page, [[0.3, 0.8], [0.6, 0.8]]);
  await page.click("#undo");
  check("undo takes the line back at once", (await strokes(page)) === 2);
  await page.click("#redo");
  check("redo brings it back at once", (await strokes(page)) === 3);
  const kept = await page.evaluate(() => JSON.parse(window.sessionStorage.getItem("livepad.outbox") ?? "{}").items?.length ?? 0);
  check("what waits is kept for a reload", kept === 4, `${kept} waiting`);
  await srv.up();
  await page.evaluate((t) => localStorage.setItem("livepad.token", t), srv.token);
  await page.reload();
  await joined(page);
  await until(async () => (await strokes(page)) === 3, 4000);
  check("after a reload the computer has the line drawn while it was away", (await strokes(page)) === 3, `${await strokes(page)} strokes`);
};

steps.unpaired = async () => {
  const real = srv.token;
  srv.token = "0".repeat(64);
  const page = await openPage(browser, srv, {});
  srv.token = real;
  await until(() => visible(page, "#lp-offline"), 4000);
  const t = await text(page, "#lp-offline");
  check("a refused browser says so first, with the way to pair", /no longer paired/.test(t) && (await visible(page, '#lp-offline a[href="/pair"]')), t);
};

steps.answer = async () => {
  const sid = await srv.session("Answer");
  for (const [w, h] of [[1440, 900], [412, 915]]) {
    const page = await openPage(browser, srv, { sid, w, h });
    await joined(page);
    await srv.cmd("ai", { sid, state: "done", text: long });
    await until(() => visible(page, "#claude-all"), 3000);
    await page.click("#claude-all");
    const full = await text(page, ".claude-full");
    check(`the whole AI answer can be read at ${w} px`, full === long);
    await page.keyboard.press("Escape");
    await srv.cmd("ai", { sid, state: "done", text: "Done." });
    await sleep(300);
    check(`a short answer has no Read all at ${w} px`, !(await visible(page, "#claude-all")));
  }
};

steps.notice = async () => {
  const sid = await srv.session("Notice");
  const page = await openPage(browser, srv, { sid });
  await joined(page);
  await srv.cmd("notice", { sid, level: "warn", text: "Options failed: the GPU did not answer." });
  await sleep(300);
  const over = await page.evaluate(() => {
    const a = document.querySelector(".lp-toast").getBoundingClientRect();
    return { bottom: a.bottom, stage: document.querySelector(".stage").getBoundingClientRect().top };
  });
  check("a notice sits in the top bar, clear of the page", over.bottom <= over.stage, JSON.stringify(over));
};

steps.transcript = async () => {
  const sid = await srv.session("Transcript");
  const page = await openPage(browser, srv, { sid });
  await joined(page);
  const t = Date.now();
  for (let i = 0; i < 30; i++) await srv.cmd("say", { sid, id: `seg_${i}`, text: "there is one man standing at the back with his hat down", final: true, t0: t + i * 9000 });
  await sleep(400);
  const at = () => page.$eval("#transcript", (e) => [Math.round(e.scrollTop), e.scrollHeight - e.clientHeight]);
  const end = await at();
  check("new words keep the end in view", end[1] > 0 && end[1] - end[0] <= 2, end.join(" of "));
  await page.$eval("#transcript", (e) => (e.scrollTop = 0));
  await srv.cmd("say", { sid, id: "seg_p", text: "still being", final: false });
  await srv.cmd("say", { sid, id: "seg_p", text: "still being said", final: true, t0: t + 400000 });
  await sleep(300);
  check("new words leave someone reading the top alone", (await at())[0] === 0);
};

steps.strip = async () => {
  const sid = await srv.session("Strip");
  const page = await openPage(browser, srv, { sid });
  await joined(page);
  await house(page);
  const ready = () => page.evaluate(() => document.querySelectorAll(".strip .thumb img").length);
  await until(async () => (await ready()) === 3, 15000);
  await page.evaluate(() => {
    window.__img = document.querySelector('.thumb[data-slot="1"] img');
    document.querySelector('.thumb[data-slot="2"]').focus();
  });
  await srv.cmd("say", { sid, id: "seg_1", text: "make the roof flat", final: true });
  await srv.cmd("notice", { sid, level: "info", text: "A notice" });
  await sleep(300);
  check("other messages leave the pictures and the focus alone", await page.evaluate(() => window.__img.isConnected && document.activeElement?.dataset.slot === "2"));
  await page.evaluate(() => window.livepad.conn.send({ v: 1, type: "live.set", on: false }));
  await page.click('.thumb[data-slot="2"] .refine');
  await until(() => page.evaluate(() => window.livepad.conn.state.rounds.at(-1).mode === "refine" && window.livepad.conn.state.rounds.at(-1).options[0].status === "ready"), 8000);
  await sleep(300);
  const after = await page.evaluate(() => ({ n: document.querySelectorAll(".strip .thumb img").length, two: document.querySelector('.thumb[data-slot="2"]')?.dataset.option, id: window.livepad.conn.state.rounds.at(-1).options[0].id }));
  check("a refine changes its own option and keeps the others", after.n === 3 && after.two === after.id, JSON.stringify(after));
};

steps.panels = async () => {
  const sid = await srv.session("Panels", "market-day");
  const page = await openPage(browser, srv, { sid });
  await joined(page);
  await page.evaluate(() => window.livepadFeatures.gallery.open());
  await until(() => page.$(`[data-card="${sid}"]`), 4000);
  await page.click(`[data-card="${sid}"] [data-action="menu"]`);
  await page.click('.lp-menu-open [data-menu="delete"]');
  await until(() => page.$(".lp-toast-action"), 3000);
  check("deleting the open design offers Undo", /^Deleted/.test(await text(page, ".lp-toast")), await text(page, ".lp-toast"));
  await page.click(".lp-toast-action"); // the names further down belong to its project
  check("and Undo opens it again", !!(await until(() => page.evaluate((id) => window.livepad.conn.state?.id === id, sid), 4000)));
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.livepadFeatures.exporter.open());
  await page.click('[data-export="image"]');
  await sleep(150);
  check("Option only says what it needs", /No option is under/.test(await text(page, ".lp-toast")));
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.livepadFeatures.names.open());
  await until(() => page.$("#lp-name-new"), 4000);
  for (const n of ["Bus", "Shelter", "Lamp", "Road", "Man at the back", "Juggling Woman"]) {
    await page.$eval("#lp-name-new", (e) => (e.value = ""));
    await page.type("#lp-name-new", n);
    await page.keyboard.press("Enter");
    await sleep(350);
  }
  const seen = await page.evaluate(() => {
    const r = document.activeElement.closest("[data-name]");
    const b = r?.getBoundingClientRect();
    return { name: r?.dataset.name, inView: !!b && b.top >= 0 && b.bottom <= window.innerHeight };
  });
  check("a new name is in view, ready for its look", seen.name === "Juggling Woman" && seen.inView, JSON.stringify(seen));
};

steps.overlay = async () => {
  const line = (p) => text(p, ".lp-ov-line");
  const open = async (capture, size = {}) => {
    const sid = await srv.session(`Overlay ${capture}`);
    const p = await openPage(browser, srv, { w: 480, h: 360, ...size, path: `/?view=overlay&session=${sid}`, before: desktopHost, beforeArgs: [capture] });
    await until(() => p.evaluate(() => !!window.livepadOverlay?.conn?.state), 8000);
    await p.mouse.move(60, 150);
    await sleep(300);
    return { p, sid };
  };
  const { p, sid } = await open("ok");
  await p.click('[data-ctl="send"]');
  await until(async () => /Sent for AI/.test(await line(p)), 4000);
  check("overlay: Send says it went", /Sent for AI/.test(await line(p)), await line(p));
  await srv.cmd("ai", { sid, state: "done", text: long });
  await until(async () => (await line(p)) === long, 3000);
  check("overlay: the AI answer is there to read", (await line(p)) === long);
  const r = await open("refused");
  await r.p.click('[data-ctl="send"]');
  await until(async () => /without/.test(await line(r.p)), 4000);
  check("overlay: a refused picture blames the permission", /Allow screen recording/.test(await line(r.p)), await line(r.p));
  const u = await open("ok");
  await u.p.setRequestInterception(true);
  u.p.on("request", (q) => (q.method() === "PUT" ? q.abort() : q.continue()));
  await u.p.click('[data-ctl="send"]');
  await until(async () => /without/.test(await line(u.p)), 4000);
  check("overlay: a failed upload does not blame the permission", /did not reach/.test(await line(u.p)), await line(u.p));
  const n = await open("never");
  await n.p.click('[data-ctl="send"]');
  await until(async () => /without/.test(await line(n.p)), 9000);
  check("overlay: a picture that never comes is called late", /longer than 6 s/.test(await line(n.p)), await line(n.p));
  const s = await open("ok", { w: 240, h: 180 });
  const fits = await s.p.evaluate(() => {
    const b = document.querySelector(".lp-ov-bar");
    const r2 = b.getBoundingClientRect();
    return { fits: b.scrollWidth <= b.clientWidth + 1 && r2.left >= 0 && r2.right <= window.innerWidth, shown: [...b.querySelectorAll("button")].filter((x) => x.getClientRects().length).map((x) => x.dataset.tool ?? x.dataset.ctl ?? "more") };
  });
  check("overlay: the bar fits the smallest window", fits.fits, JSON.stringify(fits.shown));
  await s.p.click(".lp-ov-more");
  await sleep(250);
  const drop = await s.p.$eval(".lp-ov-drop", (e) => {
    const d = e.getBoundingClientRect();
    return d.left >= 0 && d.right <= window.innerWidth && d.bottom <= window.innerHeight;
  });
  check("overlay: the More row fits the smallest window", drop);
  await srv.down();
  await until(async () => /not answering/.test(await line(p)), 5000);
  check("overlay: says when the computer is away", /not answering/.test(await line(p)), await line(p));
  await p.click('[data-ctl="send"]');
  await sleep(200);
  check("overlay: Send while it is away says it did not go", /Not sent/.test(await line(p)), await line(p));
  await srv.up();
};

for (const [name, run] of Object.entries(steps)) {
  if (only && !only.includes(name)) continue;
  console.log(`\n${name}`);
  try {
    await run();
  } catch (e) {
    check(`${name} ran to the end`, false, String(e?.stack ?? e).split("\n").slice(0, 3).join(" "));
  }
}
await browser.close();
await srv.down();
const bad = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - bad} of ${results.length} passed`);
process.exit(bad ? 1 : 0);
