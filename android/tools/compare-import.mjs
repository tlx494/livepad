// Round 2 (P): compares the phone's saved session (adb run-as ... cat files/local/session.json, path in argv[2])
// with the computer's copy of the same session, joined over the WebSocket like a web client.
// Usage: node compare-import.mjs <phone-session.json> <port> <token>
import { readFileSync } from "node:fs";
import WebSocket from "../../server/node_modules/ws/wrapper.mjs";

const [, , file, port, token] = process.argv;
const phone = JSON.parse(readFileSync(file, "utf8")).state;
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
const key = (s) => `${s.id} ${s.pageId} ${s.tool} ${s.color} ${s.width} ${s.points.map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)},${p.p.toFixed(3)},${p.t}`).join(" ")}`;
ws.on("open", () => ws.send(JSON.stringify({ v: 1, type: "hello", role: "web", clientId: "compare", clientMono: 1, sessionId: phone.id })));
ws.on("message", (d) => {
  const m = JSON.parse(String(d));
  if (m.type !== "state") return;
  const pc = m.state;
  const pages = (s) => s.pages.map((p) => `${p.id}:${p.aspect}`).join(" ");
  const a = phone.strokes.map(key).sort();
  const b = pc.strokes.map(key).sort();
  const same = a.length === b.length && a.every((x, i) => x === b[i]);
  console.log(`session phone ${phone.id} computer ${pc.id}`);
  console.log(`pages phone [${pages(phone)}] computer [${pages(pc)}] same=${pages(phone) === pages(pc)}`);
  for (const p of pc.pages) console.log(`  ${p.id}: phone ${phone.strokes.filter((s) => s.pageId === p.id).length} strokes, computer ${pc.strokes.filter((s) => s.pageId === p.id).length}`);
  console.log(`strokes phone ${a.length} computer ${b.length}, every point identical=${same}`);
  console.log(`current page phone ${phone.currentPageId} computer ${pc.currentPageId}; live ${pc.live}`);
  ws.close();
});
