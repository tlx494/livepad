/* global Blob, atob, MouseEvent */
// The overlay view, pop out and pop in (round 3 brief W, acceptance).
// Headless Chrome (muted) against this worktree's server on E2E_PORT (7792), stub providers.
//   A. ?view=overlay at 480x360 and 320x240, light and dark, fake host with every capability and host "none"
//   B. popup path (documentPictureInPicture removed before load)
//   C. Document PiP path (full Chromium in new headless mode; PIP_CHROME to choose the binary)
//   D. capture: a fake host's PNG becomes the page's picture; overlay hides it, main view shows it
//   E. transparent: omitBackground screenshot has alpha 0 where nothing is drawn and the tint where the paper is
// Usage: node web/e2e/overlay.mjs   (server/dist and web/dist built). ONLY=A,B to run some.
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import puppeteer from "puppeteer-core";
import { base, checker, CHROME, launchArgs, SHOTS as COMMITTED, sleep, startServer, until } from "./lib.mjs";

/** where the pictures go: SHOT_DIR keeps the committed ones as they are */
const SHOTS = process.env.SHOT_DIR ?? COMMITTED;
const ONLY = (process.env.ONLY ?? "A,B,C,D,E,F").split(",");
const { results, check } = checker();
const srv = await startServer();
const { token, api } = srv;
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: launchArgs() });
const browsers = [browser];
const fail = async (e) => {
  console.log(`\n${e.stack ?? e}\n--- server log ---\n${srv.log().split("\n").slice(-20).join("\n")}`);
  for (const b of browsers) await b.close().catch(() => {});
  srv.stop();
  process.exit(1);
};
process.on("unhandledRejection", fail);
process.on("uncaughtException", fail);

/** A solid-colour PNG, encoded by hand (no image library here). */
function solidPng(w, h, [r, g, b]) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) raw.set([r, g, b], y * (w * 3 + 1) + 1 + x * 3);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const CAPTURE_RGB = [255, 128, 0];
const capturePng = solidPng(64, 48, CAPTURE_RGB).toString("base64");

const ALL = { popOut: true, alwaysOnTop: true, transparent: true, clickThrough: true, windowOpacity: true, captureUnder: true, resize: true };
const NONE = { popOut: false, alwaysOnTop: false, transparent: false, clickThrough: false, windowOpacity: false, captureUnder: false, resize: false };

/** Installed before load: a fake desktop-app host with the given capabilities. */
function fakeHost(kind, caps, png, shortcut, frame) {
  const state = { poppedOut: true, clickThrough: false, windowOpacity: 1 };
  const fns = new Set();
  const emit = () => fns.forEach((f) => f({ ...state }));
  window.__hostCalls = [];
  window.livepadHost = {
    v: 1,
    kind,
    caps,
    clickThroughShortcut: shortcut,
    ...(frame ? { frame, onFrame: () => () => {}, setLook: async (o) => void window.__hostCalls.push(["look", o]), ready: async () => void window.__hostCalls.push(["ready"]) } : {}),
    popOut: async () => false,
    popIn: async () => void window.__hostCalls.push(["popIn"]),
    state: () => ({ ...state }),
    onState: (f) => (fns.add(f), () => fns.delete(f)),
    setClickThrough: async (on) => {
      state.clickThrough = on;
      window.__hostCalls.push(["clickThrough", on]);
      emit();
    },
    setWindowOpacity: async (v) => {
      state.windowOpacity = v;
      window.__hostCalls.push(["opacity", v]);
      emit();
    },
    setSize: async (s) => void window.__hostCalls.push(["size", s]),
    captureUnder: async (r) => {
      window.__hostCalls.push(["capture", r]);
      if (!png) return null;
      const bin = atob(png);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return new Blob([u8], { type: "image/png" });
    },
  };
}

const { id: sessionId } = await (await api("/api/sessions", { method: "POST", body: JSON.stringify({ title: "Overlay check", project: "r3w" }) })).json();
const sessionState = async () => {
  const r = await api(`/api/sessions`);
  return r.ok ? (await r.json()).find((x) => x.id === sessionId) : null;
};
void sessionState;
const overlayUrl = `${base}/?view=overlay&session=${sessionId}#token=${token}`;
const errors = [];

