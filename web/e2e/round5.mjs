// Round 5 W: the new screens driven in a headless browser against the stub server, with a picture of each
// at 1280 and 420 wide, light and dark (docs/reports/shots/r5w-*).
// Run: npm run build (in server and web), then `E2E_PORT=7799 node e2e/round5.mjs [part ...]`.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { checker, PORT, SHOTS } from "./lib.mjs";
import { draw, house, launch, openPage, sleep, slowServer, until } from "./walk-lib.mjs";

const { results, check } = checker();
const only = process.argv.slice(2);
const want = (p) => only.length === 0 || only.includes(p);
mkdirSync(SHOTS, { recursive: true });
let srv = await slowServer(PORT);
// a mic that hears a tone, and nobody asked for leave
const browser = await launch(["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"]);
// a script that stops half way leaves nothing running
process.on("uncaughtException", async (e) => {
  console.log(`STOPPED ${e.stack}`);
  for (const [i, p] of (await browser.pages()).entries()) await p.screenshot({ path: join(SHOTS, "..", "..", "..", "web", "e2e", ".tmp", `stopped-${i}.png`) }).catch(() => {});
  for (const c of browser.browserContexts()) for (const p of await c.pages()) await p.screenshot({ path: join(SHOTS, "..", "..", "..", "web", "e2e", ".tmp", "stopped.png") }).catch(() => {});
  await browser.close();
  await srv.down();
  process.exit(1);
});

const sizes = [[1280, 800], [420, 860]];
const seen = [];
/** The same scene at both sizes, light and dark. `scene` gets a fresh page, already joined to [sid]. */
async function shots(name, sid, scene, { clean = async () => {} } = {}) {
  for (const [w, h] of sizes)
    for (const dark of [false, true]) {
      const page = await openPage(browser, srv, { w, h, dark, sid });
      await until(() => page.evaluate(() => !!window.livepad?.conn?.state), 5000);
      await scene(page, { w, dark });
      await sleep(350);
      await page.screenshot({ path: join(SHOTS, `r5w-${name}-${w}${dark ? "-dark" : ""}.png`) });
      seen.push(...page.errors);
      await clean(page);
      await page.browserContext().close();
    }
}
const state = (page, f) => page.evaluate(f);
const right = (page, sel) => page.$eval(sel, (el) => {
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
});
const pick = (page, id) => page.click(`.lp-menu-open [data-menu="${id}"]`);
const menuIds = (page) => page.$$eval(".lp-menu-open [data-menu]", (l) => l.map((x) => x.dataset.menu));

/** A picture dropped on the canvas, as the browser reports one from the Finder. */
const drop = (page, { names = ["photo.png"], type = "image/png", at = [0.5, 0.4], over = false } = {}) =>
  page.evaluate(async (names, type, at, over) => {
    const dt = new DataTransfer();
    for (const [i, name] of names.entries()) {
      const c = document.createElement("canvas");
      c.width = 640;
      c.height = 420;
      const g = c.getContext("2d");
      const sky = g.createLinearGradient(0, 0, 0, 420);
      sky.addColorStop(0, i ? "#dfe9d8" : "#cfdde8");
      sky.addColorStop(1, "#f3ead9");
      g.fillStyle = sky;
      g.fillRect(0, 0, 640, 420);
      g.fillStyle = i ? "#6c8a5e" : "#4d6a7c";
      g.beginPath();
      g.moveTo(0, 420);
      g.lineTo(200, 150);
      g.lineTo(330, 300);
      g.lineTo(450, 190);
      g.lineTo(640, 420);
      g.fill();
      g.fillStyle = "#e9a15b";
      g.beginPath();
      g.arc(500, 90, 34, 0, 7);
      g.fill();
      const blob = type.startsWith("image/") ? await new Promise((r) => c.toBlob(r, type)) : "words";
      dt.items.add(new File([blob], name, { type }));
    }
    const el = document.querySelector("#canvas");
    const r = el.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + r.width * at[0], clientY: r.top + r.height * at[1] };
    el.dispatchEvent(new DragEvent("dragover", o));
    // a drag held still keeps saying so, as the browser does
    if (over) window.setInterval(() => el.dispatchEvent(new DragEvent("dragover", o)), 50);
    if (!over) el.dispatchEvent(new DragEvent("drop", o));
  }, names, type, at, over);

