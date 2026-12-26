// Shared helpers for the desktop app's acceptance runs (Mac and Windows).
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { connect, createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
export const desktopDir = join(here, "..");
export const repo = join(desktopDir, "..");
export const electronBin = createRequire(import.meta.url)("electron");

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function until(fn, ms = 15000, step = 100) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await sleep(step);
  }
  return null;
}

export function checker() {
  const results = [];
  const check = (name, ok, detail = "") => {
    results.push({ name, ok: !!ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
    return !!ok;
  };
  const skip = (name, why) => {
    results.push({ name, ok: null, detail: why });
    console.log(`SKIP ${name} (${why})`);
  };
  return { results, check, skip };
}

/** Is anything listening on 127.0.0.1:port? */
export async function portFree(port) {
  // a listener on *:port does not stop a bind to 127.0.0.1 on the Mac, so also try to connect
  const connects = await new Promise((resolve) => {
    const c = connect({ port, host: "127.0.0.1" });
    c.once("connect", () => (c.destroy(), resolve(true)));
    c.once("error", () => resolve(false));
  });
  if (connects) return false;
  return new Promise((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });
}

export async function health(origin) {
  try {
    const r = await fetch(`${origin}/healthz`, { signal: AbortSignal.timeout(3000) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

/** Our own LivePad server (stub providers) from the worktree's server/dist. */
export function startServer({ port, dataDir, configDir }) {
  const p = spawn(process.execPath, [join(repo, "server", "dist", "main.js")], {
    env: {
      ...process.env,
      LIVEPAD_PORT: String(port),
      LIVEPAD_HOST: "127.0.0.1",
      LIVEPAD_DATA_DIR: dataDir,
      LIVEPAD_CONFIG_DIR: configDir,
      LIVEPAD_WEB_DIST: join(repo, "web", "dist"),
      LIVEPAD_DEBUG: "1",
      LIVEPAD_CAFFEINATE: "0",
      LIVEPAD_AUDIO_AAC: "0",
      LIVEPAD_STT: "stub",
      LIVEPAD_DIRECTOR: "stub",
      LIVEPAD_IMAGEGEN: "stub",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  p.stdout.on("data", (d) => (log += d));
  p.stderr.on("data", (d) => (log += d));
  return { proc: p, log: () => log };
}

/**
 * A test instance of the app: LIVEPAD_TEST=1 (no Dock icon, no shortcuts on
 * the Mac, windows at most 480 by 360 bottom-right, shown without focus),
 * its own user-data folder, muted.
 */
export async function launchApp({ port, userData, configDir, hidden = true, executablePath, env = {} }) {
  const packaged = !!executablePath;
  return electron.launch({
    executablePath: executablePath ?? electronBin,
    args: packaged ? ["--mute-audio"] : [desktopDir, "--mute-audio"],
    env: {
      ...process.env,
      LIVEPAD_TEST: "1",
      LIVEPAD_TEST_HIDDEN: hidden ? "1" : "0",
      LIVEPAD_PORT: String(port),
      LIVEPAD_USER_DATA: userData,
      ...(configDir ? { LIVEPAD_CONFIG_DIR: configDir } : {}),
      LIVEPAD_HOST: "127.0.0.1",
      LIVEPAD_STT: "stub",
      LIVEPAD_DIRECTOR: "stub",
      LIVEPAD_IMAGEGEN: "stub",
      LIVEPAD_AUDIO_AAC: "0",
      ...env,
    },
    timeout: 30000,
  });
}

export const appState = (app) => app.evaluate(() => globalThis.__livepad.state());

/** The main window's page once it shows the web client joined to a session. */
export async function mainPage(app, origin, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    for (const p of app.windows()) {
      if (!p.url().startsWith(origin)) continue;
      if (new URL(p.url()).searchParams.get("view") === "overlay") continue;
      const id = await p.evaluate(() => window.livepad?.conn?.state?.id ?? null).catch(() => null);
      if (id) return p;
    }
    await sleep(150);
  }
  return null;
}

/** Draws one stroke with the mouse across the middle of #canvas; returns the stroke count before. */
export async function drawStroke(page, frac = 0.5) {
  const box = await page.$eval("#canvas", (c) => {
    const r = c.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  const n0 = await page.evaluate(() => window.livepad.conn.state.strokes.length);
  const y = box.y + box.h * frac;
  await page.mouse.move(box.x + box.w * 0.25, y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + box.w * (0.25 + i * 0.04), y + Math.sin(i / 2) * 20, { steps: 2 });
  await page.mouse.up();
  return n0;
}

/** The stroke.add lines the server wrote for a session (its own store on disk). */
export function storedStrokes(dataDir, sessionId) {
  const p = join(dataDir, sessionId, "events.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter((e) => e && (e.type === "stroke.add" || e.msg?.type === "stroke.add" || e.op?.type === "stroke.add"))
    .map((e) => e.stroke ?? e.msg?.stroke ?? e.op?.stroke);
}

export function sessionsIn(dataDir) {
  try {
    return readdirSync(dataDir).filter((d) => existsSync(join(dataDir, d, "events.jsonl")));
  } catch {
    return [];
  }
}

/** Pixel alpha of a window's own picture (webContents.capturePage), sampled in the main process. */
export async function windowAlpha(app, urlPart, points) {
  return app.evaluate(
    async ({ BrowserWindow }, { urlPart, points }) => {
      const w = BrowserWindow.getAllWindows().find((b) => b.webContents.getURL().includes(urlPart));
      if (!w) return null;
      const img = await w.webContents.capturePage();
      const size = img.getSize();
      const bmp = img.toBitmap();
      const scale = size.width / w.getContentBounds().width;
      const at = ([x, y]) => {
        const px = Math.min(size.width - 1, Math.round(x * scale));
        const py = Math.min(size.height - 1, Math.round(y * scale));
        const i = (py * size.width + px) * 4;
        return { b: bmp[i], g: bmp[i + 1], r: bmp[i + 2], a: bmp[i + 3] };
      };
      return { size, samples: points.map(at), png: img.toPNG().toString("base64") };
    },
    { urlPart, points },
  );
}

export function startBackdrop(bounds, ms = 20000) {
  const p = spawn(electronBin, [join(here, "backdrop.cjs"), `--bounds=${bounds.x},${bounds.y},${bounds.width},${bounds.height}`, "--mute-audio"], {
    env: { ...process.env, BACKDROP_MS: String(ms), ELECTRON_ENABLE_LOGGING: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines = [];
  let buf = "";
  p.stdout.on("data", (d) => {
    buf += d;
    const parts = buf.split("\n");
    buf = parts.pop();
    lines.push(...parts.filter(Boolean));
  });
  p.stderr.on("data", () => {});
  return { proc: p, lines };
}