async function overlayPage(b, { w, h, scheme, host }) {
  const p = await b.newPage();
  p.on("console", (m) => m.type() === "error" && errors.push(`overlay ${w}x${h}: ${m.text()}`));
  await p.setViewport({ width: w, height: h });
  await p.emulateMediaFeatures([{ name: "prefers-color-scheme", value: scheme }]);
  if (host) await p.evaluateOnNewDocument(fakeHost, host.kind, host.caps, host.png ?? null, host.shortcut ?? null, host.frame ?? null);
  await p.goto(overlayUrl);
  await until(() => p.evaluate((sid) => window.livepadOverlay?.conn?.state?.id === sid, sessionId));
  await sleep(250);
  return p;
}
const ov = (p, fn, ...a) => p.evaluate(fn, ...a);
const barShown = (p) => ov(p, () => window.livepadOverlay.view.barShown());
const barOpacity = (p) => ov(p, () => getComputedStyle(document.querySelector(".lp-ov-bar")).opacity);
/** Elements visible in the bar that leave the bar or the viewport, or overlap each other. */
const clipFindings = (p) =>
  ov(p, () => {
    const out = [];
    const bar = document.querySelector(".lp-ov-bar").getBoundingClientRect();
    if (bar.left < 0 || bar.right > innerWidth + 0.5 || bar.top < 0 || bar.bottom > innerHeight) out.push(`bar ${Math.round(bar.left)}..${Math.round(bar.right)} of ${innerWidth}`);
    const items = [...document.querySelectorAll(".lp-ov-bar button")].filter((e) => e.offsetParent && e.getBoundingClientRect().width > 0);
    for (const e of items) {
      const r = e.getBoundingClientRect();
      if (r.left < bar.left - 0.5 || r.right > bar.right + 0.5) out.push(`${e.dataset.ctl ?? e.dataset.tool ?? e.dataset.option ?? e.className} clipped`);
    }
    for (let i = 0; i < items.length; i++)
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i].getBoundingClientRect();
        const c = items[j].getBoundingClientRect();
        if (a.left < c.right - 1 && c.left < a.right - 1 && a.top < c.bottom - 1 && c.top < a.bottom - 1) out.push(`overlap ${i}/${j}`);
      }
    return out;
  });

const WINDOW_CTLS = ["seeThrough", "clickThrough", "showCapture", "capture", "sizes"];
/** What the pointer gets to read over a control, and whether the window's edge cuts it. */
const tipOf = async (p, sel) => {
  await p.hover(sel);
  await sleep(450);
  return ov(p, () => {
    const t = document.querySelector(".lp-ov-tip");
    const r = t.getBoundingClientRect();
    const v = document.querySelector(".lp-ov-sheet").getBoundingClientRect();
    return { text: t.hidden ? "" : t.textContent, inside: r.left >= v.left && r.right <= v.right && r.top >= v.top && r.bottom <= v.bottom, whole: t.scrollWidth <= t.clientWidth };
  });
};

// ---- draw a few strokes on the session so the shots have ink ----
{
  const p = await browser.newPage();
  await p.setViewport({ width: 900, height: 700 });
  await p.evaluateOnNewDocument((sid) => localStorage.setItem("livepad.session", sid), sessionId);
  await p.goto(`${base}/#token=${token}`);
  await until(() => p.evaluate((sid) => window.livepad?.conn?.state?.id === sid, sessionId));
  const box = await p.$eval("#canvas", (c) => c.getBoundingClientRect().toJSON());
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await p.mouse.move(cx - 120, cy - 60);
  await p.mouse.down();
  await p.mouse.move(cx + 120, cy + 40, { steps: 10 });
  await p.mouse.up();
  await p.mouse.move(cx - 100, cy + 80);
  await p.mouse.down();
  for (let i = 0; i <= 16; i++) await p.mouse.move(cx - 100 + i * 12, cy + 80 + Math.sin(i / 2) * 30);
  await p.mouse.up();
  await sleep(400);
  await p.close();
}