const titles = ["Kitchen plan", "Checkout, three steps", "Logo marks", "Garden beds", "Map of the trip"];
const ids = [];
for (const [i, t] of titles.entries()) ids.push(await srv.session(t, i === 1 || i === 2 ? "Shop" : undefined));
for (const id of ids) {
  const p = await openPage(browser, srv, { sid: id });
  await house(p, 0.4 + 0.05 * ids.indexOf(id), 0.45);
  await sleep(200);
  await p.browserContext().close();
}
await sleep(1500);

if (want("menus")) {
  const page = await openPage(browser, srv, { w: 1280, h: 800, sid: ids[0] });
  // the name, edited where it is
  await page.click("#title");
  check("a click on the design's name turns it into a field with all of it selected", await page.$eval(".topbar .lp-edit", (i) => i.value === "Kitchen plan" && i.selectionEnd === i.value.length));
  await page.keyboard.type("Kitchen");
  await page.keyboard.press("Enter");
  check("Enter saves the name", await until(() => state(page, () => window.livepad.conn.state.title === "Kitchen" && document.querySelector("#title").textContent === "Kitchen"), 3000));
  await page.click("#title");
  await page.keyboard.type("Nope");
  await page.keyboard.press("Escape");
  check("Escape keeps the old one", (await page.$eval("#title", (e) => e.textContent)) === "Kitchen");
  // pages
  await page.click("#page-menu");
  check("a page's menu leaves out what it cannot do", (await menuIds(page)).join() === "rename,add,duplicate,export,clear,delete", (await menuIds(page)).join());
  await pick(page, "duplicate");
  await until(() => state(page, () => window.livepad.conn.state.pages.length === 2), 3000);
  check("a copy of the page has its ink, and opens", await until(() => state(page, () => ((s) => s.currentPageId === s.pages[1].id && s.strokes.filter((x) => x.pageId === s.currentPageId).length === 2)(window.livepad.conn.state)), 3000));
  await right(page, ".pages [data-page]:nth-child(1)");
  await pick(page, "delete");
  await until(() => state(page, () => window.livepad.conn.state.pages.length === 1), 3000);
  await page.click("#page-menu");
  await pick(page, "delete");
  check("deleting the only page leaves a blank one", await until(() => state(page, () => ((s) => s.pages.length === 1 && s.strokes.length === 0)(window.livepad.conn.state)), 3000));
  await page.click(".lp-toast-action");
  check("Undo brings the page back with its ink, and opens it", await until(() => state(page, () => ((s) => s.strokes.filter((x) => x.pageId === s.currentPageId).length === 2)(window.livepad.conn.state)), 3000));
  // the design
  await right(page, "#title");
  await pick(page, "delete");
  check("deleting the open design opens another", await until(() => state(page, () => window.livepad.conn.state.title !== "Kitchen"), 4000));
  await until(() => page.$(".lp-toast-action"), 3000);
  await page.click(".lp-toast-action");
  check("Undo brings the design back and opens it", await until(() => state(page, () => window.livepad.conn.state.title === "Kitchen"), 4000));
  await page.click("#canvas", { button: "right" });
  check("the empty canvas has its own menu", (await menuIds(page)).includes("insert"), (await menuIds(page)).join());
  await page.keyboard.press("Escape");
  check("no ink from a right-click", await state(page, () => ((s) => s.strokes.filter((x) => x.pageId === s.currentPageId).length)(window.livepad.conn.state)) === 2);
  seen.push(...page.errors);
  await page.browserContext().close();

  await shots("main", ids[1], async () => {});
  await shots("design-menu", ids[1], (p) => p.click("#title-menu"));
  await shots("page-menu", ids[1], (p) => p.click("#page-menu"));
  await shots("rename", ids[1], (p) => p.click("#title"));
  await shots("new-design", ids[1], (p) => p.click("#new-design"));
  await shots("pages", ids[1], async (p) => {
    await p.click("#lp-more");
    await pick(p, "pages");
    await sleep(700);
  });
}

