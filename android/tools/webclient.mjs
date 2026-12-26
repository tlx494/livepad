// Minimal second client for proof runs: joins as "web" and sends the messages given as JSON args.
// Usage: node tools/webclient.mjs <host:port> <token> '<json msg>' ...   (needs server/node_modules/ws)
import { createRequire } from "node:module";
const require = createRequire(new URL("../../server/package.json", import.meta.url));
const WebSocket = require("ws");
const [host, token, ...msgs] = process.argv.slice(2);
const ws = new WebSocket(`ws://${host}/ws?token=${encodeURIComponent(token)}`);
ws.on("open", () => ws.send(JSON.stringify({ v: 1, type: "hello", role: "web", clientId: "cl_proof_web", clientMono: 0 })));
ws.on("message", (data) => {
  const m = JSON.parse(data.toString());
  if (m.type !== "state") return;
  for (const raw of msgs) ws.send(JSON.stringify({ v: 1, ...JSON.parse(raw) }));
  console.log(`state: session ${m.state.id}, ${m.state.strokes.length} strokes, live ${m.state.live}, rounds ${m.state.rounds.length}`);
  setTimeout(() => ws.close(), 500);
});
ws.on("error", (e) => { console.error(e.message); process.exit(1); });
