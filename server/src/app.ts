// Composition root: HTTP routes, WebSocket hub, MCP endpoint, live engine.
import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Config } from "./config.js";
import { newId } from "./ids.js";
import { BudgetGuard } from "./live/budget.js";
import { LiveEngine } from "./live/engine.js";
import { pushReference } from "./live/actions.js";
import { RoundRunner } from "./live/rounds.js";
import { LivepadMcp } from "./mcp/server.js";
import { namesRoutes } from "./names/routes.js";
import type { Computer } from "./net/computer.js";
import { Hub } from "./net/hub.js";
import { inside, json, readBody, requestUrl, safeHeaders, sendFile, text, type RouteCtx } from "./net/http.js";
import { importRoutes } from "./net/routes-import.js";
import { keysRoutes } from "./net/routes-keys.js";
import { localApi } from "./net/routes-local.js";
import { createKeyChecker, type KeyChecker } from "./keys/check.js";
import { readKey, redactSecrets } from "./keys/store.js";
import type { Stt } from "./providers/types.js";
import { sessionRoutes } from "./net/routes-sessions.js";
import { syncRoutes } from "./net/routes-sync.js";
import { ensureThumb } from "./render/export.js";
import { Caffeinate } from "./net/caffeinate.js";
import { PairCodes } from "./net/pair-code.js";
import { MIC_TEST_PATH, MicTest } from "./net/mic-test.js";
import { PairKey, sameOrigin } from "./net/pairing.js";
import { pairRoutes } from "./net/routes-pair.js";
import { speechAvailable } from "./providers/stt-select.js";
import { cleanupOn, makeCleaner } from "./speech/wire.js";
import { makeProviders, ownGpu, picturesAvailable, type Providers } from "./providers/select.js";
import { Deliverer, openMessage, webhookPush, type PhonePush } from "./review/deliver.js";
import { reviewRoutes } from "./review/routes.js";
import { ReviewSets } from "./review/sets.js";
import { FeedbackWatcher } from "./review/watcher.js";
import { SessionStore } from "./session/store.js";
import { ServerSettingsStore, settingsDefaults } from "./settings.js";
import { strings } from "./strings.js";
import { VERSION } from "../../shared/src/version.js";

/** The server's version, in /healthz (shown in Android Settings): shared/version.json. */
export const SERVER_VERSION = VERSION;

export { stubProviders, type Providers } from "./providers/select.js";

export function isLoopback(req: IncomingMessage): boolean {
  const a = req.socket.remoteAddress ?? "";
  return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
}

function localHost(req: IncomingMessage): boolean {
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host ?? "");
}

/**
 * A program on this computer, for what takes no key. Not another device (address), not a page whose own name was
 * pointed here (Host), not any page in a browser: those send Origin, or, for a plain picture or script tag that
 * carries no Origin, Sec-Fetch-Site.
 */
function ownProgram(req: IncomingMessage): boolean {
  return isLoopback(req) && localHost(req) && !req.headers.origin && (req.headers["sec-fetch-site"] ?? "none") === "none";
}

export interface App {
  server: Server;
  store: SessionStore;
  /** v1.1 server settings; builder B's live code reads options, penIdleMs, warmOnOpen, secondGpu from it */
  settings: ServerSettingsStore;
  engine: LiveEngine;
  mcp: LivepadMcp;
  /** the key as it is now */
  readonly token: string;
  computer: Computer;
  /** what a phone can pair with now (net/pair-code.ts) */
  pairCodes: PairCodes;
  listen(): Promise<number>;
  close(): Promise<void>;
}

export interface AppOptions {
  checkKey?: KeyChecker;
  /** how long a Claude Code session with no request open still counts as connected (tests) */
  agentGraceMs?: number;
  /** somebody has opened the pairing page or panel */
  onPairing?: () => void;
}