if (want("gallery")) {
  const open = async (p) => {
    await p.click("#gallery");
    await until(() => p.$(".lp-card"), 4000);
    await sleep(500);
  };
  const page = await openPage(browser, srv, { w: 1280, h: 800, sid: ids[1] });
  await open(page);
  await page.type("#lp-gallery-search", "shop logo");
  check("search narrows the cards", (await page.$$(".lp-card")).length === 1);
  await page.$eval("#lp-gallery-search", (i) => {
    i.value = "";
    i.dispatchEvent(new window.Event("input"));
  });
  await page.focus(`[data-session="${ids[3]}"]`);
  await page.keyboard.press("Delete");
  check("the Delete key deletes the card in focus", await until(async () => !(await page.$(`[data-card="${ids[3]}"]`)), 3000));
  await page.click("#lp-trash");
  check("it is in the Trash", !!(await until(() => page.$(`[data-trash="${ids[3]}"]`), 3000)));
  await page.click(`[data-trash="${ids[3]}"] [data-action="restore"]`);
  await until(async () => !(await page.$(`[data-trash="${ids[3]}"]`)), 3000);
  await page.click("#lp-trash-back");
  check("Restore brings it back", !!(await until(() => page.$(`[data-card="${ids[3]}"]`), 3000)));
  await page.click(`[data-card="${ids[3]}"] .lp-name-btn`);
  await page.keyboard.type("Beds");
  await page.keyboard.press("Enter");
  check("a card's title is edited in place, and the card does not open", (await until(async () => (await page.$eval(`[data-card="${ids[3]}"] .lp-name-btn`, (e) => e.textContent)) === "Beds", 3000)) && !!(await page.$("#lp-gallery:not([hidden])")), await page.$eval(`[data-card="${ids[3]}"] .lp-caption`, (e) => e.outerHTML.slice(0, 200)));
  await page.click("#lp-select");
  for (const i of [2, 3]) await page.click(`[data-session="${ids[i]}"]`);
  await page.click("#lp-delete-selected");
  check("several go together", await until(async () => !(await page.$(`[data-card="${ids[2]}"]`)) && !(await page.$(`[data-card="${ids[3]}"]`)), 4000));
  await page.click(".lp-toast-action");
  check("and come back together", await until(async () => (await page.$(`[data-card="${ids[2]}"]`)) && (await page.$(`[data-card="${ids[3]}"]`)), 4000));
  seen.push(...page.errors);
  await page.browserContext().close();

  await shots("gallery", ids[1], open);
  await shots("gallery-menu", ids[1], async (p) => {
    await open(p);
    await right(p, `[data-card="${ids[2]}"]`);
  });
  await shots("gallery-select", ids[1], async (p) => {
    await open(p);
    await p.click("#lp-select");
    await p.click(`[data-session="${ids[2]}"]`);
  });
  await shots("gallery-move", ids[1], async (p) => {
    await open(p);
    await p.click(`[data-card="${ids[2]}"] [data-action="menu"]`);
    await pick(p, "move");
    await until(() => p.$(".lp-move"), 3000);
  });
  const gone = await srv.session("Old idea");
  await srv.api(`/api/sessions/${gone}`, { method: "DELETE" });
  await srv.api(`/api/sessions/${ids[4]}`, { method: "DELETE" });
  await shots("trash", ids[1], async (p) => {
    await open(p);
    await p.click("#lp-trash");
    await sleep(400);
  });
  await srv.api(`/api/sessions/${ids[4]}/restore`, { method: "POST" });
}