if (ONLY.includes("A")) {
  for (const [w, h] of [[480, 360], [320, 240]]) {
    for (const scheme of ["light", "dark"]) {
      for (const hostName of ["all", "none"]) {
        const host = hostName === "all" ? { kind: "desktop", caps: ALL, shortcut: "Ctrl+Alt+Shift+T", frame: { width: 12, glass: false } } : { kind: "none", caps: NONE };
        const p = await overlayPage(browser, { w, h, scheme, host });
        const tag = `${w}x${h}-${scheme}-${hostName}`;
        const hiddenAtFirst = !(await barShown(p)) && (await barOpacity(p)) === "0";
        await p.screenshot({ path: join(SHOTS, `r3w-overlay-${tag}-idle.png`) });
        await p.mouse.move(w / 2, h / 2);
        await sleep(300);
        const shown = (await barShown(p)) && (await barOpacity(p)) === "1";
        await p.screenshot({ path: join(SHOTS, `r3w-overlay-${tag}-hover.png`) });
        const clips = await clipFindings(p);
        const ctls = await ov(p, () => window.livepadOverlay.view.drawnControls());
        // leave: the pointer goes off the window
        await p.evaluate(() => document.querySelector(".lp-ov").dispatchEvent(new MouseEvent("pointerleave", { bubbles: false })));
        await sleep(800);
        const left = !(await barShown(p)) && (await barOpacity(p)) === "0";
        check(`A ${tag}: bar hidden until hover, shows on hover, leaves after`, hiddenAtFirst && shown && left, `idle ${hiddenAtFirst}, hover ${shown}, leave ${left}`);
        check(`A ${tag}: nothing clipped or overlapping in the bar`, clips.length === 0, clips.join("; "));
        if (hostName === "all") check(`A ${tag}: every control there`, [...["pen", "highlighter", "eraser", "colour", "undo", "send", "popIn"], ...WINDOW_CTLS].every((c) => ctls.includes(c)), ctls.join(","));
        else check(`A ${tag}: host none draws no window control`, !ctls.some((c) => c === "popIn" || WINDOW_CTLS.includes(c)), ctls.join(","));
        // every icon says its name inside the window, also by keyboard
        await p.mouse.move(w / 2, h / 2);
        await sleep(250);
        const named = await ov(p, () => [...document.querySelectorAll(".lp-ov-bar [data-tip]")].filter((b) => b.offsetParent).map((b) => (b.dataset.ctl ? `[data-ctl="${b.dataset.ctl}"]` : b.dataset.tool ? `[data-tool="${b.dataset.tool}"]` : b.dataset.option ? `[data-option="${b.dataset.option}"]` : ".lp-ov-more")));
        const tips = [];
        for (const sel of named) tips.push({ sel, ...(await tipOf(p, `.lp-ov-bar ${sel}`)) });
        check(`A ${tag}: every icon in the bar says its name on hover, whole and inside the window`, tips.length >= 4 && tips.every((t) => t.text && t.inside && t.whole), tips.map((t) => `${t.sel} ${t.text}` + (t.inside && t.whole ? "" : " CUT")).join(", "));
        await p.screenshot({ path: join(SHOTS, `r5d-popout-tip-${tag}.png`) });
        check(`A ${tag}: no title attribute anywhere`, (await ov(p, () => document.querySelectorAll("[title]").length)) === 0);
        if (hostName === "all") {
          await p.click(".lp-ov-more");
          await sleep(200);
          const menu = await ov(p, () => {
            const d = document.querySelector(".lp-ov-drop").getBoundingClientRect();
            const v = document.querySelector(".lp-ov-sheet").getBoundingClientRect();
            return { words: [...document.querySelectorAll(".lp-ov-item")].map((b) => b.innerText.trim()), inside: d.left >= v.left && d.right <= v.right && d.top >= v.top && d.bottom <= v.bottom };
          });
          await p.screenshot({ path: join(SHOTS, `r5d-popout-menu-${tag}.png`) });
          check(`A ${tag}: the menu names everything in words, inside the window`, menu.words.length >= 5 && menu.words.every((t) => t.length > 2) && menu.inside, menu.words.join(", "));
          await p.click('.lp-ov-item[data-ctl="seeThrough"]');
          await sleep(200);
          await p.screenshot({ path: join(SHOTS, `r5d-popout-seethrough-${tag}.png`) });
          const solid = await ov(p, () => [...document.querySelectorAll(".lp-ov-slider input")].map((i) => i.value));
          check(`A ${tag}: both see-through controls are there and start solid`, solid.join() === "100,100", solid.join());
          await p.keyboard.press("Escape");
        }
        if (hostName === "all" && w === 480 && scheme === "light") {
          // folded controls reachable via More at 320 is checked below; here: click-through collapses to the handle
          await p.mouse.move(w / 2, h / 2);
          await sleep(250);
          await p.click(".lp-ov-more");
          await p.click('.lp-ov-drop [data-ctl="clickThrough"]');
          await sleep(250);
          const handle = await ov(p, () => {
            const e = document.querySelector(".lp-ov-handle");
            const r = e.getBoundingClientRect();
            return { shown: !e.hidden, text: e.textContent, inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0, barOpacity: getComputedStyle(document.querySelector(".lp-ov-bar")).opacity };
          });
          await p.screenshot({ path: join(SHOTS, `r3w-overlay-${tag}-clickthrough.png`) });
          await p.click(".lp-ov-handle");
          await sleep(200);
          const calls = await ov(p, () => window.__hostCalls.filter((c) => c[0] === "clickThrough").map((c) => c[1]));
          check(`A ${tag}: click-through collapses the bar to a clickable handle that names the way back`, handle.shown && handle.inside && handle.barOpacity === "0" && handle.text.includes("Ctrl+Alt+Shift+T") && calls.join() === "true,false", `${handle.text}; host calls ${calls}`);
        }
        if (hostName === "all" && w === 320 && scheme === "light") {
          await p.mouse.move(w / 2, h / 2);
          await sleep(250);
          await p.click(".lp-ov-more");
          await sleep(200);
          const more = await ov(p, () => [...document.querySelectorAll(".lp-ov-drop [data-ctl]")].map((e) => e.dataset.ctl));
          await p.screenshot({ path: join(SHOTS, `r3w-overlay-${tag}-more.png`) });
          const dropClip = await ov(p, () => {
            const r = document.querySelector(".lp-ov-drop").getBoundingClientRect();
            return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
          });
          check(`A ${tag}: window controls under More, panel inside the window`, ["highlighter", "undo", ...WINDOW_CTLS].every((c) => more.includes(c)) && dropClip, more.join(","));
        }
        await p.close();
      }
    }
  }
}

