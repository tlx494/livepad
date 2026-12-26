// Logging WebSocket proxy for proof runs: listens on <listenPort>, forwards everything to <target>,
// and prints each client-sent presence message with a timestamp (the server relays presence without logging it).
// Usage: node tools/wsproxy.mjs <listenPort> <targetHost:port>   (needs server/node_modules/ws)
import http from "node:http";
import { createRequire } from "node:module";
const require = createRequire(new URL("../../server/package.json", import.meta.url));
const WebSocket = require("ws");
const [listenPort, target] = process.argv.slice(2);
const server = http.createServer((req, res) => {
  const up = http.request({ host: target.split(":")[0], port: Number(target.split(":")[1]), path: req.url, method: req.method, headers: req.headers },
    (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
  up.on("error", () => { res.writeHead(502); res.end(); });
  req.pipe(up);
});
const wss = new WebSocket.Server({ server });
wss.on("connection", (client, req) => {
  const upstream = new WebSocket(`ws://${target}${req.url}`, { headers: { authorization: req.headers.authorization ?? "" } });
  const queue = [];
  upstream.on("open", () => { for (const q of queue) upstream.send(q); queue.length = 0; });
  client.on("message", (d) => {
    const text = d.toString();
    try { const m = JSON.parse(text); if (m.type === "presence") console.log(`${new Date().toISOString()} presence active=${m.active}`); } catch {}
    if (upstream.readyState === WebSocket.OPEN) upstream.send(text); else queue.push(text);
  });
  upstream.on("message", (d) => client.readyState === WebSocket.OPEN && client.send(d.toString()));
  client.on("close", () => upstream.close());
  upstream.on("close", () => client.close());
  upstream.on("error", () => client.close());
});
server.listen(Number(listenPort), () => console.log(`proxy ${listenPort} -> ${target}`));