if (want("pictures")) {
  const sid = await srv.session("Postcard");
  const page = await openPage(browser, srv, { w: 1280, h: 800, sid });
  await drop(page, { at: [0.5, 0.35] });
  const img = () => state(page, () => window.livepad.conn.state.images?.[0] ?? null);
  const first = await until(img, 5000);
  check("a dropped picture is on the page where it was let go", !!first && Math.abs(first.x - 500) < 5, JSON.stringify(first));
  await sleep(300);
  check("and in hand, with its box", await page.$eval(".lp-pic", (e) => !e.hidden));
  const box = await page.$eval(".lp-pic", (e) => e.getBoundingClientRect().toJSON());
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 40, { steps: 5 });
  await page.mouse.up();
  const moved = await until(async () => ((i) => i.x > first.x + 20 && i)(await img()), 3000);
  check("dragged, it moves", !!moved);
  const b2 = await page.$eval(".lp-pic-se", (e) => e.getBoundingClientRect().toJSON());
  await page.mouse.move(b2.x + 16, b2.y + 16);
  await page.mouse.down();
  await page.mouse.move(b2.x - 60, b2.y - 40, { steps: 5 });
  await page.mouse.up();
  check("a corner resizes it in proportion", await until(async () => ((i) => i.w < moved.w - 20 && Math.abs(i.w / i.h - moved.w / moved.h) < 0.02)(await img()), 3000));
  await page.keyboard.press("ArrowLeft");
  check("an arrow key nudges it", await until(async () => (await img()).x !== moved.x, 2000));
  await page.keyboard.down("Meta");
  await page.keyboard.press("d");
  await page.keyboard.up("Meta");
  check("a copy with the keyboard", await until(() => state(page, () => window.livepad.conn.state.images.length === 2), 3000));
  await page.keyboard.press("Delete");
  check("Delete removes the one in hand", await until(() => state(page, () => window.livepad.conn.state.images.length === 1), 3000));
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
  check("right-click takes a picture up and opens its menu", (await menuIds(page)).includes("delete") && (await page.$eval(".lp-pic", (e) => !e.hidden)), (await menuIds(page)).join());
  await page.keyboard.press("Escape");
  await draw(page, [[0.45, 0.8]]);
  check("a tap beside it puts it down and leaves no dot", await state(page, () => window.livepad.conn.state.strokes.length === 0 && document.querySelector(".lp-pic").hidden));
  await draw(page, [[0.4, 0.4], [0.6, 0.4]]);
  check("then the pen draws over it", await until(() => state(page, () => window.livepad.conn.state.strokes.length === 1), 2000));
  await drop(page, { names: ["notes.txt"], type: "text/plain" });
  check("a file that is no picture says so", (await until(() => page.$eval(".lp-toast", (e) => e.textContent).catch(() => null), 2000)) === "That file is not a picture.");
  const pages = await state(page, () => window.livepad.conn.state.pages.length);
  check("a picture never makes a page or a design", pages === 1 && (await state(page, () => window.livepad.conn.state.title)) === "Postcard");
  // Clear takes pictures too, also with no ink
  await page.click("#page-menu");
  await pick(page, "clear");
  check("Clear page takes the pictures with the ink", await until(() => state(page, () => window.livepad.conn.state.images.length === 0 && window.livepad.conn.state.strokes.length === 0), 3000));
  // a design from a picture
  await page.click("#new-design");
  await drop(page, {});
  check("New design takes a dropped picture as its start", await until(() => state(page, () => ((s) => s.title !== "Postcard" && s.images?.length === 1 && s.images[0].w > 500)(window.livepad.conn.state)), 6000));
  check("and is named by its date", /\d/.test(await state(page, () => window.livepad.conn.state.title)));
  seen.push(...page.errors);
  await page.browserContext().close();

  const sid2 = await srv.session("Postcard");
  const p2 = await openPage(browser, srv, { w: 1280, h: 800, sid: sid2 });
  await house(p2, 0.5, 0.65, 0.1);
  await drop(p2, { at: [0.5, 0.35] });
  await until(() => state(p2, () => window.livepad.conn.state.images?.length === 1), 5000);
  await p2.browserContext().close();
  await shots("picture", sid2, async (p) => {
    await p.evaluate(() => window.livepadFeatures.pictures.select(window.livepad.conn.state.images[0].id));
  });
  await shots("drop", sid2, (p) => drop(p, { over: true }));
}

