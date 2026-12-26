// Shared helpers for the light desktop app's acceptance runs (Mac and Windows).
// The app is driven through its control channel (feature e2e, src-tauri/src/testctl.rs).
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { connect, createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const lightDir = join(here, "..");
export const repo = join(lightDir, "..");

/** what the app started last has printed: a crash says why there */
export let lastOutput = () => "";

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

/** Everything a run starts, killed by process id when it ends, whatever happens. */
export function reaper(hardMs) {
  const pids = new Set();
  const killAll = () => {
    for (const p of pids) {
      try {
        process.kill(p, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
  };
  process.on("exit", killAll);
  for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
  if (hardMs)
    setTimeout(() => {
      console.log(`FAIL the run was stopped after ${hardMs} ms`);
      process.exit(3);
    }, hardMs).unref();
  return { add: (p) => (pids.add(p), p), drop: (p) => pids.delete(p), killAll };
}

/** Is nothing listening on 127.0.0.1:port? */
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

/** An empty folder for one test profile, under desktop-light/out/test-profile. */
export function fresh(name) {
  const d = join(lightDir, "out", "test-profile", name);
  rmSync(d, { recursive: true, force: true });
  mkdirSync(d, { recursive: true });
  return d;
}

const STUBS = { LIVEPAD_HOST: "127.0.0.1", LIVEPAD_CAFFEINATE: "0", LIVEPAD_AUDIO_AAC: "0", LIVEPAD_STT: "stub", LIVEPAD_DIRECTOR: "stub", LIVEPAD_IMAGEGEN: "stub" };

/** Our own LivePad server (stub providers) from the worktree's server/dist. */
export function startServer({ port, dataDir, configDir }) {
  const p = spawn(process.execPath, [join(repo, "server", "dist", "main.js")], {
    env: { ...process.env, ...STUBS, LIVEPAD_PORT: String(port), LIVEPAD_DATA_DIR: dataDir, LIVEPAD_CONFIG_DIR: configDir, LIVEPAD_WEB_DIST: join(repo, "web", "dist"), LIVEPAD_DEBUG: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  p.stdout.on("data", (d) => (log += d));
  p.stderr.on("data", (d) => (log += d));
  return { proc: p, log: () => log };
}

async function freePort() {
  return new Promise((r) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => r(port));
    });
  });
}

/**
 * On a Mac somebody shares with the tests: start nothing while they are at it.
 * (The first test builds made themselves the active app at launch, hidden or not.)
 * LIVEPAD_E2E_BESIDE_USER=1 once `mac.mjs focus` has passed for that very build.
 */
export function onlyWhileAway() {
  if (process.platform !== "darwin" || process.env.LIVEPAD_E2E_BESIDE_USER === "1") return;
  let mode;
  try {
    mode = JSON.parse(readFileSync(join(homedir(), ".cache", "presence", "state.json"), "utf8")).mode;
  } catch {
    return; // not that Mac
  }
  if (mode !== "away") throw new Error("somebody is using this Mac: no test window now");
}

/**
 * A test instance of the app: LIVEPAD_TEST=1 (no Dock icon, no shortcuts and no
 * menu-bar item on the Mac, windows at most 480 by 360 bottom-right, shown
 * without focus), its own data folder, web storage in memory.
 */
export async function launchApp({ exe, port, userData, configDir, hidden = true, env = {}, onStart = null }) {
  onlyWhileAway();
  const control = await freePort();
  const token = randomBytes(12).toString("hex");
  const t0 = Date.now();
  const p = spawn(exe, [], {
    env: {
      ...process.env,
      ...STUBS,
      LIVEPAD_TEST: "1",
      LIVEPAD_TEST_HIDDEN: hidden ? "1" : "0",
      LIVEPAD_TEST_CONTROL: String(control),
      LIVEPAD_TEST_TOKEN: token,
      LIVEPAD_PORT: String(port),
      LIVEPAD_USER_DATA: userData,
      ...(configDir ? { LIVEPAD_CONFIG_DIR: configDir } : {}),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  onStart?.(p.pid);
  let out = "";
  lastOutput = () => out;
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (out += d));
  let exited = false;
  p.on("exit", () => (exited = true));
  const req = async (method, path, body) => {
    const r = await fetch(`http://127.0.0.1:${control}${path}`, { method, headers: { "X-LivePad-Test": token, connection: "close" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const j = await r.json();
    if (!r.ok) throw new Error(`${path} ${body?.op ?? body?.window ?? ""}: ${j.error}`);
    return j;
  };
  const app = {
    pid: p.pid,
    proc: p,
    started: t0,
    log: () => out,
    exited: () => exited,
    state: () => req("GET", "/state"),
    windows: () => req("GET", "/windows"),
    /** runs `fn` (or a function body) in a window's page; arguments go in as JSON */
    eval: async (window, code, ...args) => {
      const body = typeof code === "function" ? `return (${code})(...${JSON.stringify(args)})` : code;
      return (await req("POST", "/eval", { window, code: body })).value;
    },
    call: (op, o = {}) => req("POST", "/call", { op, ...o }),
    quit: async () => {
      await req("POST", "/call", { op: "quit" }).catch(() => {});
      return until(() => exited, 10000, 50);
    },
  };
  const up = await until(async () => exited || (await app.windows().catch(() => null)), 20000, 50);
  if (!up || exited) throw new Error(`the app did not start:\n${out}`);
  return app;
}

/** The session id once the window's page shows the web client joined to a session. */
export async function joined(app, window = "main", ms = 20000) {
  return until(() => app.eval(window, "return (window.livepad||window.livepadOverlay)?.conn?.state?.id ?? null").catch(() => null), ms, 50);
}

/**
 * One stroke across #canvas with synthetic pointer events on pointer id 1 (the
 * mouse), from x0 to x1 of its width at y of its height; null or the error.
 */
export function stroke(app, window, { x0 = 0.25, x1 = 0.75, y = 0.5, n = 20, wave = 0 } = {}) {
  return app.eval(
    window,
    async (o) => {
      const c = document.getElementById("canvas");
      const r = c.getBoundingClientRect();
      const ev = (type, x, yy, buttons) =>
        c.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: "mouse", isPrimary: true, button: type === "pointermove" ? -1 : 0, buttons, clientX: x, clientY: yy, pressure: buttons ? 0.5 : 0, bubbles: true, cancelable: true }));
      const px = (i) => r.left + r.width * (o.x0 + ((o.x1 - o.x0) * i) / o.n);
      const py = (i) => r.top + r.height * o.y + Math.sin(i / 2.5) * o.wave;
      try {
        ev("pointerdown", px(0), py(0), 1);
        for (let i = 1; i <= o.n; i++) {
          ev("pointermove", px(i), py(i), 1);
          await new Promise((q) => setTimeout(q, 8));
        }
        ev("pointerup", px(o.n), py(o.n), 0);
        return null;
      } catch (e) {
        return String(e);
      }
    },
    { x0, x1, y, n, wave },
  );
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

/** e2e/backdrop.swift, one question at a time. */
export async function startBackdrop(bin, maxMs, { hidden = false, look = null } = {}) {
  onlyWhileAway();
  const p = spawn(bin, [String(maxMs), ...(hidden ? ["hidden"] : []), ...(look ? look.split(" ") : [])], { stdio: ["pipe", "pipe", "ignore"] });
  const waiting = [];
  let buf = "";
  p.stdout.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) waiting.shift()?.(JSON.parse(buf.slice(0, i)));
  });
  const next = () => Promise.race([new Promise((r) => waiting.push(r)), sleep(5000).then(() => ({ error: "no answer" }))]);
  const ready = await next();
  return {
    proc: p,
    ready,
    ask: (line) => {
      const a = next();
      p.stdin.write(line + "\n");
      return a;
    },
    stop: () => p.kill(),
  };
}
