// Round 8 W: the Keys screen, the first start, what goes wrong with a key, the public model's pace, Figtree,
// Scribble, the Send rule and About, driven in a headless browser against a server whose RunPod, Anthropic and
// Deepgram are pretend (keys-server.ts). No key is real and nothing leaves the computer.
// Run: npm run build (in server and web), then `E2E_PORT=7812 node e2e/keys.mjs [part ...]`.
import { mkdirSync, readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { agentOn, checker, PORT, SHOTS } from "./lib.mjs";
import { house, launch, openPage, sleep, slowServer, until } from "./walk-lib.mjs";

const { results, check } = checker();
const only = process.argv.slice(2);
const want = (p) => only.length === 0 || only.includes(p);
mkdirSync(SHOTS, { recursive: true });
const browser = await launch(["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"]);
let srv = null;
const REAL = { entry: "keys-server.ts", extra: { LIVEPAD_STT: "auto", LIVEPAD_STT_BIN: "/nonexistent", LIVEPAD_DIRECTOR: "", LIVEPAD_IMAGEGEN: "" }, agent: false };
const stop = async (e) => {
  console.log(`STOPPED ${e.stack}`);
  for (const c of browser.browserContexts()) for (const p of await c.pages()) await p.screenshot({ path: join(SHOTS, "../../../web/e2e/.tmp/stopped.png") }).catch(() => {});
  await browser.close();
  await srv?.down();
  process.exit(1);
};
process.on("uncaughtException", stop);
process.on("unhandledRejection", stop);

const KEYS = { runpod: "rpa_FAKEFAKEFAKEFAKEFAKEFAKE1a2b", anthropic: "sk-ant-FAKEFAKEFAKEFAKEFAKE9x8y", deepgram: "dgFAKEFAKEFAKEFAKEFAKE7c6d" };
const seen = [];
const shot = (p, name) => p.screenshot({ path: join(SHOTS, `r8w-${name}.png`) });
const ready = (p) => until(() => p.evaluate(() => !!window.livepad?.conn?.state), 8000);
const text = (p, sel) => p.$eval(sel, (e) => (e.hidden ? "" : e.innerText.replace(/\s+/g, " ").trim())).catch(() => "");
const card = (k) => `#lp-keys [data-key="${k}"]`;
const save = async (p, k, v) => {
  await p.click(`${card(k)} input`);
  await p.type(`${card(k)} input`, v);
  await p.click(`${card(k)} [data-act="save"]`);
  await until(() => p.$eval(card(k), (e) => !e.querySelector("button:disabled")), 8000);
  await sleep(150);
};
const setKey = (k, v) => srv.api(`/api/keys/${k}`, { method: "PUT", body: JSON.stringify({ key: v }) });
const done = async (p) => {
  seen.push(...p.errors);
  await p.browserContext().close();
};
const inside = (p, sel) => p.$eval(sel, (e) => {
  const r = e.getBoundingClientRect();
  return r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5 && e.scrollWidth <= e.clientWidth + 1;
});
/** The same scene light and dark, and in a phone-wide window. */
async function looks(name, sid, scene, sizes = [[1280, 800, false], [1280, 800, true], [420, 860, false]]) {
  for (const [w, h, dark] of sizes) {
    const p = await openPage(browser, srv, { w, h, dark, sid });
    await ready(p);
    await scene(p, { w, dark });
    await sleep(350);
    await shot(p, `${name}${w === 1280 ? "" : `-${w}`}${dark ? "-dark" : ""}`);
    await done(p);
  }
}

if (want("first") || want("keys") || want("remote") || want("trouble") || want("pace")) {
  srv = await slowServer(PORT, REAL);

  if (want("first")) {
    const p = await openPage(browser, srv, {});
    await ready(p);
    check("a stranger's first start: the page is there, no wizard", !!(await p.$("#canvas")) && !(await p.$(".lp-sheet:not([hidden])")));
    check("one quiet line says pictures need two keys", (await text(p, "#no-pictures")).startsWith("Pictures need two keys, RunPod and Anthropic."), await text(p, "#no-pictures"));
    const cover = await p.evaluate(() => {
      const [a, b] = ["#no-pictures", ".stage"].map((s) => document.querySelector(s).getBoundingClientRect());
      return a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;
    });
    check("it does not cover the page", !cover);
    check("nothing that does nothing: no Live, no spend, no Send", (await p.$$eval("#live, #send, #spend", (l) => l.filter((e) => !e.hidden).length)) === 0);
    await house(p);
    check("drawing works at once", (await p.evaluate(() => window.livepad.conn.state.strokes.length)) === 2);
    await p.click("#mic");
    check("the mic says what it needs, with a way to the Keys screen", (await text(p, "#need-keys")).includes("needs a Deepgram key") && !!(await p.$("#need-keys button")));
    await sleep(350);
    await shot(p, "mic-needs-key");
    await p.click("#need-keys button");
    check("and that opens it", await p.$eval("#lp-keys", (e) => !e.hidden));
    await p.keyboard.press("Escape");
    const was = await p.$eval(".stage", (e) => e.clientWidth);
    await p.click("#hide-keys-line");
    await sleep(200);
    check("put away, the page has the room", (await p.$eval(".stage", (e) => e.clientWidth)) > was && (await p.$eval(".strip", (e) => getComputedStyle(e).display)) === "none");
    await shot(p, "first-line-gone");
    await p.reload();
    await ready(p);
    await sleep(400);
    check("and it stays away", (await p.$eval(".strip", (e) => getComputedStyle(e).display)) === "none");
    await done(p);
    await looks("first", undefined, (q) => house(q, 0.45, 0.42));
  }

  if (want("keys")) {
    await looks("keys-empty", undefined, async (p) => {
      await p.click("#add-keys");
      await until(() => p.$(card("deepgram")), 4000);
    });
    const p = await openPage(browser, srv, {});
    await ready(p);
    await p.evaluate(() => {
      window.__sent = [];
      const open = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function (...a) {
        window.__sent.push(a[1]);
        return open.apply(this, a);
      };
    });
    await p.evaluate(() => window.livepadFeatures.actions.openSettings());
    await sleep(500);
    check("Settings has the Keys screen at the top, and says pictures are off", (await text(p, "#lp-keys-state")) === "Pictures are off");
    await p.click("#lp-open-keys");
    await until(() => p.$(card("runpod")), 4000);
    check("a first field has the keyboard", await p.evaluate(() => document.activeElement?.type === "password"));
    await save(p, "runpod", "rpa_wrong_key_123456");
    check("a refused key says so, and is not kept", (await text(p, card("runpod"))).includes("RunPod refused this key") && (await p.$eval(`${card("runpod")} input`, (e) => e.value)) === "");
    await shot(p, "keys-refused");
    await save(p, "runpod", KEYS.runpod);
    check("a good key says Works and shows its last four", /Works/.test(await text(p, card("runpod"))) && (await text(p, card("runpod"))).includes("Ends in 1a2b"), await text(p, card("runpod")));
    check("the top line counts down", (await text(p, "#lp-keys .lp-key-top")) === "Pictures need one more key, Anthropic.");
    await srv.cmd("how", { set: { anthropic: "no_credit" } });
    await save(p, "anthropic", KEYS.anthropic);
    check("a key with no credit is saved and says so, with the way to add some", (await text(p, card("anthropic"))).includes("Saved. The Anthropic account has no credit.") && !!(await p.$(`${card("anthropic")} [data-act="credit"]`)), await text(p, card("anthropic")));
    check("the top line asks for the credit, not for a cheer", (await text(p, "#lp-keys .lp-key-top")) === "Pictures need credit on the Anthropic account.", await text(p, "#lp-keys .lp-key-top"));
    await shot(p, "keys-no-credit");
    await srv.cmd("how", { set: { anthropic: "works", deepgram: "down" } });
    await p.click(`${card("anthropic")} [data-act="test"]`);
    await until(async () => /Works/.test(await text(p, card("anthropic"))), 4000);
    check("Test again clears it", /Works/.test(await text(p, card("anthropic"))) && !(await text(p, card("anthropic"))).includes("no credit"));
    await save(p, "deepgram", KEYS.deepgram);
    check("no answer: saved, but not checked", (await text(p, card("deepgram"))).includes("Saved, but not checked. Deepgram did not answer."));
    await shot(p, "keys-unchecked");
    check("pictures are on", (await text(p, "#lp-keys .lp-key-top")) === "Pictures are on.");
    const spill = await p.evaluate((all) => {
      const pile = [document.documentElement.outerHTML, JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), location.href, ...performance.getEntriesByType("resource").map((e) => e.name), ...[...document.querySelectorAll("input")].map((i) => i.value)].join("\n");
      return Object.values(all).filter((k) => pile.includes(k) || pile.includes(k.slice(4, 20)));
    }, KEYS);
    check("no key in the page, its storage, a URL or an address", spill.length === 0, spill.length ? "found" : "");
    check("no key in the server's log", !Object.values(KEYS).some((k) => srv.log.includes(k.slice(4, 24))));
    check("no key in the browser's console", !p.errors.join().includes("FAKE"));
    await srv.cmd("how", { set: { deepgram: "works" } });
    await p.click(`${card("anthropic")} [data-act="remove"]`);
    await sleep(200);
    await shot(p, "keys-remove");
    check("Remove says what stops, once", (await text(p, card("anthropic"))).includes("Pictures stop without it."));
    await p.click(`${card("anthropic")} [data-act="removeYes"]`);
    await until(() => p.$(`${card("anthropic")} input`), 4000);
    check("removed: the field is back, and the page is off again", (await until(async () => (await text(p, "#lp-keys .lp-key-top")) === "Pictures need one more key, Anthropic.", 3000)) !== null);
    await setKey("anthropic", KEYS.anthropic);
    check("a key set elsewhere shows here by itself", (await until(async () => (await text(p, card("anthropic"))).includes("Ends in 9x8y"), 4000)) !== null);
    await done(p);
    await looks("keys-set", undefined, async (q) => {
      await q.evaluate(() => window.livepadFeatures.actions.openKeys());
      await until(() => q.$(card("deepgram")), 4000);
      await sleep(400); // it slides in
      check(`the Keys screen fits its window (${q.viewport().width})`, await inside(q, "#lp-keys"));
    });
    await looks("keys-foot", undefined, async (q) => {
      await q.evaluate(() => window.livepadFeatures.actions.openKeys());
      await until(() => q.$(card("deepgram")), 4000);
      await q.$eval("#lp-keys .lp-sheet-body", (e) => (e.scrollTop = e.scrollHeight));
    }, [[1280, 800, false]]);
  }

  if (want("remote")) {
    const lan = Object.values(networkInterfaces()).flat().find((a) => a?.family === "IPv4" && !a.internal)?.address;
    if (!lan) console.log("SKIP another device: no local network address");
    else {
      for (const k of ["runpod", "anthropic", "deepgram"]) await srv.api(`/api/keys/${k}`, { method: "DELETE" });
      const p = await openPage(browser, { ...srv, base: `http://${lan}:${PORT}` }, { w: 420, h: 860 });
      await ready(p);
      check("another device: the line says where keys are set, with no button to a screen it cannot use", (await text(p, "#no-pictures")).startsWith("Pictures are off. Keys are set on the computer.") && !(await p.$("#add-keys")));
      await p.evaluate(() => window.livepadFeatures.actions.openKeys());
      await until(async () => (await text(p, "#lp-keys")).includes("Keys are set on the computer."), 4000);
      check("its Keys screen has no fields", (await text(p, "#lp-keys")).includes("Keys are set on the computer.") && (await p.$$("#lp-keys input")).length === 0, await text(p, "#lp-keys"));
      await sleep(400);
      await shot(p, "keys-elsewhere-420");
      await done(p);
    }
  }

  if (want("pace") || want("trouble")) for (const k of ["runpod", "anthropic"]) await setKey(k, KEYS[k]);

  if (want("pace")) {
    await srv.cmd("how", { set: { pictureMs: 5500, runpod: "works", anthropic: "works" } });
    const p = await openPage(browser, srv, { sid: await srv.session("First drawing") });
    await ready(p);
    check("with keys in place the empty strip names the public model's pace", (await text(p, ".thumbs")) === "Options land here 5 to 11 s after you lift the pen.", await text(p, ".thumbs"));
    await house(p);
    check("the first drawing starts pictures with nothing else to press", !!(await until(() => p.$(".thumb.pending .thumb-line"), 9000)));
    await sleep(1500);
    await shot(p, "pace-early");
    const width = () => p.$eval(".thumb-line", (e) => new DOMMatrix(getComputedStyle(e, "::after").transform).a).catch(() => 1);
    const a = await width();
    await sleep(1500);
    const b = await width();
    check("the line under a picture fills as it waits", a > 0.05 && b > a && b < 0.95, `${a.toFixed(2)} then ${b.toFixed(2)}`);
    check("no word about a GPU anywhere", !/GPU|warming|starting/i.test(await p.evaluate(() => document.body.innerText)));
    check("three pictures land", !!(await until(async () => (await p.$$(".thumb img")).length === 3 && !(await p.$(".thumb.pending")), 20000)));
    await sleep(400);
    await shot(p, "pace-done");
    await p.evaluate(() => window.livepadFeatures.actions.openSettings());
    await sleep(500);
    check("Settings has no GPU switches with the public model", !(await p.$('[data-setting="warmOnOpen"]')) && !(await p.$('[data-setting="secondGpu"]')));
    await done(p);
  }

  if (want("trouble")) {
    await srv.cmd("how", { set: { pictureMs: 400 } });
    const cases = [
      ["refused", { anthropic: "refused" }, "Anthropic refused its key.", "#trouble-keys"],
      ["credit", { runpod: "no_credit" }, "The RunPod account is out of credit.", "#trouble a"],
      ["down", { runpod: "down" }, "RunPod is not answering. Each new stroke tries again.", null],
      ["offline", { runpod: "down", anthropic: "down" }, "The computer has no internet. Check its connection.", null],
    ];
    for (const [name, how, says, way] of cases) {
      await srv.cmd("how", { set: { runpod: "works", anthropic: "works", ...how } });
      const p = await openPage(browser, srv, { sid: await srv.session(`Trouble ${name}`) });
      await ready(p);
      await p.evaluate(() => {
        window.__said = 0;
        const el = document.querySelector("#trouble");
        new MutationObserver((l) => l.some((m) => m.type === "childList") && window.__said++).observe(el, { childList: true });
      });
      await house(p, 0.4, 0.4);
      check(`${name}: says what happened and what to do`, (await until(async () => (await text(p, "#trouble")).startsWith(says), 25000)) !== null, await text(p, "#trouble"));
      check(`${name}: ${way ? "with the button for it" : "with no button, there is nothing to press"}`, way ? !!(await p.$(way)) : !(await p.$("#trouble .lp-outline")));
      await shot(p, `trouble-${name}`);
      if (name === "refused") {
        await house(p, 0.65, 0.4, 0.08);
        await sleep(6000);
        check("the next round does not say it again", (await p.evaluate(() => window.__said)) === 1 && !(await p.$(".lp-toast")), String(await p.evaluate(() => window.__said)));
        await p.click("#trouble-keys");
        await until(() => p.$(card("anthropic")), 4000);
        await sleep(300);
        check("the Keys screen it opens says the same", (await text(p, card("anthropic"))).includes("Anthropic refuses this key now."), await text(p, card("anthropic")));
        check("and the keyboard is in that key's field", await p.$eval(`${card("anthropic")} input`, (e) => e === document.activeElement));
        await shot(p, "keys-refused-now");
        await srv.cmd("how", { set: { anthropic: "works" } });
        await save(p, "anthropic", KEYS.anthropic);
        check("a new key clears the line", (await text(p, "#trouble")) === "");
        await p.keyboard.press("Escape");
        await house(p, 0.3, 0.7, 0.06);
        check("and pictures come again", !!(await until(async () => (await p.$$(".thumb img")).length > 0, 15000)));
      }
      await done(p);
    }
    await srv.cmd("how", { set: { runpod: "refused", anthropic: "works" } });
    for (const [w, h, dark] of [[420, 860, false], [1280, 800, true]]) {
      const p = await openPage(browser, srv, { w, h, dark, sid: await srv.session("Narrow trouble") });
      await ready(p);
      await house(p, 0.5, 0.4);
      await until(async () => (await text(p, "#trouble")).length > 0, 25000);
      await sleep(300);
      await shot(p, `trouble-refused-${w}${dark ? "-dark" : ""}`);
      await done(p);
    }
    const o = await openPage(browser, srv, { w: 420, h: 420, sid: await srv.session("Popped"), path: "/?view=overlay" });
    await until(() => o.evaluate(() => !!window.livepadOverlay?.conn?.state), 5000);
    await house(o, 0.5, 0.45);
    check("the pop out says it too, with the way out in words", (await until(async () => (await text(o, ".lp-ov-line")).startsWith("RunPod refused its key. Set a new one in Settings, Keys."), 25000)) !== null, await text(o, ".lp-ov-line"));
    await shot(o, "popout-trouble");
    await done(o);
    const sid = await srv.session("Speech key");
    const s = await openPage(browser, srv, { sid });
    await ready(s);
    await srv.cmd("notice", { sid, level: "warn", text: "Deepgram refused its key. Speech is off until deepgram.env holds a working one." });
    await sleep(300);
    const said = await text(s, ".lp-toast");
    check("a refused speech key: own words, no file name, and the Keys button", said.startsWith("Deepgram refused its key. Speech is off.") && !said.includes(".env") && said.endsWith("Keys"), said);
    await shot(s, "speech-refused");
    await done(s);
  }
  await srv.down();
}