if (want("mic")) {
  const sid = await srv.session("Talk");
  const page = await openPage(browser, srv, { w: 1280, h: 800, sid });
  await page.click("#mic");
  const hearing = () => page.$eval("#mic-line", (e) => (e.hidden ? "" : e.dataset.hearing));
  check("the mic hears sound and says so", (await until(async () => (await hearing()) === "hearing", 4000)) !== null, await hearing());
  check("sound with no words for 6 s says so", (await until(async () => (await hearing()) === "noWords", 9000)) !== null, await page.$eval("#mic-line", (e) => e.textContent));
  await page.click("#close-transcript");
  check("the transcript closes", await page.$eval(".talk", (e) => e.hidden));
  await srv.cmd("hear", { text: "make the roof a bit steeper and put a", final: false });
  check("words show beside the mic with the transcript closed", !!(await until(async () => (await page.$eval("#mic-line", (e) => e.textContent)).startsWith("make the roof"), 3000)));
  await page.click("#mic-line");
  check("a click on them opens the transcript", !(await page.$eval(".talk", (e) => e.hidden)));
  await page.click("#mic");
  check("off again, the line goes", (await until(async () => (await hearing()) === "", 6000)) !== null);
  seen.push(...page.errors);
  await page.browserContext().close();
  for (const [name, text] of [["mic-words", "make the roof a bit steeper and put a door on the left side"], ["mic-hearing", ""]])
    await shots(name, sid, async (p) => {
      await p.click("#mic");
      await until(() => p.$eval("#mic-line", (e) => e.dataset.hearing === "hearing"), 4000);
      if (text) await srv.cmd("hear", { text, final: false });
      await sleep(300);
    }, { clean: (p) => p.click("#mic").then(() => sleep(200)) });
}

if (want("popout")) {
  const sid = await srv.session("Talk");
  for (const dark of [false, true]) {
    const p = await openPage(browser, srv, { w: 420, h: 560, dark, sid, path: "/?view=overlay" });
    await until(() => p.evaluate(() => !!window.livepadOverlay?.conn?.state), 5000);
    await house(p, 0.5, 0.45);
    const was = await p.$eval("#canvas", (e) => e.getBoundingClientRect().height);
    await srv.cmd("say", { sid: await p.evaluate(() => window.livepadOverlay.conn.state.id), id: "seg_pop", text: "make the roof a bit steeper and put a door on the left", final: false });
    await until(() => p.$eval("#mic-line", (e) => !e.hidden), 3000);
    await sleep(300);
    if (!dark) check("in the pop out the words have a row under the page", (await p.$eval("#canvas", (e) => e.getBoundingClientRect().height)) === was - 44 && (await p.$eval("#mic-line", (e) => e.textContent)).startsWith("make the roof"));
    await p.screenshot({ path: join(SHOTS, `r5w-popout-420${dark ? "-dark" : ""}.png`) });
    seen.push(...p.errors);
    await p.browserContext().close();
  }
}

