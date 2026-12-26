// Round 8 Z2: Unpair all devices with several pages open, and the mic that goes off by itself. No key is real.
// Run: npm run build (in server and web), then `E2E_PORT=7815 node e2e/unpair.mjs`.
import { networkInterfaces } from "node:os";
import { join } from "node:path";

process.env.E2E_PORT ??= "7815";
const { checker, PORT, SHOTS, wsClient } = await import("./lib.mjs");
const { house, launch, openPage, sleep, slowServer, until } = await import("./walk-lib.mjs");
const { results, check } = checker();
// the server's clock jumps eleven minutes when it is told to, so nobody waits for them
const CLOCK = "let j=0;const n=Date.now;Date.now=()=>n()+j;process.on('SIGUSR2',()=>{j+=660000});";
const srv = await slowServer(PORT, { extra: { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(CLOCK)}` } });
const browser = await launch(["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"]);
const shot = (p, name) => p.screenshot({ path: join(SHOTS, `r8z2-${name}.png`) });
const up = (p) => until(() => p.evaluate(() => window.livepad?.conn?.connected === true), 8000);
const key = (p) => p.evaluate(() => localStorage.getItem("livepad.token"));
/** Drop the socket: the page has to come back with the key it has now. */
const again = async (p) => {
  await p.evaluate(() => window.livepad.conn.ws.close());
  await until(() => p.evaluate(() => !window.livepad.conn.connected), 3000);
  return up(p);
};
const settings = async (p) => {
  await p.evaluate(() => window.livepadFeatures.settings.open());
  await sleep(500);
  await p.$eval("#lp-unpair", (e) => e.scrollIntoView({ block: "center" }));
  await sleep(200);
};
const fits = (p) => p.$eval("#lp-unpair", (e) => e.querySelector("small").getBoundingClientRect().height < 24 && e.scrollWidth <= e.clientWidth && [...e.querySelectorAll("button")].every((b) => b.getBoundingClientRect().right <= innerWidth));

try {
  const sid = await srv.session("Kite");
  for (const [w, h, dark] of [[1280, 800, false], [1280, 800, true], [420, 860, false]]) {
    const name = `${w === 1280 ? "" : `-${w}`}${dark ? "-dark" : ""}`;
    const p = await openPage(browser, srv, { w, h, dark, sid, dpr: 2 });
    await up(p);
    await settings(p);
    check(`the row fits${name}`, await fits(p));
    await shot(p, `unpair${name}`);
    await p.click('#lp-unpair [data-act="unpair"]');
    check(`the question fits${name}`, await fits(p));
    await shot(p, `unpair-sure${name}`);
    await p.click('#lp-unpair [data-act="keep"]');
    await p.browserContext().close();
  }

  const lan = Object.values(networkInterfaces()).flat().find((a) => a.family === "IPv4" && !a.internal)?.address;
  const old = srv.token;
  const page = await openPage(browser, srv, { sid });
  // the desktop app's window: the same computer by its other name, with a storage of its own
  const app = await openPage(browser, { ...srv, base: `http://127.0.0.1:${PORT}` }, { sid });
  const pair = await openPage(browser, srv, { path: "/pair", paired: false });
  const far = lan ? await openPage(browser, { ...srv, base: `http://${lan}:${PORT}` }, { sid }) : null;
  const overlay = await page.browserContext().newPage();
  await overlay.goto(`${srv.base}/?view=overlay&session=${sid}`);
  const phone = wsClient(old, { role: "phone", clientId: "android-1", sessionId: sid });
  await phone.hello();
  let phoneGone = false;
  phone.closed.then(() => (phoneGone = true));
  await house(page);
  await until(() => page.$(".thumb img"), 10000);
  check("everything is connected before", (await up(page)) && (await up(app)) && (!far || (await up(far))) && !(await far?.$("#lp-unpair")));
  if (far) {
    await far.evaluate(() => window.livepadFeatures.settings.open());
    await sleep(400);
    check("another device has no such row", !(await far.$("#lp-unpair")));
    await far.keyboard.press("Escape");
  }

  await settings(page);
  await page.evaluate(() => {
    window.downs = 0;
    window.livepad.conn.addConnectionListener((on) => on || window.downs++);
  });
  await page.click('#lp-unpair [data-act="unpair"]');
  await page.click('#lp-unpair [data-act="unpairYes"]');
  check("the row says it is done", !!(await until(() => page.$eval("#lp-unpair small", (e) => e.textContent === "All devices are unpaired."), 4000)));
  await shot(page, "unpaired");
  const now = await key(page);
  check("the page that asked has another key and never lost its connection", now !== old && (await page.evaluate(() => window.downs)) === 0 && (await up(page)));
  check("the app's window got it too, still connected", (await key(app)) === now && (await up(app)));
  check("the phone's connection ended", !!(await until(() => phoneGone, 3000)));
  check("the old key is refused, the new one is not", (await fetch(`${srv.base}/api/sessions?token=${old}`)).status === 401 && (await fetch(`${srv.base}/api/sessions?token=${now}`)).status === 200);
  if (far) {
    check("a browser elsewhere says it is no longer paired", !!(await until(() => far.$eval("#lp-offline", (e) => !e.hidden && e.innerText.includes("no longer paired")), 12000)));
    await shot(far, "elsewhere");
  }
  check("both come back after a break in the connection", (await again(page)) && (await again(app)));
  await overlay.bringToFront();
  await overlay.reload();
  check("the pop out opens with it", !!(await until(() => overlay.evaluate(() => !!document.querySelector(".lp-ov canvas") && !document.querySelector(".no-token")), 5000)));
  await page.bringToFront();
  const broken = await page.$$eval(".thumb img", (l) => l.filter((i) => i.complete && !i.naturalWidth).length);
  check("no picture broke", broken === 0);
  await sleep(2500); // the pair page looks every two seconds
  await pair.bringToFront();
  await until(() => pair.$("#open"), 3000);
  await pair.click("#open");
  check("a pair page left open still opens LivePad", (await up(pair)) && (await key(pair)) === now);
  await page.reload();
  check("and after a reload", await up(page));
  await srv.down();
  await srv.up();
  check("and after a restart of the server", srv.token === now && !!(await until(() => page.evaluate(() => window.livepad.conn.connected), 9000)));

  // ---- a forgotten mic
  for (const [w, h, dark] of [[1280, 800, false], [1280, 800, true], [420, 860, false]]) {
    const name = `${w === 1280 ? "" : `-${w}`}${dark ? "-dark" : ""}`;
    const p = await openPage(browser, srv, { w, h, dark, sid, dpr: 2 });
    await up(p);
    await house(p);
    await p.click("#mic");
    const on = () => p.$eval("#mic", (e) => e.getAttribute("aria-pressed") === "true");
    await until(on, 5000);
    await sleep(500);
    srv.child.kill("SIGUSR2");
    if (!name) {
      await sleep(1500);
      check("with a hand at the page a minute ago the mic stays on", await on());
      srv.child.kill("SIGUSR2"); // a minute later it is asked again
    }
    await p.evaluate(() => {
      const real = performance.now.bind(performance);
      performance.now = () => real() + 11 * 60_000;
    });
    srv.child.kill("SIGUSR2");
    check(`ten quiet minutes turn it off${name}`, !!(await until(async () => !(await on()), 5000)));
    await sleep(300);
    const line = await p.$eval("#mic-line", (e) => ({ hidden: e.hidden, text: e.innerText.replace(/\s+/g, " ").trim(), cut: ((a, b) => b.left < a.left - 1 || b.top < a.top - 1 || b.bottom > a.bottom + 1)(e.getBoundingClientRect(), e.querySelector("bdi").getBoundingClientRect()) }));
    check(`and one line says so${name}`, !line.hidden && line.text === "Mic off after 10 quiet minutes" && !line.cut, JSON.stringify(line));
    await shot(p, `mic-idle${name}`);
    await p.click("#mic");
    check(`the next press starts it${name}`, !!(await until(on, 5000)) && !(await p.$eval("#mic-line", (e) => e.innerText)).includes("Mic off"));
    await p.click("#mic");
    if (!name) check("no errors on the page", p.errors.length === 0, p.errors.join(" | "));
    await p.browserContext().close();
  }
} catch (e) {
  check("the run came to its end", false, e.stack);
} finally {
  await browser.close();
  await srv.down();
}
const bad = results.filter((r) => !r.ok).length;
console.log(`${results.length - bad} of ${results.length}`);
process.exit(bad ? 1 : 0);
