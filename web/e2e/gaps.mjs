/* global atob, Blob, Event */
// Round 3 builder F: the web gap fixes, proven in headless Chrome (muted) against this
// worktree's server on E2E_PORT with stub providers.
//   1. a 480 px wide main window: strokes reach the server with numbers for x and y
//   3. the desktop app's commands: livepadhost:capture runs the overlay's capture (page picture set),
//      livepadhost:popout runs the main view's pop out
//   6. no opacity row in the More menu; the Fit chip shows after a zoom and fits again on a click;
//      screenshots of the top bar at 412 px (portrait) and 915 px (landscape)
//   9. local mode (no token): draws, keeps the page in localStorage, offers "Pair a computer"
// Usage: E2E_PORT=7796 node web/e2e/gaps.mjs   (server/dist and web/dist built)
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { base, checker, CHROME, launchArgs, SHOTS, sleep, startServer, until, wsClient } from "./lib.mjs";

const { results, check } = checker();
const srv = await startServer();
const { token, api } = srv;
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: launchArgs() });
const fail = async (e) => {
  console.log(`\n${e.stack ?? e}\n--- server log ---\n${srv.log().split("\n").slice(-20).join("\n")}`);
  await browser.close().catch(() => {});
  srv.stop();
  process.exit(1);
};
process.on("unhandledRejection", fail);

const shot = (p, name) => p.screenshot({ path: join(SHOTS, `r3f-web-${name}.png`) });

/** A fake desktop-app host, installed before load; records calls in window.__hostCalls. */
function fakeHost(poppedOut, png) {
  const state = { poppedOut, clickThrough: false, windowOpacity: 1 };
  const fns = new Set();
  window.__hostCalls = [];
  window.livepadHost = {
    v: 1,
    kind: "electron",
    caps: { popOut: true, alwaysOnTop: true, transparent: true, clickThrough: true, windowOpacity: true, captureUnder: true, resize: true },
    popOut: async (o) => {
      window.__hostCalls.push(["popOut", o]);
      return true;
    },
    popIn: async () => void window.__hostCalls.push(["popIn"]),
    state: () => ({ ...state }),
    onState: (f) => (fns.add(f), () => fns.delete(f)),
    setClickThrough: async () => {},
    setWindowOpacity: async () => {},
    setSize: async () => {},
    captureUnder: async (r) => {
      window.__hostCalls.push(["capture", r]);
      const bin = atob(png);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return new Blob([u8], { type: "image/png" });
    },
  };
}
// 1 by 1 orange PNG
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

async function mainPage(sessionId, w, h, opts = {}) {
  const p = await browser.newPage();
  await p.setViewport({ width: w, height: h });
  if (opts.host) await p.evaluateOnNewDocument(fakeHost, false, PNG);
  await p.evaluateOnNewDocument((sid) => localStorage.setItem("livepad.session", sid), sessionId);
  await p.goto(`${base}/#token=${token}`);
  await until(() => p.evaluate((sid) => window.livepad?.conn?.state?.id === sid, sessionId));
  await sleep(300);
  return p;
}

async function drag(p, x0, y0, x1, y1) {
  await p.mouse.move(x0, y0);
  await p.mouse.down();
  await p.mouse.move(x1, y1, { steps: 8 });
  await p.mouse.up();
}

