// Proof listener: joins a session as "web" and prints every stroke.progress and op it receives,
// then a per-stroke summary (progress message count, first-to-last span) when it exits.
// Usage: node tools/listen.mjs <host:port> <token> <sessionId> <seconds>   (needs server/node_modules/ws)
import { createRequire } from "node:module";
const require = createRequire(new URL("../../server/package.json", import.meta.url));
const WebSocket = require("ws");
const [host, token, sessionId, secs = "30"] = process.argv.slice(2);
const ws = new WebSocket(`ws://${host}/ws?token=${encodeURIComponent(token)}`);
const strokes = new Map(); // stroke id -> { count, first, last, points }
ws.on("open", () => ws.send(JSON.stringify({ v: 1, type: "hello", role: "web", clientId: "cl_listen", sessionId, clientMono: 0 })));
ws.on("message", (data) => {
  const m = JSON.parse(data.toString());
  const now = Date.now();
  if (m.type === "state") return console.log(`joined ${m.state.id}`);
  if (m.type === "stroke.progress") {
    const s = strokes.get(m.id) ?? { count: 0, first: now, last: now, points: 0 };
    s.count += 1; s.last = now; s.points += m.points.length;
    strokes.set(m.id, s);
    return;
  }
  if (m.type === "op") console.log(`op ${m.op.type}${m.op.stroke ? " " + m.op.stroke.id : ""}`);
});
ws.on("error", (e) => { console.error(e.message); process.exit(1); });
setTimeout(() => {
  for (const [id, s] of strokes) console.log(`progress ${id}: ${s.count} messages over ${s.last - s.first} ms, ${s.points} points`);
  ws.close(); process.exit(0);
}, Number(secs) * 1000);
