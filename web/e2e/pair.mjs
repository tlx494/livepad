// Round 5 (C): the QR button, its panel, the pair page and a browser paired with six digits.
//   node web/e2e/pair.mjs        (server/dist and web/dist built; E2E_PORT, default 7798)
// Needs the computer to have an address on a local network, or the last part is skipped.
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import puppeteer from "puppeteer-core";

process.env.E2E_PORT ??= "7798";
const { CHROME, SHOTS, base, checker, launchArgs, PORT, startServer, until, wsClient, sleep } = await import("./lib.mjs");
const { results, check } = checker();
const srv = await startServer();
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: launchArgs() });

const open = async ({ w = 1280, h = 800, dark = false, url = `${base}/#token=${srv.token}` } = {}) => {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  await p.setViewport({ width: w, height: h, deviceScaleFactor: 2 });
  await p.emulateMediaFeatures([{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }]);
  await p.goto(url);
  await sleep(600);
  return p;
};
const panel = () => srv.api("/api/pair").then((r) => r.json());
const shot = (p, name) => p.screenshot({ path: join(SHOTS, `r5c-${name}.png`) });

try {
  for (const [name, o] of [["mac-panel-light", {}], ["mac-panel-dark", { dark: true }], ["mac-panel-small", { w: 480, h: 360 }], ["mac-panel-narrow", { w: 412, h: 800 }]]) {
    const p = await open(o);
    await p.click("#pair");
    await p.waitForSelector(".pair-code span");
    await sleep(400);
    const box = await p.$eval(".lp-popover", (e) => ((r) => [r.left, r.top, r.right, r.bottom])(e.getBoundingClientRect()));
    const { w = 1280, h = 800 } = o;
    check(`${name}: inside the window`, box[0] >= 0 && box[1] >= 0 && box[2] <= w && box[3] <= h, box.map(Math.round).join(","));
    const inside = await p.$eval(".lp-popover", (e) => e.scrollHeight <= e.clientHeight && e.scrollWidth <= e.clientWidth);
    check(`${name}: nothing cut off`, inside);
    await shot(p, name);
    if (name !== "mac-panel-light") continue;
    const digits = await p.$eval(".pair-code", (e) => e.textContent);
    check("the panel shows the server's code", digits === (await panel()).code);
    check("the key is not on the page", !(await p.evaluate(() => document.body.innerText)).includes(srv.token));
    await p.click(".pair-trouble");
    check("Trouble? shows the address", /\d+\.\d+\.\d+\.\d+:\d+/.test(await p.$eval(".pair-address", (e) => e.innerText)));
    await shot(p, "mac-panel-trouble");
    const phone = wsClient(srv.token, { role: "phone", clientId: "android-e2e" });
    await phone.hello();
    const gone = await until(async () => !(await p.$(".pair-panel")), 4000);
    check("a phone joins: the panel closes and says so", gone && (await p.evaluate(() => document.body.innerText)).includes("Phone connected"));
    await shot(p, "mac-connected");
    await p.click("#pair");
    await sleep(1500);
    check("the panel opens again with a phone connected", !!(await p.$(".pair-panel")));
    await p.click("#pair");
    check("the button closes it too", !(await p.$(".pair-panel")));
    phone.close();
  }

  const page = await open({ url: `${base}/pair`, w: 420, h: 640 });
  check("the pair page shows no key", !(await page.evaluate(() => document.body.innerText)).includes(srv.token));
  await shot(page, "pair-page");
  await page.click("#open");
  await until(() => page.$("#live"), 5000);
  check("Open LivePad in this browser: paired", !!(await until(() => page.$eval("#conn", (e) => e.title === "Connected"), 5000)));

  const lan = Object.values(networkInterfaces()).flat().find((a) => a.family === "IPv4" && !a.internal)?.address;
  if (!lan) console.log("SKIP a browser elsewhere: no local network address");
  else {
    const far = await open({ url: `http://${lan}:${PORT}/`, w: 900, h: 700 });
    await far.click("#pair");
    await far.waitForSelector("#code");
    await shot(far, "browser-digits");
    const { code } = await panel();
    await far.type("#code", code === "000000" ? "111111" : "000000");
    check("a wrong code says so", !!(await until(() => far.$eval("#say", (e) => e.textContent.includes("not the code")), 3000)));
    await shot(far, "browser-wrong");
    await far.type("#code", code);
    await until(() => far.$("#live"), 5000);
    check("six digits pair another browser", !!(await until(() => far.$eval("#conn", (e) => e.title === "Connected").catch(() => false), 5000)));
    check("the key leaves the address bar", !far.url().includes(srv.token));
    check("the code is spent", (await panel()).code !== code);
  }
  check("no key and no code in the server's log", !srv.log().includes(srv.token));
} finally {
  await browser.close();
  srv.stop();
}
const bad = results.filter((r) => !r.ok).length;
console.log(`${results.length - bad}/${results.length}`);
process.exit(bad ? 1 : 0);
