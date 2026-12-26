/* global clearTimeout */
// Helpers for the walk-through scripts: the controllable stub server (slow-server.ts) and pages to look at.
import { fork } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { agentOn, CHROME, launchArgs, repo, sleep, until } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const { build } = createRequire(join(repo, "server", "package.json"))("esbuild");

/** [entry]: slow-server.ts, or keys-server.ts with [extra] environment; [agent] false: no session to send to. */
export async function slowServer(port, { entry = "slow-server.ts", extra = {}, agent = true, from } = {}) {
  const base = `http://localhost:${port}`;
  if (await fetch(`${base}/healthz`).catch(() => null)) throw new Error(`port ${port} is taken: stop the old server first`);
  const out = join(repo, "server", "dist", "e2e-server.js");
  await build({ entryPoints: [join(here, entry)], outfile: out, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
  const root = join(here, ".tmp");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, ".gitignore"), "*\n");
  const tmp = from ?? mkdtempSync(join(root, "walk-")); // `from`: the folder of an earlier run, with its designs
  const env = { ...process.env, LIVEPAD_PORT: String(port), LIVEPAD_DATA_DIR: join(tmp, "data"), LIVEPAD_CONFIG_DIR: join(tmp, "config"), LIVEPAD_WEB_DIST: join(repo, "web", "dist"), LIVEPAD_DEBUG: "1", LIVEPAD_CAFFEINATE: "0", LIVEPAD_STT: "stub", LIVEPAD_DIRECTOR: "stub", LIVEPAD_IMAGEGEN: "stub", ...extra };
  const srv = { base, tmp, token: "", child: null, log: "", agent: null };
  srv.up = async () => {
    const child = fork(out, [], { env, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    child.stdout.on("data", (d) => (srv.log += d));
    child.stderr.on("data", (d) => (srv.log += d));
    srv.child = child;
    srv.token = await new Promise((res, rej) => {
      child.on("message", (m) => m.token && res(m.token));
      child.on("exit", (c, sig) => {
        if (c) console.log(`server exited ${c ?? sig}\n${srv.log.split("\n").slice(-25).join("\n")}`);
        rej(new Error(`server exited ${c}`));
      });
    });
    if (agent) srv.agent = await agentOn(base, srv.token);
  };
  srv.down = () =>
    new Promise((r) => {
      const hard = setTimeout(() => srv.child.kill("SIGKILL"), 4000); // a stubbed answer still on its way can hold the close up
      srv.child.on("exit", () => (clearTimeout(hard), r()));
      srv.child.kill("SIGTERM");
    });
  let n = 0;
  srv.cmd = (cmd, args = {}) =>
    new Promise((res) => {
      const id = ++n;
      const on = (m) => m.ack === id && (srv.child.off("message", on), res(m));
      srv.child.on("message", on);
      srv.child.send({ cmd, n: id, ...args });
    });
  srv.api = (p, init) => fetch(`${base}${p}${p.includes("?") ? "&" : "?"}token=${srv.token}`, init);
  srv.session = async (title, project) => (await (await srv.api("/api/sessions", { method: "POST", body: JSON.stringify({ title, ...(project ? { project } : {}) }) })).json()).id;
  await srv.up();
  return srv;
}

export const launch = (extra = []) => puppeteer.launch({ executablePath: CHROME, headless: true, args: launchArgs(extra) });

/** A fresh browser profile at one size. `path` defaults to the paired main view. */
export async function openPage(browser, srv, { w = 1440, h = 900, dark = false, paired = true, sid, path = "/", touch = false, before, beforeArgs = [], dpr = 1 } = {}) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  // the address, or nobody finds out what was missing; the token stays out of the log
  page.on("console", (m) => m.type() === "error" && !m.location().url?.endsWith("/livepad/version.json") && page.errors.push(`${m.text()} ${(m.location().url ?? "").split(/[?#]/)[0]}`));
  await page.setViewport({ width: w, height: h, hasTouch: touch, deviceScaleFactor: dpr });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }]);
  if (sid) await page.evaluateOnNewDocument((s) => localStorage.setItem("livepad.session", s), sid);
  if (before) await page.evaluateOnNewDocument(before, ...beforeArgs);
  await page.goto(`${srv.base}${path}${paired ? `#token=${srv.token}` : ""}`);
  await sleep(500);
  return page;
}

export async function canvasBox(page) {
  return page.$eval("#canvas", (c) => c.getBoundingClientRect().toJSON());
}

/** Points are fractions of the canvas. */
export async function draw(page, pts, { hold = 0 } = {}) {
  const b = await canvasBox(page);
  const at = ([x, y]) => [b.x + b.width * x, b.y + b.height * y];
  await page.mouse.move(...at(pts[0]));
  await page.mouse.down();
  for (const p of pts.slice(1)) await page.mouse.move(...at(p), { steps: 6 });
  if (hold) await sleep(hold);
  await page.mouse.up();
}

/** A little house, so a screenshot looks like something. */
export async function house(page, cx = 0.5, cy = 0.5, r = 0.14) {
  await draw(page, [[cx - r, cy], [cx + r, cy], [cx + r, cy + r * 1.6], [cx - r, cy + r * 1.6], [cx - r, cy]]);
  await draw(page, [[cx - r * 1.2, cy], [cx, cy - r * 1.2], [cx + r * 1.2, cy]]);
}

/** The desktop app's side, with everything; `capture` is ok | refused | never | slow. */
export function desktopHost(capture) {
  const st = { poppedOut: true, clickThrough: false, windowOpacity: 1 };
  const fns = new Set();
  const emit = () => fns.forEach((f) => f({ ...st }));
  const png = async () => {
    const c = document.createElement("canvas");
    c.width = 480;
    c.height = 360;
    const x = c.getContext("2d");
    x.fillStyle = "#d8e4f0";
    x.fillRect(0, 0, 480, 360);
    x.fillStyle = "#334";
    for (let i = 0; i < 9; i++) x.fillRect(30, 30 + i * 34, 180 + ((i * 97) % 220), 10);
    return new Promise((r) => c.toBlob(r, "image/png"));
  };
  window.livepadHost = {
    v: 1,
    kind: "electron",
    caps: { popOut: true, alwaysOnTop: true, transparent: true, clickThrough: true, windowOpacity: true, captureUnder: true, resize: true },
    clickThroughShortcut: "Ctrl+Alt+Shift+T",
    popOut: async () => false,
    popIn: async () => {},
    state: () => ({ ...st }),
    onState: (f) => (fns.add(f), () => fns.delete(f)),
    setClickThrough: async (on) => ((st.clickThrough = on), emit()),
    setWindowOpacity: async (v) => ((st.windowOpacity = v), emit()),
    setSize: async () => {},
    captureUnder: async () => {
      if (capture === "refused") return null;
      if (capture === "never") return new Promise(() => {});
      if (capture === "slow") await new Promise((r) => setTimeout(r, 2500));
      return png();
    },
  };
}

export { sleep, until };