if (want("sliders")) {
  const sid = await srv.session("Lighthouse");
  const page = await openPage(browser, srv, { w: 1280, h: 800, sid });
  await page.evaluate(() => document.querySelector("#live").getAttribute("aria-checked") === "false" && document.querySelector("#live").click());
  await house(page, 0.5, 0.45);
  const steer = () => state(page, () => window.livepad.conn.state.steers?.[0]);
  check("the mood row comes with the first options", !!(await until(async () => (await steer())?.sliders.length === 4, 12000)), JSON.stringify((await steer())?.sliders.map((x) => x.low)));
  await sleep(1500);
  const row = (i) => page.evaluateHandle((n) => document.querySelectorAll(".steer-mood .steer-row")[n], i);
  const at = async (i, f) => {
    const b = await (await (await row(i)).$("input")).boundingBox();
    return [b.x + 8 + (b.width - 16) * f, b.y + b.height / 2];
  };
  await page.mouse.click(...(await at(0, 0.9)));
  const s1 = await until(async () => ((x) => x.sliders[0].touched && x)(await steer()), 3000);
  check("a slider moves and keeps his value", s1 && Math.abs(s1.sliders[0].value - 90) < 4, String(s1?.sliders[0].value));
  // the AI wants other words while the pointer is on the panel
  const words = () => page.$$eval(".steer-mood .steer-low", (l) => l.map((e) => e.textContent).join());
  const before = await words();
  await page.mouse.move(...(await at(1, 0.5)));
  const now = await steer();
  await srv.cmd("steer", { sid, steer: { ...now, sliders: now.sliders.map((x, i) => (i === 1 ? { ...x, id: "sl_new", low: "still", high: "stormy", value: 80, read: 80 } : x)) } });
  const changed = await until(async () => (await steer()).sliders.some((x) => x.low === "still"), 4000);
  check("a swapped slider waits while the pointer is on the panel", changed && (await words()) === before, `${before} / ${await words()}`);
  await page.mouse.move(300, 300);
  check("and comes in when it leaves", !!(await until(async () => (await words()).includes("still"), 3000)), await words());
  check("the one he moved keeps its place", (await words()).startsWith("calm"));
  const inp = await (await row(0)).$("input");
  const c = await inp.boundingBox();
  await page.mouse.click(c.x + c.width * 0.88, c.y + c.height / 2, { clickCount: 2 });
  check("a double click resets it", !!(await until(async () => !(await steer()).sliders[0].touched, 3000)));
  await (await (await row(1)).$(".steer-lock")).click();
  check("the lock locks", !!(await until(async () => (await steer()).sliders[1].locked, 3000)));
  await page.click("#steer-more");
  await page.type(".steer-own input", "more like a 70s poster");
  await page.keyboard.press("Enter");
  check("his own words become a slider", !!(await until(async () => (await steer()).sliders.some((x) => x.custom), 4000)), JSON.stringify((await steer()).sliders.map((x) => x.high)));
  seen.push(...page.errors);
  await page.browserContext().close();
  await shots("sliders", sid, async () => sleep(400));
  await shots("sliders-more", sid, async (p) => p.click("#steer-more"));
  await shots("made-with", sid, async (p) => {
    const o = await until(() => p.evaluate(() => window.livepad.conn.state.rounds.at(-1)?.options.find((x) => x.steer)?.id), 4000);
    await right(p, `[data-option="${o}"]`);
    await pick(p, "made");
  });
}

if (want("layers")) {
  const sid = await srv.session("Cabin");
  const page = await openPage(browser, srv, { w: 1280, h: 800, sid });
  await house(page, 0.45, 0.5);
  await until(() => state(page, () => window.livepad.conn.state.rounds.at(-1)?.options.every((o) => o.status === "ready")), 12000);
  await page.click('[data-slot="1"]');
  await until(() => state(page, () => window.livepad.conn.state.layers?.length === 2), 4000);
  await draw(page, [[0.62, 0.35], [0.7, 0.28], [0.78, 0.35], [0.7, 0.42], [0.62, 0.35]]);
  const opacity = () => page.$eval(".lp-old-ink", (e) => Number(window.getComputedStyle(e).opacity));
  await sleep(1300);
  const vals = [];
  for (let i = 0; i < 30; i++) {
    vals.push(await opacity());
    await sleep(100);
  }
  check("old ink ebbs between about 20 and 55 %", Math.min(...vals) < 0.26 && Math.max(...vals) > 0.48 && Math.max(...vals) <= 0.56, `${Math.min(...vals).toFixed(2)}..${Math.max(...vals).toFixed(2)}`);
  const b = await page.$eval("#canvas", (e) => e.getBoundingClientRect().toJSON());
  await page.mouse.move(b.x + 300, b.y + 500);
  await page.mouse.down();
  await page.mouse.move(b.x + 340, b.y + 505, { steps: 4 });
  await sleep(500);
  check("and holds low while the pen is down", Math.abs((await opacity()) - 0.2) < 0.02, String(await opacity()));
  await page.mouse.up();
  await sleep(700);
  check("and for a second after", Math.abs((await opacity()) - 0.2) < 0.02);
  const chipText = () => page.$eval("#clear-ink", (e) => (e.hidden ? "" : e.textContent));
  check("Clear old ink is there", (await chipText()) === "Clear old ink");
  await page.click("#clear-ink");
  check("and turns into Show old ink, with nothing erased", !!(await until(async () => (await chipText()) === "Show old ink", 3000)) && (await state(page, () => window.livepad.conn.state.strokes.length)) === 4);
  await page.click("#clear-ink");
  await page.click("#layers-btn");
  const names = () => page.$$eval(".lp-layer-name", (l) => l.map((e) => e.textContent).join());
  check("Layers, newest on top", (await names()) === "New ink,Ink, round 1,Picked option", await names());
  await right(page, ".lp-layer:nth-child(2)");
  await pick(page, "merge");
  check("old ink brought into the new ink", !!(await until(async () => (await names()) === "Ink,Picked option", 3000)), await names());
  await page.click("#undo");
  await until(async () => (await names()).includes("round 1"), 3000);
  check("and back with Undo", (await names()).includes("round 1"));
  seen.push(...page.errors);
  await drop(page, { at: [0.25, 0.8] });
  await until(() => state(page, () => window.livepad.conn.state.images?.length === 1), 4000);
  await page.browserContext().close();
  await shots("layers", sid, async (p) => {
    await p.click("#layers-btn");
    await sleep(900);
  });
  const still = await openPage(browser, srv, { w: 1280, h: 800, sid });
  await still.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await sleep(500);
  const o1 = await still.$eval(".lp-old-ink", (e) => window.getComputedStyle(e).opacity);
  await sleep(700);
  check("with Reduce Motion it is still, at 35 %", o1 === "0.35" && o1 === (await still.$eval(".lp-old-ink", (e) => window.getComputedStyle(e).opacity)), o1);
  await still.screenshot({ path: join(SHOTS, "r5w-layers-still-1280.png") });
  await still.browserContext().close();
}