if (ONLY.includes("B")) {
  const ctx = await browser.createBrowserContext();
  const main = await ctx.newPage();
  await main.setViewport({ width: 1000, height: 700 });
  main.on("console", (m) => m.type() === "error" && errors.push(`popup main: ${m.text()}`));
  await main.evaluateOnNewDocument((sid) => {
    delete window.documentPictureInPicture;
    localStorage.setItem("livepad.session", sid);
  }, sessionId);
  await main.goto(`${base}/#token=${token}`);
  await until(() => main.evaluate((sid) => window.livepad?.conn?.state?.id === sid, sessionId));
  const kind = await main.evaluate(() => window.livepadPopOut?.host.kind);
  check("B popup host chosen when Document PiP is absent", kind === "popup", kind);
  const targetP = new Promise((res) => ctx.once("targetcreated", res));
  await main.click("#pop-out");
  const target = await Promise.race([targetP, sleep(5000).then(() => null)]);
  const pop = target ? await target.page() : null;
  if (pop) await until(() => pop.url().includes("view=overlay"), 5000);
  check("B Pop out opens the overlay view in a popup", !!pop && pop.url().includes("view=overlay"), pop?.url().replace(token, "<token>"));
  if (pop) {
    await pop.setViewport({ width: 480, height: 360 });
    await until(() => pop.evaluate((sid) => window.livepadOverlay?.conn?.state?.id === sid, sessionId));
    const layer = await main.evaluate(() => ({ shown: !document.getElementById("popped").hidden, note: document.getElementById("pop-note").textContent }));
    await main.screenshot({ path: join(SHOTS, "r3w-popup-main-popped.png") });
    check("B main view shows Popped out with the popup's one line", layer.shown && layer.note.length > 10, layer.note);
    const n0 = await main.evaluate(() => window.livepad.conn.state.strokes.length);
    const box = await pop.$eval("#canvas", (c) => c.getBoundingClientRect().toJSON());
    await pop.mouse.move(box.x + 120, box.y + 120);
    await pop.mouse.down();
    await pop.mouse.move(box.x + 330, box.y + 220, { steps: 10 });
    await pop.mouse.up();
    const got = await until(() => main.evaluate((n) => window.livepad.conn.state.strokes.length > n, n0), 4000);
    await pop.screenshot({ path: join(SHOTS, "r3w-popup-overlay.png") });
    check("B a stroke drawn in the popup is on the main page", !!got);
    const second = await main.evaluate(async () => {
      const disabled = document.getElementById("pop-out").disabled;
      const again = await window.livepadPopOut.popOut();
      return { disabled, again };
    });
    await sleep(500);
    const pages = (await ctx.pages()).length;
    check("B a second Pop out cannot open while one is up", second.disabled && second.again === false && pages === 2, `button disabled ${second.disabled}, popOut() ${second.again}, pages ${pages}`);
    const closed = new Promise((res) => pop.once("close", res));
    await main.click("#pop-in");
    const gone = await Promise.race([closed.then(() => true), sleep(3000).then(() => false)]);
    const after = await main.evaluate(() => document.getElementById("popped").hidden);
    check("B Pop in closes the popup and the main view returns", gone && after);
  }
  // a blocked popup: window.open returns null; the line offers a link that opens it
  await main.evaluate(() => {
    window.__open = window.open;
    window.open = () => null;
  });
  await main.click("#pop-out");
  await sleep(200);
  const blocked = await main.evaluate(() => ({ title: document.querySelector(".lp-popped-title")?.textContent, link: !!document.getElementById("pop-open"), popInShown: document.getElementById("pop-in").getBoundingClientRect().width > 0 }));
  await main.screenshot({ path: join(SHOTS, "r3w-popup-blocked.png") });
  await main.evaluate(() => (window.open = window.__open));
  const t2 = new Promise((res) => ctx.once("targetcreated", res));
  await main.click("#pop-open");
  const opened = await Promise.race([t2, sleep(4000).then(() => null)]);
  const popped = await main.evaluate(() => window.livepadPopOut.host.state().poppedOut);
  check("B a blocked popup shows a line with a link that opens it (no Pop in while nothing is out)", blocked.link && !blocked.popInShown && !!opened && popped, `${blocked.title}; opened ${!!opened}`);
  await main.evaluate(() => window.livepadPopOut.popIn());
  await ctx.close();
}

