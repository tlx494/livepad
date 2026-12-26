// Finding the server (architecture-review-3, decision 2): a server on another
// computer if one is chosen, else the one already running on this computer
// (say, a LaunchAgent), else the server bundled inside the app. Never a
// second server beside a running one. Everything that touches the outside
// world comes in as a dependency so the choice tests with fakes.

import { join } from "node:path";
import type { DesktopSettings } from "./settings.js";

export type Health = { kind: "livepad"; platform?: string } | { kind: "none" } | { kind: "foreign"; detail: string };

export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/**
 * What answers on `origin`: LivePad (its /healthz JSON), nothing (connection
 * refused), or something else holding the port. Windows takes about 2 s to
 * refuse a connection to a closed local port, hence the long timeout.
 */
export async function probeHealth(fetchFn: FetchLike, origin: string, timeoutMs = 5000): Promise<Health> {
  let res;
  try {
    res = await fetchFn(`${origin}/healthz`, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    const err = e as { name?: string; code?: string; cause?: { code?: string } };
    const code = err.cause?.code ?? err.code;
    if (code === "ECONNREFUSED" || code === "EADDRNOTAVAIL" || code === "ENOTFOUND" || code === "EHOSTUNREACH" || code === "ENETUNREACH") return { kind: "none" };
    if (err.name === "TimeoutError" || err.name === "AbortError") return { kind: "foreign", detail: "no answer" };
    return { kind: "foreign", detail: code ?? err.name ?? "error" };
  }
  let body = "";
  try {
    body = await res.text();
  } catch {
    /* empty body */
  }
  try {
    const j = JSON.parse(body) as { ok?: unknown; clients?: unknown; platform?: unknown };
    if (res.ok && j && j.ok === true && typeof j.clients === "number") return { kind: "livepad", ...(typeof j.platform === "string" ? { platform: j.platform } : {}) };
  } catch {
    /* not JSON */
  }
  return { kind: "foreign", detail: `HTTP ${res.status}` };
}

export function configDir(env: NodeJS.ProcessEnv, home: string): string {
  return env.LIVEPAD_CONFIG_DIR || join(home, ".config", "livepad");
}

export function readToken(readFile: (p: string) => string | undefined, dir: string): string | undefined {
  const t = readFile(join(dir, "token"))?.trim();
  return t ? t : undefined;
}

export type Choice =
  | { kind: "remote"; origin: string; host: string; token: string; up: boolean }
  | { kind: "running"; origin: string; token: string }
  | { kind: "noToken"; origin: string; path: string }
  | { kind: "start"; port: number; origin: string }
  | { kind: "foreign"; port: number; detail: string };

export interface ChooseDeps {
  fetch: FetchLike;
  readFile: (p: string) => string | undefined;
  configDir: string;
}

export const localOrigin = (port: number) => `http://127.0.0.1:${port}`;

export async function chooseServer(s: DesktopSettings, d: ChooseDeps): Promise<Choice> {
  if (s.remote) {
    const origin = `http://${s.remote.host}`;
    const h = await probeHealth(d.fetch, origin);
    return { kind: "remote", origin, host: s.remote.host, token: s.remote.token, up: h.kind === "livepad" };
  }
  const origin = localOrigin(s.port);
  const h = await probeHealth(d.fetch, origin);
  if (h.kind === "livepad") {
    const token = readToken(d.readFile, d.configDir);
    return token ? { kind: "running", origin, token } : { kind: "noToken", origin, path: join(d.configDir, "token") };
  }
  if (h.kind === "foreign") return { kind: "foreign", port: s.port, detail: h.detail };
  return { kind: "start", port: s.port, origin };
}

/** The environment of the bundled server. */
export function bundledEnv(o: {
  base: NodeJS.ProcessEnv;
  port: number;
  dataDir: string;
  webDist: string;
  configDir: string;
  platform: NodeJS.Platform;
}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(o.base)) if (typeof v === "string") env[k] = v;
  // Electron's own variables must not leak into the server's Node
  delete env.ELECTRON_RUN_AS_NODE;
  env.LIVEPAD_PORT = String(o.port);
  env.LIVEPAD_DATA_DIR = o.dataDir;
  env.LIVEPAD_WEB_DIST = o.webDist;
  env.LIVEPAD_CONFIG_DIR = o.configDir;
  if (o.platform !== "darwin") env.LIVEPAD_CAFFEINATE = "0";
  return env;
}

/** Where the server and web build sit: inside the app when packaged, the checkout when run from source. */
export function resourcePaths(root: string): { serverMain: string; webDist: string; serverDir: string } {
  return { serverMain: join(root, "server", "dist", "main.js"), webDist: join(root, "web", "dist"), serverDir: join(root, "server") };
}

/** Wait for /healthz to say LivePad, or for the process to stop, or the time to run out. */
export async function waitHealthy(
  fetchFn: FetchLike,
  origin: string,
  o: { timeoutMs: number; stepMs?: number; exited: () => boolean; sleep?: (ms: number) => Promise<void> },
): Promise<"up" | "exited" | "timeout"> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const step = o.stepMs ?? 200;
  const t0 = Date.now();
  for (;;) {
    if (o.exited()) return "exited";
    const h = await probeHealth(fetchFn, origin, 1500);
    if (h.kind === "livepad") return "up";
    if (o.exited()) return "exited";
    if (Date.now() - t0 >= o.timeoutMs) return "timeout";
    await sleep(step);
  }
}