if (want("settings")) {
  const open = async (p) => {
    await p.click("#lp-more");
    await pick(p, "settings");
    await until(() => p.$("#lp-mic-test"), 3000);
    await sleep(600);
  };
  const page = await openPage(browser, srv, { w: 1280, h: 800, sid: ids[0] });
  await open(page);
  check("themes are System, Light, Dark", (await page.$$eval('[data-setting="theme"] button', (l) => l.map((e) => e.textContent).join())) === "System,Light,Dark");
  const before = (await (await srv.api("/api/sessions")).json()).length;
  await page.click("#lp-mic-test");
  const line = () => page.$eval(".lp-mic-test .mic-line", (e) => (e.hidden ? "" : e.dataset.hearing));
  check("the mic test shows the level", !!(await until(async () => (await line()) === "hearing", 5000)), await line());
  await srv.cmd("hear", { text: "one two three", final: false });
  check("and the words", !!(await until(async () => (await page.$eval(".lp-mic-test .mic-words", (e) => e.textContent)) === "one two three", 3000)));
  await page.click("#lp-mic-test");
  check("and keeps nothing", (await (await srv.api("/api/sessions")).json()).length === before && (await state(page, () => window.livepad.conn.state.segments.length)) === 0);
  seen.push(...page.errors);
  await page.browserContext().close();
  await shots("settings", ids[0], open);
  await shots("settings-foot", ids[0], async (p) => {
    await open(p);
    await p.$eval("#lp-settings .lp-sheet-body", (e) => (e.scrollTop = e.scrollHeight));
  });
}

if (want("none")) {
  await srv.down();
  process.env.E2E_NONE = "1";
  srv = await slowServer(PORT);
  const sid = await srv.session("No keys");
  const page = await openPage(browser, srv, { w: 1280, h: 800, sid });
  await page.click("#mic");
  check("with no speech-to-text the mic does not turn on, and says why", (await page.$eval("#mic", (e) => e.getAttribute("aria-pressed"))) === "false" && (await page.$eval("#need-keys", (e) => e.textContent)).startsWith("The mic here needs a Deepgram key."));
  check("with no pictures one line says so, and the sliders are away", !!(await page.$("#no-pictures")) && (await page.$eval("#steer", (e) => e.hidden)));
  seen.push(...page.errors);
  await page.browserContext().close();
  await shots("none", sid, (p) => p.click("#mic"));
}

check("no errors in the browser's console", seen.length === 0, [...new Set(seen)].slice(0, 4).join(" | "));
await browser.close();
await srv.down();
const bad = results.filter((r) => !r.ok);
console.log(`${results.length - bad.length}/${results.length} passed`);
process.exit(bad.length ? 1 : 0);