if (ONLY.includes("C")) {
  // Document PiP: chrome-headless-shell has none; full Chromium in new headless mode is tried next.
  const shellHas = await (async () => {
    const p = await browser.newPage();
    await p.goto(`${base}/healthz`);
    const v = await p.evaluate(() => "documentPictureInPicture" in window);
    await p.close();
    return v;
  })();
  console.log(`  chrome-headless-shell has documentPictureInPicture: ${shellHas}`);
  const PIP_CHROME = process.env.PIP_CHROME ?? join(homedir(), "Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium");
  const full = shellHas ? browser : await puppeteer.launch({ executablePath: PIP_CHROME, headless: true, args: launchArgs() });
  if (!shellHas) browsers.push(full);
  const main = await full.newPage();
  await main.setViewport({ width: 1000, height: 700 });
  main.on("console", (m) => m.type() === "error" && errors.push(`pip main: ${m.text()}`));
  await main.evaluateOnNewDocument((sid) => localStorage.setItem("livepad.session", sid), sessionId);
  await main.goto(`${base}/#token=${token}`);
  await until(() => main.evaluate((sid) => window.livepad?.conn?.state?.id === sid, sessionId));
  const has = await main.evaluate(() => ({ api: "documentPictureInPicture" in window, kind: window.livepadPopOut?.host.kind }));
  check(`C ${shellHas ? "chrome-headless-shell" : "full Chromium (new headless)"} has Document PiP on localhost and the page picks it`, has.api && has.kind === "docpip", JSON.stringify(has));
  if (has.kind === "docpip") {
    const n0 = await main.evaluate(() => window.livepad.conn.state.strokes.length);
    const tP = new Promise((res) => full.once("targetcreated", res));
    await main.click("#pop-out");
    const t = await Promise.race([tP, sleep(5000).then(() => null)]);
    const popped = await until(() => main.evaluate(() => window.livepadPopOut.host.state().poppedOut), 4000);
    const pipInfo = await main.evaluate(() => {
      const w = window.documentPictureInPicture.window;
      if (!w) return null;
      const c = w.document.querySelector("canvas.lp-ov-canvas");
      return { canvas: !!c, w: w.innerWidth, h: w.innerHeight, sheets: w.document.styleSheets.length };
    });
    check("C Pop out opens a Document PiP window with the canvas in it", !!popped && !!pipInfo?.canvas, `${JSON.stringify(pipInfo)}; target ${t ? t.type() : "none"}`);
    // screenshot of the PiP target through the browser
    let pipPage = null;
    if (t) {
      try {
        pipPage = await t.asPage();
      } catch {
        pipPage = null;
      }
    }
    if (pipPage) {
      await sleep(400);
      await pipPage.screenshot({ path: join(SHOTS, "r3w-pip-window.png") }).catch((e) => console.log(`  PiP screenshot: ${e.message}`));
    }
    // draw in the PiP window: synthetic pointer events (the PiP document has no CDP input of its own here)
    await main.evaluate(() => {
      const w = window.documentPictureInPicture.window;
      const c = w.document.querySelector("#canvas"); // the top one of the three
      c.setPointerCapture = () => {}; // synthetic pointers are not active pointers
      const r = c.getBoundingClientRect();
      const ev = (type, x, y) => new w.PointerEvent(type, { pointerId: 3, pointerType: "mouse", button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: r.left + x, clientY: r.top + y, pressure: 0.5, bubbles: true });
      c.dispatchEvent(ev("pointerdown", 60, 60));
      for (let i = 1; i <= 10; i++) c.dispatchEvent(ev("pointermove", 60 + i * 20, 60 + i * 10));
      c.dispatchEvent(ev("pointerup", 260, 160));
    });
    // the main page is another client: the stroke reaches it only through the server
    const reached = await until(() => main.evaluate((n) => window.livepad.conn.state.strokes.length > n, n0), 4000);
    const pipClient = await main.evaluate(() => window.documentPictureInPicture.window?.livepadOverlay?.conn !== window.livepad.conn);
    check("C a stroke drawn in the PiP window reaches the server (seen by the main page's own connection)", !!reached && pipClient, `PiP has its own connection: ${pipClient}`);
    await main.evaluate(() => window.documentPictureInPicture.window?.close());
    const back = await until(() => main.evaluate(() => !window.livepadPopOut.host.state().poppedOut && document.getElementById("popped").hidden), 4000);
    check("C closing the PiP window pops in", !!back);
  }
  if (!shellHas) await full.close();
  else await main.close();
}