try {
  const newSession = async (title) => (await (await api("/api/sessions", { method: "POST", body: JSON.stringify({ title, project: "r3f" }) })).json()).id;
  /** The session as the server holds it, read by a fresh socket client. */
  const stateOf = async (id) => {
    const c = wsClient(token, { role: "web", clientId: `cl_f${Math.random().toString(36).slice(2, 8)}`, sessionId: id });
    await c.hello();
    const st = c.msgs.find((m) => m.type === "state")?.state ?? {};
    c.close();
    return st;
  };

  // ---- 1. narrow main windows ----
  for (const [w, h] of [[480, 328], [480, 700]]) {
    const sid = await newSession(`Narrow ${w}x${h}`);
    const p = await mainPage(sid, w, h);
    const cls = await p.$eval("#app", (e) => e.className);
    const box = await p.$eval("#canvas", (c) => {
      const r = c.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    });
    const before = await p.evaluate(() => window.livepad.conn.state.strokes.length);
    await drag(p, box.x + box.w * 0.3, box.y + box.h * 0.5, box.x + box.w * 0.7, box.y + box.h * 0.55);
    await until(() => p.evaluate((n) => window.livepad.conn.state.strokes.length > n, before), 3000);
    const st = await stateOf(sid);
    const pts = (st.strokes ?? []).flatMap((s) => s.points);
    const finite = pts.length > 1 && pts.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y));
    check(`${w}x${h}: layout ${cls}, canvas ${Math.round(box.w)}x${Math.round(box.h)}, stroke stored with numeric x and y`, finite, `${pts.length} points`);
    await shot(p, `main-${w}x${h}`);
    await p.close();
  }

  // ---- 3. desktop app commands ----
  {
    const sid = await newSession("Commands");
    const ov = await browser.newPage();
    await ov.setViewport({ width: 480, height: 360 });
    await ov.evaluateOnNewDocument(fakeHost, true, PNG);
    await ov.goto(`${base}/?view=overlay&session=${sid}#token=${token}`);
    await until(() => ov.evaluate((s) => window.livepadOverlay?.conn?.state?.id === s, sid));
    await ov.evaluate(() => window.dispatchEvent(new Event("livepadhost:capture")));
    const ref = await until(async () => (await stateOf(sid)).pages?.[0]?.refImage, 5000);
    const calls = await ov.evaluate(() => window.__hostCalls.map((c) => c[0]));
    check("livepadhost:capture runs the overlay's capture and the picture becomes the page's", calls.includes("capture") && !!ref, `${calls.join(",")} ref=${ref}`);
    await ov.close();

    const main = await mainPage(sid, 1200, 800, { host: true });
    await main.evaluate(() => window.dispatchEvent(new Event("livepadhost:popout")));
    await until(() => main.evaluate(() => window.__hostCalls.some((c) => c[0] === "popOut")), 3000);
    const pop = await main.evaluate(() => window.__hostCalls.find((c) => c[0] === "popOut")?.[1]);
    check("livepadhost:popout runs the main view's pop out with the session and page", pop?.sessionId === sid && typeof pop?.pageId === "string", JSON.stringify(pop));
    await main.close();
  }

  // ---- 6. menu, Fit chip, top bar ----
  {
    const sid = await newSession("Juggling Woman arm study");
    const p = await mainPage(sid, 1200, 800);
    await p.click("#lp-more");
    await sleep(200);
    const opacityInMenu = await p.$("#lp-menu #lp-opacity, #lp-menu input[type=range]");
    check("the More menu has no opacity slider (the strip footer has it)", !opacityInMenu);
    await p.keyboard.press("Escape");
    await p.mouse.click(5, 790);
    const fitHidden0 = await p.$eval("#fit-chip", (e) => e.hidden);
    const box = await p.$eval("#canvas", (c) => {
      const r = c.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await p.mouse.move(box.x, box.y);
    await p.keyboard.down("Control");
    await p.mouse.wheel({ deltaY: -300 });
    await p.keyboard.up("Control");
    await until(() => p.$eval("#fit-chip", (e) => !e.hidden), 2000);
    const fitShown = await p.$eval("#fit-chip", (e) => !e.hidden);
    await shot(p, "fit-chip");
    await p.click("#fit-chip");
    await until(() => p.$eval("#fit-chip", (e) => e.hidden), 2000);
    const fitHidden1 = await p.$eval("#fit-chip", (e) => e.hidden);
    check("Fit chip: hidden at first, shown after a zoom, gone after a click", fitHidden0 && fitShown && fitHidden1, `${fitHidden0} ${fitShown} ${fitHidden1}`);
    await p.close();

    for (const [w, h, name] of [[412, 915, "topbar-412-portrait"], [915, 412, "topbar-915-landscape"], [360, 780, "topbar-360-portrait"]]) {
      const q = await mainPage(sid, w, h);
      // two pages so the page buttons and the count show
      await q.evaluate(() => window.livepad.conn.send({ v: 1, type: "page.add", page: { id: `pg_${Math.random().toString(36).slice(2, 10)}`, aspect: 0.75 } }));
      await sleep(400);
      const overlap = await q.evaluate(() => {
        const bar = document.querySelector(".topbar");
        if (!bar) return ["no top bar"];
        const els = [...bar.querySelectorAll("button, .title, .live, [role=switch]")].filter((e) => e.offsetParent !== null);
        const out = [];
        for (let i = 0; i < els.length; i++)
          for (let j = i + 1; j < els.length; j++) {
            if (els[i].contains(els[j]) || els[j].contains(els[i])) continue;
            // what shows: each control clipped by the scrolling or clipping box it sits in
            const seen = (e) => {
              const r = e.getBoundingClientRect();
              let left = r.left, right = r.right;
              for (let box = e.parentElement; box; box = box.parentElement) {
                if (getComputedStyle(box).overflowX === "visible") continue;
                const c = box.getBoundingClientRect();
                left = Math.max(left, c.left);
                right = Math.min(right, c.right);
              }
              return { left, right, top: r.top, bottom: r.bottom, width: Math.max(0, right - left) };
            };
            const a = seen(els[i]);
            const b = seen(els[j]);
            if (a.width === 0 || b.width === 0) continue;
            const gap = Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);
            if (gap < 0) out.push(`${els[i].id || els[i].className || els[i].textContent} / ${els[j].id || els[j].className || els[j].textContent} gap ${gap.toFixed(1)}`);
          }
        const r = bar.getBoundingClientRect();
        if (bar.scrollWidth > r.width + 1) out.push(`top bar overflows: ${bar.scrollWidth} > ${r.width}`);
        return out;
      });
      check(`top bar at ${w}x${h}: no controls overlapping, nothing past the edge`, overlap.length === 0, overlap.join("; "));
      await shot(q, name);
      await q.close();
    }
  }

  // ---- 9. local mode, then pairing carries the page to the computer ----
  {
    // a fresh profile: no token stored for this origin
    const ctx = await browser.createBrowserContext();
    const p = await ctx.newPage();
    await p.setViewport({ width: 1000, height: 760 });
    await p.goto(`${base}/`);
    await until(() => p.evaluate(() => !!window.livepad?.conn?.state), 5000);
    const pairHref = await p.$eval(".need.in-strip a", (a) => a.getAttribute("href")).catch(() => null);
    const floating = await p.$$eval("#local-line", (x) => x.length);
    const box = await p.$eval("#canvas", (c) => {
      const r = c.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    });
    await drag(p, box.x + box.w * 0.4, box.y + box.h * 0.4, box.x + box.w * 0.6, box.y + box.h * 0.45);
    await drag(p, box.x + box.w * 0.4, box.y + box.h * 0.6, box.x + box.w * 0.6, box.y + box.h * 0.65);
    await sleep(300);
    const local = await p.evaluate(() => JSON.parse(localStorage.getItem("livepad.local") ?? "null"));
    check("local mode: a page to draw on with no token, nothing floating over it, and Pair a computer in the options area", floating === 0 && pairHref === "/pair");
    check("local mode: two strokes kept in localStorage", local?.strokes?.length === 2, `${local?.strokes?.length}`);
    await p.click("#send");
    await sleep(100);
    const said = await p.$eval(".lp-popover .need", (e) => e.textContent).catch(() => "");
    check("local mode: Send says what it needs, with the way to pair", /paired computer/.test(said) && /Pair a computer/.test(said), said);
    await shot(p, "local-1000");
    await p.reload();
    await until(() => p.evaluate(() => !!window.livepad?.conn?.state), 5000);
    const after = await p.evaluate(() => window.livepad.conn.state.strokes.length);
    check("local mode: the strokes are still there after a reload", after === 2, `${after}`);
    // pairing: the Pair a computer link, then the pair page's web link (the token in the hash)
    await p.click(".need.in-strip a");
    await p.waitForNavigation({ waitUntil: "load" }).catch(() => {});
    const pairPage = p.url();
    await p.goto(`${base}/#token=${token}`);
    const joined = await until(() => p.evaluate((id) => window.livepad?.conn?.state?.id === id, local.id), 8000);
    const onComputer = await stateOf(local.id);
    const cleared = await p.evaluate(() => localStorage.getItem("livepad.local"));
    check("pairing: the local page goes to the computer as session.import with its strokes, and the local copy is cleared",
      !!joined && onComputer.strokes?.length === 2 && cleared === null, `via ${pairPage.replace(base, "")}; strokes on computer ${onComputer.strokes?.length}, local ${cleared === null ? "cleared" : "kept"}`);
    await shot(p, "local-paired");
    await ctx.close();
  }
} catch (e) {
  await fail(e);
}

await browser.close();
srv.stop();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} passed`);
process.exit(failed.length ? 1 : 0);
