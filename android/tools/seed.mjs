// Seeds a test server with sessions for screenshots: 2 projects, 5 sessions with ink, one session
// with 4 pages and 3 live rounds on page 1 (stub image provider). Prints the session ids as JSON.
// Usage: node android/tools/seed.mjs <host:port> <token>   (needs server/node_modules/ws)
import { createRequire } from "node:module";
const require = createRequire(new URL("../../server/package.json", import.meta.url));
const WebSocket = require("ws");
const [host, token] = process.argv.slice(2);
const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const id = (p) => `${p}_seed${Date.now().toString(36)}${(n++).toString(36)}`;

async function create(title, project) {
  const r = await fetch(`http://${host}/api/sessions`, { method: "POST", headers: auth, body: JSON.stringify({ title, project, aspect: 0.75 }) });
  return (await r.json()).id;
}

function join(sessionId) {
  return new Promise((ok, fail) => {
    const ws = new WebSocket(`ws://${host}/ws?token=${encodeURIComponent(token)}`);
    let state;
    ws.on("open", () => ws.send(JSON.stringify({ v: 1, type: "hello", role: "web", clientId: "cl_seed", sessionId, clientMono: 0 })));
    ws.on("message", (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === "state" && !state) { state = m.state; ok({ ws, state, send: (msg) => ws.send(JSON.stringify({ v: 1, ...msg })) }); }
    });
    ws.on("error", fail);
  });
}

/** A wavy line or a circle in page units, as a stroke. */
function shape(pageId, kind, cx, cy, r, color) {
  const pts = [];
  const t0 = Date.now();
  for (let i = 0; i <= 40; i++) {
    const a = (i / 40) * Math.PI * 2;
    const [x, y] = kind === "circle" ? [cx + r * Math.cos(a), cy + r * Math.sin(a)] : [cx - r + (2 * r * i) / 40, cy + Math.sin(a * 2) * r * 0.3];
    pts.push({ x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, p: 0.6, t: t0 + i * 15 });
  }
  return { id: id("st"), pageId, tool: "pen", color, width: 5, points: pts };
}

const out = {};
const plan = [
  ["Lighthouse logo", "Market Day"],
  ["Ute dashboard", "Market Day"],
  ["Tempo dial", "Metronome"],
  ["Practice log", "Metronome"],
  ["Kitchen shelf", undefined],
];
for (const [title, project] of plan) {
  const sid = await create(title, project);
  const { ws, state, send } = await join(sid);
  const page = state.currentPageId;
  send({ type: "stroke.add", stroke: shape(page, "circle", 500, 520, 180 + title.length * 4, "#1c1c1e") });
  send({ type: "stroke.add", stroke: shape(page, "wave", 500, 900, 300, "#0040dd") });
  out[title] = sid;
  await sleep(300);
  ws.close();
}

// "Lighthouse logo": 4 pages with ink, and 3 live rounds on page 1.
{
  const sid = out["Lighthouse logo"];
  const { ws, state, send } = await join(sid);
  const p1 = state.currentPageId;
  send({ type: "live.set", on: true });
  for (let r = 0; r < 3; r++) {
    send({ type: "stroke.add", stroke: shape(p1, r % 2 ? "wave" : "circle", 300 + r * 200, 300 + r * 150, 80, "#ff3b30") });
    await sleep(6500);
  }
  send({ type: "live.set", on: false });
  for (let i = 2; i <= 4; i++) {
    const pid = id("pg");
    send({ type: "page.add", page: { id: pid, aspect: 0.75 } });
    send({ type: "stroke.add", stroke: shape(pid, i % 2 ? "circle" : "wave", 500, 600, 100 + i * 50, "#248a3d") });
  }
  send({ type: "page.select", pageId: p1 });
  await sleep(500);
  ws.close();
}
console.log(JSON.stringify(out));