if (ONLY.includes("D")) {
  const p = await overlayPage(browser, { w: 480, h: 360, scheme: "light", host: { kind: "electron", caps: ALL, png: capturePng } });
  await p.mouse.move(240, 180);
  await sleep(250);
  const ok = await p.evaluate(() => window.livepadOverlay.view.capture());
  const rect = await p.evaluate(() => window.__hostCalls.find((c) => c[0] === "capture")?.[1]);
  const ref = await until(() => p.evaluate(() => {
    const st = window.livepadOverlay.conn.state;
    return st.pages.find((x) => x.id === st.currentPageId)?.refImage ?? null;
  }), 4000);
  check("D Capture puts the host's PNG on the server as the page's picture", ok && !!ref, `${ref}; rect ${JSON.stringify(rect)}`);
  // the server normalises pictures (re-encodes), so compare size and colour, not bytes
  const stored = await p.evaluate(async (url) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    return { w: img.naturalWidth, h: img.naturalHeight, px: [...g.getImageData(c.width >> 1, c.height >> 1, 1, 1).data].slice(0, 3) };
  }, `${base}/img/${sessionId}/${ref}?token=${token}`);
  check("D the stored picture is the host's PNG (size and colour)", stored.w === 64 && stored.h === 48 && stored.px.join() === CAPTURE_RGB.join(), JSON.stringify(stored));
  await p.evaluate(() => document.querySelector(".lp-ov").dispatchEvent(new MouseEvent("pointerleave")));
  await sleep(900);
  // a pixel inside the page, a tenth in from its left edge, half way down
  const ovPx = await p.evaluate(() => {
    const v = window.livepadOverlay.view;
    const r = v.pageRect();
    const c = v.canvas.flat();
    const d = c.getContext("2d").getImageData(Math.round((r.x + r.width * 0.1) * devicePixelRatio), Math.round((r.y + r.height * 0.5) * devicePixelRatio), 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
  });
  await p.screenshot({ path: join(SHOTS, "r3w-capture-overlay.png") });
  const main = await browser.newPage();
  await main.setViewport({ width: 1000, height: 700 });
  await main.evaluateOnNewDocument((sid) => localStorage.setItem("livepad.session", sid), sessionId);
  await main.goto(`${base}/#token=${token}`);
  await until(() => main.evaluate((sid) => window.livepad?.conn?.state?.id === sid, sessionId));
  await sleep(800);
  const mainPx = await main.evaluate(() => {
    const app = window.livepad.app;
    const vp = app.canvas.vp;
    const st = window.livepad.conn.state;
    const pg = st.pages.find((x) => x.id === st.currentPageId);
    const c = app.canvas.flat();
    const x = Math.round((vp.ox + 100 * vp.scale) * devicePixelRatio);
    const y = Math.round((vp.oy + (1000 / pg.aspect) * 0.5 * vp.scale) * devicePixelRatio);
    const d = c.getContext("2d").getImageData(x, y, 1, 1).data;
    return [d[0], d[1], d[2]];
  });
  await main.screenshot({ path: join(SHOTS, "r3w-capture-main.png") });
  const isCap = (px) => Math.abs(px[0] - CAPTURE_RGB[0]) < 12 && Math.abs(px[1] - CAPTURE_RGB[1]) < 12 && Math.abs(px[2] - CAPTURE_RGB[2]) < 12;
  check("D the overlay still hides the capture", !isCap(ovPx), `overlay pixel ${ovPx}`);
  check("D the main view shows the capture", isCap(mainPx), `main pixel ${mainPx}`);
  // every Send takes a fresh picture, and the picture is on the page before the Send goes out
  const sendOnce = () =>
    p.evaluate(async () => {
      const { conn, view } = window.livepadOverlay;
      const refNow = () => conn.state.pages.find((x) => x.id === conn.state.currentPageId)?.refImage ?? null;
      const real = conn.send.bind(conn);
      let sends = 0;
      conn.send = (m) => (m.type === "send" && sends++, real(m));
      const before = window.__hostCalls.filter((c) => c[0] === "capture").length;
      await Promise.all([view.send(), view.send()]); // a double click sends once
      conn.send = real;
      await new Promise((r) => setTimeout(r, 300));
      const line = document.querySelector(".lp-ov-line");
      return { sends, captures: window.__hostCalls.filter((c) => c[0] === "capture").length - before, ref: refNow(), line: line.hidden ? "" : line.textContent };
    });
  const s1 = await sendOnce();
  const s2 = await sendOnce();
  check("D every Send takes a fresh picture, a double click sends once", s1.sends === 1 && s2.sends === 1 && s1.captures === 1 && s2.captures === 1 && s1.ref !== ref && s2.ref !== s1.ref && /^refs\/cap_/.test(s2.ref), JSON.stringify([s1, s2]));
  // a refusal shows one line
  await p.evaluate(() => {
    window.livepadHost.captureUnder = async () => null;
  });
  const refused = await p.evaluate(async () => {
    const r = await window.livepadOverlay.view.capture();
    const line = document.querySelector(".lp-ov-line");
    return { r, shown: !line.hidden, text: line.textContent };
  });
  await p.screenshot({ path: join(SHOTS, "r3w-capture-refused.png") });
  check("D a refused capture shows one line", refused.r === false && refused.shown, refused.text);
  const s3 = await sendOnce();
  check("D a refused picture does not stop the Send, and says so", s3.sends === 1 && s3.ref === s2.ref && /without the picture/.test(s3.line), JSON.stringify(s3));
  await main.close();
  await p.close();
}

