/* global WebSocket, AudioContext, Blob -- these run inside the page */
// Round 8 (Z1): a web page of somebody else, open in the same real browser as LivePad, tries every door. And
// LivePad's own page still works under its own rules (Content-Security-Policy), with the microphone's worklet.
//   node web/e2e/hostile.mjs        (server/dist and web/dist built; E2E_PORT, default 7815, and the port after it)
import { createServer } from "node:http";
import { join } from "node:path";
import puppeteer from "puppeteer-core";

process.env.E2E_PORT ??= "7815";
const { CHROME, SHOTS, base, checker, launchArgs, PORT, startServer, sleep, until } = await import("./lib.mjs");
const { results, check } = checker();
const EVIL = PORT + 1;
const srv = await startServer();
const evil = createServer((_q, s) => s.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>evil</title><body></body>")).listen(EVIL, "127.0.0.1");
// evil.test is the attacker's own name, pointed at this computer (DNS rebinding)
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: launchArgs(["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"]).map((a) => (a.startsWith("--host-resolver-rules=") ? `${a}, MAP evil.test 127.0.0.1` : a)) });

try {
  const page = await browser.newPage();
  for (const [who, at] of [["another site", `http://evil.test:${EVIL}/`], ["another program's page on this computer", `http://127.0.0.1:${EVIL}/`]]) {
    await page.goto(at);
    const got = await page.evaluate(async (port, token) => {
      const LP = `http://127.0.0.1:${port}`;
      const say = (p) => p.then((x) => x, (e) => `refused: ${e.name}`);
      const timed = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r("nothing"), 1500))]);
      const init = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } } });
      const tag = (kind, src) => timed(new Promise((r) => { const e = document.createElement(kind); e.onload = () => r("loaded"); e.onerror = () => r("error"); e.src = src; document.body.append(e); }));
      const frame = async (src) => {
        const e = document.createElement("iframe");
        e.src = src;
        document.body.append(e);
        await new Promise((r) => setTimeout(r, 700));
        return e;
      };
      await frame(`${LP}/pair`);
      await frame(`${LP}/#token=${token}`);
      return {
        mcp: await say(fetch(`${LP}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: init }).then((r) => r.status)),
        mcpPlain: await say(fetch(`${LP}/mcp`, { method: "POST", mode: "no-cors", body: init }).then((r) => r.type)),
        health: await say(fetch(`${LP}/healthz`).then((r) => r.text())),
        keys: await say(fetch(`${LP}/api/keys/runpod`, { method: "PUT", body: '{"key":"x"}' }).then((r) => r.status)),
        events: await tag("img", `${LP}/api/claude/events`),
        ws: await timed(new Promise((r) => { const w = new WebSocket(`ws://127.0.0.1:${port}/ws`); w.onopen = () => r("open"); w.onerror = () => r("error"); })),
      };
    }, PORT, srv.token);
    check(`${who}: no door opens`, got.mcp !== 200 && got.health.startsWith("refused") && got.keys !== 200 && got.events === "error" && got.ws === "error", JSON.stringify(got));
    const framed = page.frames().slice(1);
    const texts = await Promise.all(framed.map((f) => f.evaluate(() => document.body?.innerText ?? "").catch(() => "")));
    check(`${who}: LivePad does not show in a frame`, framed.length === 2 && framed.every((f) => f.url().startsWith("chrome-error:")) && texts.every((t) => !/Scan this|\d{3}\s?\d{3}/.test(t)), framed.map((f) => f.url()).join(" "));
  }
  // the attacker's name now points here: the browser takes it for the same site, so only the server can refuse
  const before = srv.log().length;
  await page.goto(`http://evil.test:${PORT}/healthz`);
  const own = await page.evaluate(async () => {
    const st = async (p, o) => (await fetch(p, o)).status;
    return { health: await (await fetch("/healthz")).text(), pair: await st("/pair"), guess: await st("/api/pair", { method: "POST", body: '{"code":"000000"}' }), mcp: await st("/mcp", { method: "POST", body: "{}" }), events: await st("/api/claude/events"), sessions: await st("/api/sessions"), keys: await st("/api/keys") };
  });
  check("a name pointed at this computer: refused everywhere, and not told whose it is", !/computerName|computerId/.test(own.health) && own.pair === 403 && own.guess === 403 && own.mcp === 403 && own.events === 403 && own.sessions === 401 && own.keys === 403, JSON.stringify(own).slice(0, 260));
  check("nothing of it stopped the server", !srv.log().slice(before).includes("Error"));

  const app = await browser.newPage();
  await app.setViewport({ width: 1280, height: 860, deviceScaleFactor: 2 });
  const broken = [];
  app.on("console", (m) => /Content Security Policy|Refused to/i.test(m.text()) && broken.push(m.text()));
  app.on("pageerror", (e) => broken.push(String(e)));
  await app.goto(`http://127.0.0.1:${PORT}/#token=${srv.token}`);
  await app.waitForSelector("canvas");
  await sleep(800);
  await app.mouse.move(500, 400);
  await app.mouse.down();
  await app.mouse.move(700, 520, { steps: 12 });
  await app.mouse.up();
  const drawn = await until(async () => (await (await srv.api("/api/sessions")).json()).some((s) => s.strokes > 0 || s.changedAt), 4000);
  // its worklet comes from a blob: address
  const worklet = await app.evaluate(async () => {
    const c = new AudioContext();
    const url = URL.createObjectURL(new Blob(["registerProcessor('z', class extends AudioWorkletProcessor { process() { return false; } })"], { type: "text/javascript" }));
    return c.audioWorklet.addModule(url).then(() => "ok", (e) => String(e));
  });
  check("LivePad's own page works under its rules", drawn && worklet === "ok" && !broken.length, JSON.stringify({ worklet, broken }).slice(0, 300));
  const inline = await app.evaluate(() => { const s = document.createElement("script"); s.textContent = "window.ran = 1"; document.body.append(s); return window.ran ?? "kept out"; });
  check("a script written into it does not run", inline === "kept out");

  for (const dark of [false, true]) {
    await app.emulateMediaFeatures([{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }]);
    await app.evaluate(() => window.livepadFeatures.actions.openSettings());
    await app.waitForSelector("#lp-agent-command", { timeout: 4000 });
    await sleep(300);
    await app.$eval("#lp-agent-command", (e) => e.scrollIntoView({ block: "center" }));
    if (!dark) {
      const text = await app.$eval("#lp-agent-command", (e) => e.textContent);
      check("Settings has the command for Claude Code with the real port", text === `claude mcp add --transport http livepad http://127.0.0.1:${PORT}/mcp`, text);
      const cut = await app.$eval("#lp-agent-command", (e) => e.scrollWidth > e.clientWidth);
      check("the command is not cut off", !cut);
    }
    await sleep(300);
    // the row alone: the sheet also shows the name of the computer this runs on
    await (await app.$(".lp-agent")).screenshot({ path: join(SHOTS, `r8z-settings-command-${dark ? "dark" : "light"}.png`) });
    await app.keyboard.press("Escape");
    await sleep(300);
  }

  // the picture on the pair page is a new one once it was used
  const pair = await browser.newPage();
  await pair.goto(`http://127.0.0.1:${PORT}/pair`);
  const first = await pair.$eval("#qr", (e) => e.innerHTML);
  const { code } = await (await srv.api("/api/pair")).json();
  const r = await fetch(`${base}/api/pair`, { method: "POST", body: JSON.stringify({ code, deviceName: "e2e" }) });
  const renewed = await until(async () => (await pair.$eval("#qr", (e) => e.innerHTML)) !== first, 5000);
  check("a used picture is replaced on the pair page", r.status === 200 && renewed);
} finally {
  await browser.close();
  evil.close();
  srv.stop();
}
const bad = results.filter((r) => !r.ok).length;
console.log(`${results.length - bad} of ${results.length} passed`);
process.exit(bad ? 1 : 0);