export function createApp(cfg: Config, given?: Providers, log: (m: string) => void = console.log, push: PhonePush = webhookPush(cfg.configDir, log), opts: AppOptions = {}): App {
  let providers = given ?? makeProviders(cfg, log);
  const key = new PairKey(cfg.configDir);
  const store = new SessionStore(cfg.dataDir);
  const settings = new ServerSettingsStore(cfg.dataDir, settingsDefaults(cfg));
  // The guard keeps this object by reference, so a settings change moves the caps at once.
  const caps = { sessionAud: settings.get().capSessionAud, dayAud: settings.get().capDayAud };
  settings.onChange((next) => {
    caps.sessionAud = next.capSessionAud;
    caps.dayAud = next.capDayAud;
  });
  const budget = new BudgetGuard(caps, join(cfg.dataDir, "budget-day.json"));
  const runner = new RoundRunner(cfg, providers.director, providers.imageGen, budget, providers.mood);
  runner.available = picturesAvailable(providers);
  const engine = new LiveEngine(cfg, runner, budget, providers.stt, providers.imageGen);
  engine.useSettings(() => settings.get(), (fn) => settings.onChange(fn));
  if (providers.cleanup) engine.useCleaner(makeCleaner(cfg, providers.cleanup, () => cleanupOn(settings.get()), budget, log));
  const mcp = new LivepadMcp(cfg, store, runner, opts.agentGraceMs);
  const caffeinate = new Caffeinate(cfg.caffeinate, log);
  const hub = new Hub(key, store, engine, log, (n) => caffeinate.clients(n), () => settings.get());
  // round 2 (P): a computer without speech-to-text (Linux, Windows, or the sidecar not built) says so
  // round 4 (V): asked each time, because a Deepgram key can arrive while the server runs
  const speech = () => speechAvailable(providers.stt);
  hub.speechAvailable = speech;
  hub.picturesAvailable = () => runner.available;
  hub.agentConnected = () => mcp.presence.connected;
  hub.ownGpu = () => ownGpu(providers);
  mcp.presence.onChange = () => hub.refreshState();
  engine.watched = (s) => hub.joined(s.id);
  const bindStt = (stt: Stt) => {
    stt.onAvailable?.((ok) => {
      if (providers.stt !== stt) return;
      log(`speech: ${ok ? "available again" : "no engine works now"}`);
      hub.refreshState();
    });
  };
  bindStt(providers.stt);
  // round 5 (W): the mic test in Settings has a socket of its own and keeps nothing
  const micTest = new MicTest(key, providers.stt);
  const reloadProviders = async (): Promise<void> => {
    const next = makeProviders(cfg, log);
    const cleaner = next.cleanup ? makeCleaner(cfg, next.cleanup, () => cleanupOn(settings.get()), budget, log) : undefined;
    runner.setProviders({
      director: next.director,
      imageGen: next.imageGen,
      ...(next.mood ? { mood: next.mood } : {}),
      available: picturesAvailable(next),
    });
    await engine.setProviders({ stt: next.stt, imageGen: next.imageGen, ...(cleaner ? { cleaner } : {}) });
    micTest.setStt(next.stt);
    providers = next;
    bindStt(next.stt);
    hub.refreshState();
  };
  const keys = keysRoutes({
    checkKey: opts.checkKey ?? createKeyChecker({ anthropicModel: cfg.director.model }),
    reloadProviders,
    picturesAvailable: () => runner.available,
    speechAvailable: speech,
  });
  // round 3 (S): frames, the change feed and drawing for the terminal pane (loopback only)
  const local = localApi(hub, store, speech);
  settings.onChange((next) => {
    // every connected client hears about it; joined sessions get their budget with the new caps
    hub.broadcastAll({ v: 1, type: "settings", settings: next });
    for (const s of hub.joinedSessions()) budget.sync(s);
  });
  // round 7: pictures put up for him, and what he makes of them
  const sets = new ReviewSets(cfg.dataDir);
  const deliverer = new Deliverer(hub, sets, push);
  // one he has not seen comes up as soon as the app is there
  hub.phoneJoined = (send) => {
    const set = sets.unseen(Date.now());
    if (set && store.get(set.sessionId)) send(openMessage(set));
  };
  const watcher = new FeedbackWatcher(store, sets, cfg.fusion, log, cfg.reviewPauseMs);
  hub.drawing = (s, pageId) => watcher.hold(s, pageId);
  const review = reviewRoutes({ sets, deliverer, watcher });
  let port = cfg.port;

  const authed = (req: IncomingMessage, url: URL) => {
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    return key.matches(url.searchParams.get("token")) || key.matches(bearer);
  };

  const ctx: RouteCtx = { cfg, store, settings, hub, authed, log };
  const pairCodes = new PairCodes();
  const pairing = {
    key,
    codes: pairCodes,
    port: () => port,
    opened: () => opts.onPairing?.(),
    unpaired: () => {
      hub.unpaired();
      micTest.dropOthers();
    },
  };

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = requestUrl(req);
    if (!url) return text(res, 400, strings.badRequest);
    const path = url.pathname;

    if (path === "/mcp") {
      if (!ownProgram(req)) return text(res, 403, strings.forbidden);
      const body = req.method === "POST" ? JSON.parse((await readBody(req, 4 * 1024 * 1024)).toString("utf8") || "null") : undefined;
      return mcp.handleHttp(req, res, body);
    }

    if (path === "/api/claude/events") {
      // Send events for the stdio bridge (SSE)
      if (!ownProgram(req)) return text(res, 403, strings.forbidden);
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.write(": connected\n\n");
      const project = url.searchParams.get("project") || undefined;
      const unsub = mcp.subscribe(project, (e) => res.write(`event: send\ndata: ${JSON.stringify(e)}\n\n`));
      const left = mcp.presence.enter(`events-${randomUUID()}`);
      const keep = setInterval(() => res.write(": ping\n\n"), 25000);
      req.on("close", () => {
        clearInterval(keep);
        unsub();
        left();
      });
      return;
    }

    if (await pairRoutes(req, res, url, ctx, pairing)) return;
    if (await keys(req, res, url, ctx)) return;

    if (path === "/healthz") return json(res, 200, { ok: true, version: SERVER_VERSION, clients: hub.count(), speech: speech(), speechEngine: providers.stt.name, platform: process.platform, ...(sameOrigin(req.headers.host, undefined) || authed(req, url) ? { computerId: hub.computer.id, computerName: hub.computer.name } : {}) });

    if (path.startsWith("/img/")) {
      if (!authed(req, url)) return text(res, 401, strings.forbidden);
      const [, , sid, ...rest] = path.split("/");
      const s = sid ? store.get(sid) : undefined;
      const rel = rest.map(decodeURIComponent).join("/");
      if (s && rel.startsWith("thumbs/")) {
        // thumbs/<pageId>-<rev>.jpg: rendered on first request, then cached (the name changes with the page)
        const thumb = await ensureThumb(s, rel);
        if (!thumb) return text(res, 404, strings.notFound);
        return sendFile(res, thumb, "private, max-age=31536000, immutable");
      }
      const file = s && /^(refs|gens|snapshots)\//.test(rel) ? inside(s.dir, rel) : undefined;
      if (!file || !existsSync(file)) return text(res, 404, strings.notFound);
      return sendFile(res, file, "private, max-age=31536000, immutable");
    }

    if (await sessionRoutes(req, res, url, ctx)) return;
    if (await syncRoutes(req, res, url, ctx)) return;
    if (await importRoutes(req, res, url, ctx)) return;
    if (await review(req, res, url, ctx)) return;
    if (await local.routes(req, res, url, ctx)) return;
    if (await namesRoutes(cfg, req, res, url, authed(req, url))) return;

    const refs = /^\/api\/sessions\/([a-z0-9_]+)\/refs$/.exec(path);
    if (refs && req.method === "POST") {
      if (!authed(req, url)) return text(res, 401, strings.forbidden);
      const s = store.get(refs[1]!);
      if (!s) return text(res, 404, strings.notFound);
      const page = await pushReference(s, await readBody(req, 32 * 1024 * 1024));
      return json(res, 200, { page });
    }

    if (path === "/api/debug/transcript" && cfg.debugRoutes && isLoopback(req) && req.method === "POST") {
      // Test hook: inject a transcript segment as if STT produced it.
      const b = JSON.parse((await readBody(req, 64 * 1024)).toString("utf8")) as { sessionId: string; text: string; final?: boolean; t0?: number; id?: string };
      const s = store.get(b.sessionId);
      if (!s) return text(res, 404, strings.notFound);
      engine.attach(s);
      const t0 = b.t0 ?? Date.now() - 1500;
      const words = b.text.split(/\s+/).filter(Boolean);
      const seg = {
        id: b.id ?? newId("seg"),
        text: b.text,
        final: b.final ?? true,
        t0,
        t1: t0 + words.length * 300,
        words: words.map((w, i) => ({ w, t0: t0 + i * 300, t1: t0 + i * 300 + 250 })),
      };
      engine.transcript(s, seg);
      return json(res, 200, { segment: seg });
    }

    if (req.method === "GET" || req.method === "HEAD") {
      const rel = path === "/" ? "index.html" : path.slice(1);
      const file = inside(cfg.webDist, decodeURIComponent(rel));
      if (file && existsSync(file) && statSync(file).isFile()) return sendFile(res, file, rel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache");
      const index = join(cfg.webDist, "index.html");
      if (existsSync(index)) return sendFile(res, index);
      return text(res, 404, strings.webNotBuilt);
    }
    return text(res, 404, strings.notFound);
  }

  const server = createServer((req, res) => {
    safeHeaders(res);
    route(req, res).catch((e) => {
      // a % that does not decode in the address
      if (e instanceof URIError && !res.headersSent) return text(res, 400, strings.badRequest);
      const secrets = [key.value, readKey(cfg.configDir, "runpod"), readKey(cfg.configDir, "anthropic"), readKey(cfg.configDir, "deepgram")];
      log(redactSecrets(`http error ${req.url?.split("?")[0]}: ${(e as Error).stack ?? e}`, secrets));
      if (!res.headersSent) text(res, 500, "error");
      else res.end();
    });
  });
  server.on("upgrade", (req, socket, head) => {
    // from here on Node no longer listens for errors of this socket: one that hangs up would end the server
    socket.on("error", () => socket.destroy());
    (req.url?.split("?")[0] === MIC_TEST_PATH ? micTest : hub).upgrade(req, socket, head);
  });

  return {
    server,
    store,
    settings,
    engine,
    mcp,
    get token() {
      return key.value;
    },
    computer: hub.computer,
    pairCodes,
    listen: () =>
      new Promise((ok) => {
        server.listen(cfg.port, cfg.host, () => {
          port = (server.address() as AddressInfo).port;
          watcher.recheck();
          ok(port);
        });
      }),
    close: async () => {
      engine.stop();
      await watcher.flush();
      local.close();
      hub.close();
      caffeinate.clients(0);
      await mcp.close();
      server.closeAllConnections();
      await new Promise<void>((ok) => server.close(() => ok()));
    },
  };
}