if (ONLY.includes("E")) {
  // a fresh page with no picture, so the paper is all there is
  const { id: sid2 } = await (await api("/api/sessions", { method: "POST", body: JSON.stringify({ title: "Overlay clear", project: "r3w" }) })).json();
  // the last one: the desktop app with no glass behind it (Windows, or Reduce Transparency), where the edge is drawn
  for (const [tint, edge] of [[0, false], [40, false], [0, true]]) {
    const p = await browser.newPage();
    await p.setViewport({ width: 480, height: 360 });
    await p.evaluateOnNewDocument(fakeHost, "electron", ALL, null, null, edge ? { width: 12, glass: false } : null);
    await p.evaluateOnNewDocument((t) => localStorage.setItem("livepad.overlay", JSON.stringify({ v: 2, tint: t, showCapture: false })), tint);
    await p.goto(`${base}/?view=overlay&session=${sid2}&tint=${tint}#token=${token}`);
    await until(() => p.evaluate((sid) => window.livepadOverlay?.conn?.state?.id === sid, sid2));
    // one stroke so ink pixels exist
    if (tint === 0 && !edge) {
      await p.evaluate(() => (window.livepadOverlay.view.tools.widthIdx = 2)); // thick, so the line has opaque pixels at this scale
      await p.mouse.move(100, 180);
      await p.mouse.down();
      await p.mouse.move(380, 180, { steps: 12 });
      await p.mouse.up();
      await sleep(300);
    }
    await p.evaluate(() => document.querySelector(".lp-ov").dispatchEvent(new MouseEvent("pointerleave")));
    await sleep(900);
    const file = join(SHOTS, `r3w-transparent-tint${tint}${edge ? "-edge" : ""}.png`);
    const png = await p.screenshot({ omitBackground: true, encoding: "base64" });
    writeFileSync(file, Buffer.from(png, "base64"));
    const px = await p.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0);
      const at = (x, y) => [...g.getImageData(Math.round(x * img.width), Math.round(y * img.height), 1, 1).data];
      const st = window.livepadOverlay.conn.state;
      const pg = st.pages.find((x) => x.id === st.currentPageId);
      let ink = [0, 0, 0, 0];
      for (let py = Math.round(img.height * 0.45); py <= img.height * 0.55; py++) {
        const v = at(0.5, py / img.height);
        if (v[3] > ink[3]) ink = v;
      }
      return { blank: at(0.5, 0.2), ink, corner: at(0.012, 0.5), aspect: pg.aspect, dims: [img.width, img.height] };
    }, png);
    // the line is 1.6 px wide here, so a pixel it half misses is covered 3/4 (alpha 191); over 200 came from joints painted twice
    if (edge) check("E with an edge and no glass: a solid ring, and the page inside it is still see-through", px.blank[3] === 0 && px.corner[3] === 255, `blank ${px.blank}, ring ${px.corner}`);
    else if (tint === 0) check("E tint 0: alpha 0 where nothing is drawn, the ink is there in its colour", px.blank[3] === 0 && px.ink[3] >= 185 && px.ink[0] < 60, `blank ${px.blank}, ink ${px.ink}, page aspect ${px.aspect.toFixed(3)}, shot ${px.dims}`);
    else check("E tint 40 %: the paper's alpha is the tint", Math.abs(px.blank[3] - 102) <= 3, `blank ${px.blank} (expected alpha 102)`);
    await p.close();
  }
}

