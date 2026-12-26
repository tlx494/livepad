// Shared helpers for builder W's e2e scripts (input.mjs, overlay.mjs):
// own server with stub providers, headless Chrome (muted), a raw WebSocket client.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = dirname(fileURLToPath(import.meta.url));
export const repo = join(here, "..", "..");
export const PORT = Number(process.env.E2E_PORT ?? 7792);
export const base = `http://localhost:${PORT}`;
export const CHROME =
  process.env.CHROME ??
  join(homedir(), "Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell");
export const SHOTS = join(repo, "docs", "reports", "shots");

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
  };
  return { results, check };
}

/** A session listening like Claude Code does, so that Send is there. Returns what ends it. */
export async function agentOn(at, token) {
  const ac = new AbortController();
  const r = await fetch(`${at}/api/claude/events?token=${token}`, { signal: ac.signal });
  if (!r.ok) throw new Error(`no agent: HTTP ${r.status}`);
  void r.body?.pipeTo(new WritableStream()).catch(() => {});
  return () => ac.abort();
}

/** Starts the server from this worktree's server/dist with stub providers; data under web/e2e/.tmp. */
export async function startServer() {
  if (await fetch(`${base}/healthz`).catch(() => null)) throw new Error(`port ${PORT} is taken: stop the old server first`);
  const root = join(here, ".tmp");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, ".gitignore"), "*\n"); // test data never gets committed
  const tmp = mkdtempSync(join(root, "run-"));
  const server = spawn(process.execPath, [join(repo, "server", "dist", "main.js")], {
    env: {
      ...process.env,
      LIVEPAD_PORT: String(PORT),
      LIVEPAD_DATA_DIR: join(tmp, "data"),
      LIVEPAD_CONFIG_DIR: join(tmp, "config"),
      LIVEPAD_WEB_DIST: process.env.LIVEPAD_WEB_DIST ?? join(repo, "web", "dist"),
      LIVEPAD_DEBUG: "1",
      LIVEPAD_CAFFEINATE: "0",
      LIVEPAD_STT: "stub",
      LIVEPAD_DIRECTOR: "stub",
      LIVEPAD_IMAGEGEN: "stub",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  server.stdout.on("data", (d) => (log += d));
  server.stderr.on("data", (d) => (log += d));
  server.on("exit", (code, sig) => console.log(`server exited ${code ?? sig}\n${log.split("\n").slice(-15).join("\n")}`));
  const up = await until(async () => (await fetch(`${base}/healthz`).catch(() => null))?.ok, 10000);
  if (!up) throw new Error(`server did not start\n${log}`);
  const pairHtml = await (await fetch(`${base}/pair`)).text();
  const token = /id="token">([0-9a-f]{64})</.exec(pairHtml)?.[1];
  if (!token) throw new Error("no token on /pair");
  const api = (p, init) => fetch(`${base}${p}${p.includes("?") ? "&" : "?"}token=${token}`, init);
  await agentOn(base, token);
  return { server, token, api, tmp, log: () => log, stop: () => server.kill("SIGTERM") };
}

/** A raw WebSocket client (the `ws` package from server/node_modules). */
export function wsClient(token, { role, clientId, sessionId }) {
  const require = createRequire(join(repo, "server", "package.json"));
  const WebSocket = require("ws");
  const sock = new WebSocket(`ws://localhost:${PORT}/ws?token=${token}`);
  const msgs = [];
  const opened = new Promise((res, rej) => {
    sock.on("open", res);
    sock.on("error", rej);
  });
  const closed = new Promise((res) => sock.on("close", res));
  sock.on("message", (d, isBinary) => {
    if (isBinary) return;
    try {
      msgs.push(JSON.parse(String(d)));
    } catch {
      /* not json */
    }
  });
  const send = (m) => sock.send(JSON.stringify(m));
  return {
    msgs,
    send,
    closed,
    async hello() {
      await opened;
      send({ v: 1, type: "hello", role, clientId, sessionId, clientMono: Math.round(performance.now()) });
      await until(() => msgs.some((m) => m.type === "state"), 5000);
    },
    close: () => sock.close(),
  };
}

export function launchArgs(extra = []) {
  // Settings asks danielodea.com for the newest version: never from a test
  return ["--mute-audio", "--no-first-run", "--no-default-browser-check", "--host-resolver-rules=MAP danielodea.com ~NOTFOUND", ...extra];
}
