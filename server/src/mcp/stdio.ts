// stdio bridge for Claude Code channels. Claude Code only registers channel
// listeners on servers it spawns over stdio, so this small process (started
// by Claude Code through server/mcp.json, loaded per session by the
// `livepad` shell function) relays tools to the running LivePad server's
// /mcp endpoint and relays its notifications/claude/channel events back.
// LIVEPAD_PROJECT (default: the working directory's name) tells the server
// which project's Sends this bridge wants.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { basename } from "node:path";
import { MCP_INSTRUCTIONS } from "./server.js";

const PROJECT = process.env.LIVEPAD_PROJECT || basename(process.cwd());
const BASE = process.env.LIVEPAD_MCP_URL ?? "http://127.0.0.1:7777/mcp";
const URL_ = `${BASE}${BASE.includes("?") ? "&" : "?"}project=${encodeURIComponent(PROJECT)}`;
const err = (m: string) => process.stderr.write(`[livepad-mcp] ${m}\n`);

const server = new Server(
  { name: "livepad", version: "0.1.0" },
  { capabilities: { tools: {}, experimental: { "claude/channel": {} } }, instructions: MCP_INSTRUCTIONS },
);

let client: Client | null = null;
let connecting: Promise<Client> | null = null;

async function connectOnce(): Promise<Client> {
  const c = new Client({ name: "livepad-stdio-bridge", version: "0.1.0" });
  c.fallbackNotificationHandler = async (n) => {
    if (n.method === "notifications/claude/channel") await server.notification(n as never);
  };
  const t = new StreamableHTTPClientTransport(new URL(URL_));
  t.onclose = () => {
    if (client === c) client = null;
  };
  await c.connect(t);
  return c;
}

async function ensure(): Promise<Client> {
  if (client) return client;
  if (!connecting) {
    connecting = (async () => {
      let lastErr: unknown;
      for (let i = 0; i < 10; i++) {
        try {
          client = await connectOnce();
          return client;
        } catch (e) {
          lastErr = e;
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
      throw new Error(`LivePad server not reachable at ${URL_}: ${String(lastErr)}`);
    })().finally(() => (connecting = null));
  }
  return connecting;
}

// Tell the user how to start the local server if it is not listening yet.
const START =
  process.platform === "darwin"
    ? "open the LivePad app, or run npm start in the server folder"
    : "open LivePad, or run npm start in the server folder";
const DOWN = `LivePad server not running on ${BASE}. Start it: ${START}.`;

server.setRequestHandler(ListToolsRequestSchema, async () => (await ensure()).listTools());

server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
  const token = req.params._meta?.progressToken;
  const call = async (c: Client) =>
    c.callTool({ name: req.params.name, arguments: req.params.arguments ?? {} }, undefined, {
      signal: extra.signal,
      timeout: 21 * 60 * 1000,
      resetTimeoutOnProgress: true,
      ...(token !== undefined
        ? {
            onprogress: (p) => {
              extra.sendNotification({ method: "notifications/progress", params: { ...p, progressToken: token } }).catch(() => {});
            },
          }
        : {}),
    });
  try {
    return await call(await ensure());
  } catch (e) {
    // server restarted: our HTTP MCP session is gone; reconnect once and retry
    err(`call failed, reconnecting: ${String(e)}`);
    client = null;
    try {
      return await call(await ensure());
    } catch {
      return { content: [{ type: "text", text: DOWN }], isError: true };
    }
  }
});

await server.connect(new StdioServerTransport());

// Keep a live connection so channel events can arrive; reconnect after server restarts.
setInterval(() => {
  const c = client;
  if (!c) {
    ensure().catch((e) => err(String(e)));
    return;
  }
  c.ping().catch(() => {
    if (client === c) client = null;
  });
}, 15000).unref();
ensure().catch((e) => err(String(e)));