if (ONLY.includes("F")) {
  // F. a LAN address is not a secure context: no Document PiP, the popup is used; main view shots with the Pop out button
  const lan = process.env.LAN_IP ?? (await import("node:os")).networkInterfaces().en0?.find((i) => i.family === "IPv4")?.address;
  if (lan) {
    const ctx = await browser.createBrowserContext();
    const main = await ctx.newPage();
    await main.setViewport({ width: 1000, height: 700 });
    const lanBase = base.replace("localhost", lan);
    await main.evaluateOnNewDocument((sid) => localStorage.setItem("livepad.session", sid), sessionId);
    await main.goto(`${lanBase}/#token=${token}`);
    await until(() => main.evaluate((sid) => window.livepad?.conn?.state?.id === sid, sessionId));
    const info = await main.evaluate(() => ({ secure: window.isSecureContext, pip: "documentPictureInPicture" in window, kind: window.livepadPopOut?.host.kind }));
    const tP = new Promise((res) => ctx.once("targetcreated", res));
    await main.click("#pop-out");
    const t = await Promise.race([tP, sleep(5000).then(() => null)]);
    const pop = t ? await t.page() : null;
    if (pop) await until(() => pop.url().includes("view=overlay"), 5000);
    const joined = pop ? await until(() => pop.evaluate((sid) => window.livepadOverlay?.conn?.state?.id === sid, sessionId), 8000) : null;
    check("F on a LAN address the popup is used and its overlay joins the session", !info.secure && info.kind === "popup" && !!joined, `${JSON.stringify(info)}; popup joined ${!!joined}`);
    await main.evaluate(() => window.livepadPopOut.popIn());
    await ctx.close();
  } else check("F LAN address found", false);
  const p = await browser.newPage();
  await p.evaluateOnNewDocument((sid) => localStorage.setItem("livepad.session", sid), sessionId);
  for (const [w, h, name] of [[1440, 900, "wide"], [412, 915, "portrait"], [915, 412, "landscape"]]) {
    await p.setViewport({ width: w, height: h });
    await p.goto(`${base}/#token=${token}`);
    await until(() => p.evaluate((sid) => window.livepad?.conn?.state?.id === sid, sessionId));
    await sleep(500);
    await p.screenshot({ path: join(SHOTS, `r3w-main-${name}.png`) });
    const r = await p.$eval("#pop-out", (e) => e.getBoundingClientRect().toJSON());
    // top-bar items must not overlap each other
    const overlaps = await p.evaluate(() => {
      const items = [...document.querySelectorAll(".topbar .top-left > *, .topbar .top-right > *, .topbar .lp-more > *")].filter((e) => e.getBoundingClientRect().width > 0 && !e.classList.contains("lp-more"));
      const out = [];
      for (let i = 0; i < items.length; i++)
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i].getBoundingClientRect();
          const b = items[j].getBoundingClientRect();
          if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) out.push(`${items[i].id || items[i].className} / ${items[j].id || items[j].className}`);
        }
      return out;
    });
    const ok = w <= 600 ? r.width === 0 : r.width > 0 && r.right <= w;
    check(`F main ${name}: Pop out button ${w <= 600 ? "hidden at phone width" : "inside the window"}; top-bar overlaps`, ok, `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}; overlaps: ${overlaps.join(", ") || "none"}`);
  }
  await p.close();
}

check("no console errors", errors.length === 0, errors.slice(0, 3).join(" | "));
for (const b of browsers) await b.close().catch(() => {});
srv.stop();
writeFileSync(join(COMMITTED, "..", "..", "..", "web", "e2e", ".tmp", "overlay-results.json"), JSON.stringify(results, null, 1));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