if (want("mic") || want("send") || want("about") || want("popout")) {
  srv = await slowServer(PORT, { agent: false });

  if (want("send")) {
    const sid = await srv.session("Send");
    const p = await openPage(browser, srv, { sid });
    await ready(p);
    await house(p);
    await p.mouse.move(400, 400);
    await p.mouse.wheel({ deltaY: -300 });
    await sleep(300);
    const at = () => p.evaluate(() => JSON.stringify(window.livepad.app.canvas.vp));
    const before = await at();
    check("nobody to send to: no Send", await p.$eval("#send", (e) => e.hidden));
    await p.keyboard.down("Meta");
    await p.keyboard.press("Enter");
    await p.keyboard.up("Meta");
    await sleep(200);
    check("nor by the keyboard", (await p.evaluate(() => window.livepad.conn.state.claude)) === undefined);
    const off = await agentOn(srv.base, srv.token);
    check("a session connects: Send comes", (await until(() => p.$eval("#send", (e) => !e.hidden), 4000)) !== null);
    check("and the page has not moved", (await at()) === before, `${before} ${await at()}`);
    await shot(p, "send-there");
    off();
    check("it goes: Send goes, within 25 s", (await until(() => p.$eval("#send", (e) => e.hidden), 26000)) !== null);
    await done(p);
  }

  if (want("mic")) {
    const sid = await srv.session("Talk");
    const words = "make the roof a bit steeper and put a door on the left side";
    const p = await openPage(browser, srv, { sid });
    await ready(p);
    const place = () => p.$eval("#mic", (e) => Math.round(e.getBoundingClientRect().left));
    const was = await place();
    await p.click("#mic");
    await until(() => p.$eval("#mic-line", (e) => e.dataset.hearing === "hearing"), 5000);
    await srv.cmd("hear", { text: words, final: false });
    await sleep(900);
    const ink = () => p.$eval(".topbar .scribble", (c) => {
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 40) n++;
      return n;
    });
    check("Scribble draws beside the mic", (await ink()) > 200, String(await ink()));
    const order = await p.evaluate(() => [".topbar .mic-words", ".topbar .scribble", "#mic"].map((s) => document.querySelector(s).getBoundingClientRect()).map((r) => [Math.round(r.left), Math.round(r.right)]));
    check("words, then Scribble, then the mic, with nothing between", order[0][1] <= order[1][0] + 1 && order[1][1] <= order[2][0] + 9 && order[2][0] - order[1][1] < 12, JSON.stringify(order));
    check("the mic stays where it was", (await place()) === was);
    check("the typeface is Figtree, from the app itself", await p.evaluate(async () => {
      await document.fonts.ready;
      const f = [...document.fonts].filter((x) => x.family === "Figtree" && x.status === "loaded");
      return f.length > 0 && getComputedStyle(document.querySelector("#mic-line")).fontFamily.startsWith("Figtree");
    }));
    check("figures keep their width", await p.evaluate(() => {
      const c = document.createElement("span");
      c.style.cssText = "font-variant-numeric:tabular-nums;position:absolute;font-size:40px";
      document.body.append(c);
      const w = ["1111", "0000", "8888"].map((t) => ((c.textContent = t), c.getBoundingClientRect().width));
      c.remove();
      return Math.max(...w) - Math.min(...w) < 0.5;
    }));
    const from = await p.evaluate(() => [...new Set(performance.getEntriesByType("resource").map((e) => new URL(e.name).host))]);
    check("nothing on the page comes from another address", from.every((h) => h === `localhost:${PORT}`), from.join());
    await p.click("#mic");
    await sleep(200);
    await done(p);
    await looks("mic", sid, async (q) => {
      await q.click("#mic");
      await until(() => q.$eval("#mic-line", (e) => e.dataset.hearing === "hearing"), 5000);
      await srv.cmd("hear", { text: words, final: false });
      await sleep(1600);
    }, [[1280, 800, false], [1280, 800, true], [420, 860, false], [420, 860, true], [760, 1000, false], [900, 640, false]]);
    const still = await openPage(browser, srv, { sid });
    await still.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    await still.click("#mic");
    await until(() => still.$eval("#mic-line", (e) => e.dataset.hearing === "hearing"), 5000);
    await sleep(500);
    await shot(still, "mic-still");
    await still.click("#mic");
    await done(still);
  }

  if (want("popout")) {
    const sid = await srv.session("Talk popped out");
    for (const dark of [false, true]) {
      const ctx = await browser.createBrowserContext();
      const open = async (path, w, h) => {
        const p = await ctx.newPage();
        p.errors = [];
        p.on("pageerror", (e) => p.errors.push(String(e)));
        await p.setViewport({ width: w, height: h });
        await p.emulateMediaFeatures([{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }]);
        await p.evaluateOnNewDocument((s) => localStorage.setItem("livepad.session", s), sid);
        await p.goto(`${srv.base}${path}#token=${srv.token}`);
        await sleep(600);
        return p;
      };
      const main = await open("/", 1280, 800);
      const out = await open(`/?view=overlay&session=${sid}`, 420, 420);
      await until(() => out.evaluate(() => !!window.livepadOverlay?.conn?.state), 5000);
      await house(out, 0.5, 0.45);
      await main.evaluate(() => document.querySelector("#mic").click());
      await srv.cmd("say", { sid, id: `seg_pop${dark}`, text: "make the roof a bit steeper and put a door on the left", final: false });
      await until(() => out.$eval("#mic-line", (e) => !e.hidden && e.classList.contains("drawing")), 5000);
      await sleep(1200);
      await out.mouse.move(200, 200);
      await sleep(300);
      if (!dark) {
        check("the pop out has the words and Scribble under the page", await out.$eval("#mic-line", (e) => e.classList.contains("drawing") && e.textContent.startsWith("make the roof")));
        check("and no Send with nobody to send to", await out.$eval('[data-ctl="send"]', (e) => e.hidden));
      }
      await shot(out, `popout${dark ? "-dark" : ""}`);
      seen.push(...main.errors, ...out.errors);
      await ctx.close();
    }
  }

  if (want("about")) {
    const asks = [];
    let answer = { status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ android: { versionCode: 9, versionName: "9.9.9" }, desktop: { version: "9.1.0" } }) };
    const page = async (o = {}) => {
      const p = await openPage(browser, srv, o);
      await p.setRequestInterception(true);
      p.on("request", (r) => {
        if (!r.url().startsWith("https://")) return r.continue();
        asks.push({ url: r.url(), headers: r.headers(), method: r.method() });
        void r.respond(answer);
      });
      await ready(p);
      return p;
    };
    let p = await page();
    await sleep(1500);
    check("nobody is asked for a version at the start", asks.length === 0);
    await p.evaluate(() => window.livepadFeatures.actions.openSettings());
    check("Settings asks once, and says there is a newer one", (await until(async () => (await text(p, "#lp-update")) === "9.1.0 is available", 4000)) !== null && asks.length === 1);
    const a = asks[0];
    check("the bare address, with nobody's data", a?.url === "https://danielodea.com/livepad/version.json" && !a.headers.cookie && !a.headers.referer && !JSON.stringify(a).includes(srv.token), JSON.stringify(a));
    check("the link goes to LivePad's own page", (await p.$eval("#lp-update", (e) => e.href)) === "https://danielodea.com/livepad/");
    await p.$eval("#lp-settings .lp-sheet-body", (e) => (e.scrollTop = e.scrollHeight));
    await sleep(200);
    await shot(p, "settings-update");
    await p.evaluate(() => window.livepadFeatures.settings.sheet.close());
    await p.evaluate(() => window.livepadFeatures.actions.openSettings());
    await sleep(500);
    check("opened again the same day: not asked again", asks.length === 1);
    await p.click("#lp-open-about");
    await until(() => p.$(".lp-lic"), 4000);
    const version = JSON.parse(readFileSync(new URL("../../shared/version.json", import.meta.url), "utf8")).version;
    check("About has the version", (await text(p, "#lp-version")) === version);
    const names = await p.$$eval(".lp-lic summary span:first-child", (l) => l.map((e) => e.textContent));
    check("and the licences of the font, the icons and what the server runs on", ["Figtree", "Material Symbols", "ws", "zod", "@anthropic-ai/sdk", "Skia"].every((n) => names.includes(n)), String(names.length));
    await p.click(".lp-lic summary");
    await sleep(200);
    check("a part opens to its licence", (await text(p, ".lp-lic pre")).includes("SIL OPEN FONT LICENSE"));
    await p.click(".lp-lic summary");
    await shot(p, "about");
    await p.click("#lp-look");
    check("a click asks again", (await until(() => asks.length === 2, 3000)) !== null);
    await done(p);
    answer = { status: 404, body: "gone" };
    p = await page();
    await p.evaluate(() => window.livepadFeatures.actions.openSettings());
    await sleep(700);
    check("no file: no word about it", (await text(p, "#lp-update")) === "" && !(await p.$(".lp-toast")));
    await done({ ...p, errors: [], browserContext: () => p.browserContext() });
    await looks("about", undefined, async (q) => {
      await q.evaluate(() => window.livepadFeatures.about.open());
      await until(() => q.$(".lp-lic"), 4000);
    }, [[1280, 800, true], [420, 860, false]]);
  }
  await srv.down();
}

check("no errors in the browser's console", seen.filter((e) => !/422|ERR_FAILED/.test(e)).length === 0, [...new Set(seen)].slice(0, 4).join(" | "));
await browser.close();
const bad = results.filter((r) => !r.ok);
console.log(`${results.length - bad.length}/${results.length} passed`);
process.exit(bad.length ? 1 : 0);
