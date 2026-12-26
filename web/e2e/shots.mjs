// Screenshots of the feature panels (builder D) at 1440x900, 412x915 and
// 915x412, against a running server with stub providers and debug routes.
// Usage: LIVEPAD_CONFIG_DIR=<dir with token> BASE=http://127.0.0.1:7784 node web/e2e/shots.mjs
// Writes docs/reports/shots/r2d-<panel>-<size>.png and prints overflow findings.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const here = dirname(fileURLToPath(import.meta.url));
const shots = join(here, "..", "..", "docs", "reports", "shots");
const base = process.env.BASE ?? "http://127.0.0.1:7784";
const token = readFileSync(join(process.env.LIVEPAD_CONFIG_DIR, "token"), "utf8").trim();
const CHROME = process.env.CHROME ?? join(homedir(), "Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell");
const only = process.env.ONLY ? process.env.ONLY.split(",") : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (p, init) => fetch(`${base}${p}${p.includes("?") ? "&" : "?"}token=${token}`, init);
async function until(fn, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await sleep(100);
  }
  return null;
}

// ---- a session worth looking at ----
const { id: sid } = await (await api("/api/sessions", { method: "POST", body: JSON.stringify({ title: "Bus stop at night", project: "market-day" }) })).json();
await api("/api/sessions", { method: "POST", body: JSON.stringify({ title: "Landing page hero", project: "website" }) });
await api("/api/sessions", { method: "POST", body: JSON.stringify({ title: "Loose ideas" }) });

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--mute-audio", "--no-first-run"] });
const page = await (await browser.createBrowserContext()).newPage();
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));
await page.setViewport({ width: 1440, height: 900 });
await page.evaluateOnNewDocument((s) => localStorage.setItem("livepad.session", s), sid);
await page.goto(`${base}/#token=${token}`);
await until(() => page.evaluate((s) => window.livepad?.conn?.state?.id === s, sid));
await page.evaluate(() => localStorage.setItem("livepad.badges", "on"));

async function draw(pts) {
  await page.mouse.move(pts[0][0], pts[0][1]);
  await page.mouse.down();
  for (const p of pts.slice(1)) await page.mouse.move(p[0], p[1], { steps: 4 });
  await page.mouse.up();
}
const box = await page.$eval("#canvas", (c) => c.getBoundingClientRect().toJSON());
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;
const t = await page.evaluate(() => window.livepad.conn.clock.now());
await api("/api/debug/transcript", { method: "POST", body: JSON.stringify({ sessionId: sid, text: "a bus shelter with a flickering light", t0: t, id: "seg_a" }) });
await draw([[cx - 120, cy - 60], [cx + 80, cy - 60], [cx + 80, cy + 80], [cx - 120, cy + 80]]);
await sleep(1600);
const t2 = await page.evaluate(() => window.livepad.conn.clock.now());
await api("/api/debug/transcript", { method: "POST", body: JSON.stringify({ sessionId: sid, text: "and a man waiting under it", t0: t2, id: "seg_b" }) });
await draw([[cx - 40, cy - 20], [cx - 40, cy + 60]]);
await sleep(6000);
await api("/api/debug/transcript", { method: "POST", body: JSON.stringify({ sessionId: sid, text: "it is raining", id: "seg_c" }) });
await until(() => page.evaluate(() => window.livepad.conn.state.rounds.some((r) => r.options.every((o) => o.status === "ready"))), 20000);
await sleep(500);

const sizes = [
  ["1440", 1440, 900],
  ["412", 412, 915],
  ["915", 915, 412],
];
const panels = {
  main: async () => {},
  gallery: () => page.evaluate(() => window.livepadFeatures.actions.openGallery()),
  history: () => page.evaluate(() => window.livepadFeatures.actions.openHistory()),
  settings: () => page.evaluate(() => window.livepadFeatures.actions.openSettings()),
  names: () => page.evaluate(() => window.livepadFeatures.names.open()),
  export: () => page.evaluate(() => window.livepadFeatures.actions.exportPage()),
  menu: () => page.click("#lp-more"),
  pages: () => page.evaluate(() => window.livepadFeatures.pages.open()),
  shortcuts: () => page.evaluate(() => window.livepadFeatures.shortcuts.open()),
};

/** Text that overflows its box or leaves the viewport, inside the feature panels. */
const findOverflow = () =>
  page.evaluate(() => {
    const out = [];
    const vw = window.innerWidth;
    for (const e of document.querySelectorAll(".lp-sheet:not([hidden]) *, .lp-menu:not([hidden]) *, .lp-offline:not([hidden]) *")) {
      const r = e.getBoundingClientRect();
      if (!r.width || e.closest("[hidden]")) continue;
      const cs = getComputedStyle(e);
      const clipsOnPurpose = cs.textOverflow === "ellipsis";
      if (r.right > vw + 1 || r.left < -1) out.push(`off-screen: ${e.tagName}.${e.className} "${(e.textContent ?? "").slice(0, 30)}"`);
      else if (!clipsOnPurpose && e.scrollWidth > e.clientWidth + 1 && cs.overflowX !== "auto" && e.children.length === 0 && e.tagName !== "INPUT") out.push(`overflow: ${e.tagName}.${e.className} "${(e.textContent ?? "").slice(0, 30)}"`);
    }
    return out;
  });

for (const [label, w, h] of sizes) {
  await page.setViewport({ width: w, height: h });
  await sleep(400);
  for (const [name, open] of Object.entries(panels)) {
    if (only && !only.includes(name)) continue;
    await page.evaluate(() => {
      window.livepadFeatures.closeSheets();
      document.getElementById("lp-menu").hidden = true;
    });
    await open();
    await sleep(name === "main" ? 300 : 900);
    await page.screenshot({ path: join(shots, `r2d-${name}-${label}.png`) });
    const o = await findOverflow();
    if (o.length) console.log(`${name} ${label}: ${o.slice(0, 5).join(" | ")}`);
  }
}

// offline state: block the network, drop the socket, draw one stroke
if (!only || only.includes("offline")) {
  await page.evaluate(() => window.livepadFeatures.closeSheets());
  for (const [label, w, h] of sizes) {
    await page.setViewport({ width: w, height: h });
    await sleep(300);
    await page.setOfflineMode(true);
    await page.evaluate(() => window.livepad.conn.ws.close());
    const b = await page.$eval("#canvas", (c) => c.getBoundingClientRect().toJSON());
    await draw([[b.x + b.width * 0.3, b.y + b.height * 0.7], [b.x + b.width * 0.5, b.y + b.height * 0.75]]);
    await until(() => page.evaluate(() => !document.getElementById("lp-offline").hidden), 8000);
    await sleep(2500);
    await page.screenshot({ path: join(shots, `r2d-offline-${label}.png`) });
    console.log(`offline ${label}:`, await page.$eval("#lp-offline", (e) => e.textContent));
    await page.setOfflineMode(false);
    await page.evaluate(() => window.livepad.conn.reconnectNow());
    await until(() => page.evaluate(() => window.livepad.conn.connected));
  }
}
console.log(errors.length ? `console errors: ${errors.slice(0, 5).join(" | ")}` : "no console errors");
await browser.close();
