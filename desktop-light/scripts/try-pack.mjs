// Starts a finished app's own server the way the app does, with empty folders and no
// keys, and uses it: the page, a drawing, the picture of it (the native canvas), the
// pairing code, the keys list, and the end when its input closes. No window.
//   node scripts/try-pack.mjs <...>/pack <port>
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// the repo's copy: Node 20, which builds this, has no WebSocket of its own
const WebSocket = createRequire(new URL("../../server/package.json", import.meta.url))("ws");
const pack = resolve(process.argv[2]);
const port = Number(process.argv[3] ?? 7813);
const win = process.platform === "win32";
const home = mkdtempSync(join(tmpdir(), "livepad-stranger-"));
const at = `http://127.0.0.1:${port}`;
let bad = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "BAD "} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) bad++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** nothing of this computer's settings reaches it, not even the home folder */
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMPDIR: process.env.TMPDIR,
  HOME: home, USERPROFILE: home,
  LIVEPAD_PORT: String(port), LIVEPAD_HOST: "127.0.0.1", LIVEPAD_CAFFEINATE: "0", LIVEPAD_ANNOUNCE: "pair",
  LIVEPAD_DATA_DIR: join(home, "data"), LIVEPAD_CONFIG_DIR: join(home, "config"), LIVEPAD_WEB_DIST: join(pack, "web", "dist"),
};
for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];

function start() {
  const p = spawn(join(pack, "server", win ? "node.exe" : "node"), [join(pack, "server", "dist", "launch.mjs")], { cwd: join(pack, "server"), env, stdio: ["pipe", "pipe", "pipe"] });
  p.text = "";
  for (const s of [p.stdout, p.stderr]) s.on("data", (d) => (p.text += d));
  p.ended = new Promise((r) => p.on("exit", (code) => r(code)));
  return p;
}
/** a minute: the first start of a fresh copy waits while macOS looks at the whole program */
const health = async () => {
  for (let i = 0; i < 1200; i++) {
    const h = await fetch(`${at}/healthz`).then((r) => r.json()).catch(() => null);
    if (h) return h;
    await sleep(50);
  }
  return null;
};

try {
  const t0 = Date.now();
  let p = start();
  const h = await health();
  check("the server answers", h?.ok, `${Date.now() - t0} ms, version ${h?.version}`);
  if (!h) throw new Error(p.text || "it said nothing");
  const token = readFileSync(join(home, "config", "token"), "utf8").trim();
  const auth = { authorization: `Bearer ${token}` };
  const page = await fetch(at).then((r) => r.text());
  check("the client's page is served", /<script[^>]+src="\/assets\//.test(page));

  const ws = new WebSocket(`${at.replace("http", "ws")}/ws?token=${token}`);
  const got = [];
  ws.onmessage = (m) => typeof m.data === "string" && got.push(JSON.parse(m.data));
  await new Promise((r, no) => ((ws.onopen = r), (ws.onerror = () => no(new Error("the socket did not open")))));
  const heard = async (type) => {
    for (let i = 0; i < 100; i++) {
      const m = got.find((x) => x.type === type);
      if (m) return m;
      await sleep(50);
    }
    throw new Error(`no "${type}" from the server; it said ${got.map((x) => x.type).join(", ") || "nothing"}`);
  };
  ws.send(JSON.stringify({ v: 1, type: "hello", role: "web", clientId: "cl_trypack", clientMono: 1 }));
  const { state } = await heard("state");
  const pageId = state.currentPageId;
  check("a stranger starts on one empty page, without pictures or speech", state.pages.length === 1 && state.strokes.length === 0 && state.picturesAvailable === false, `pictures ${state.picturesAvailable}, speech ${state.speechAvailable}`);
  const points = Array.from({ length: 30 }, (_, i) => ({ x: 200 + i * 20, y: 300 + Math.sin(i / 3) * 60, p: 0.5, t: Date.now() + i * 8 }));
  ws.send(JSON.stringify({ v: 1, type: "stroke.add", stroke: { id: "st_trypack1", pageId, tool: "pen", color: "#111111", width: 6, points } }));
  await sleep(800);
  const frame = await fetch(`${at}/api/local/sessions/${state.id}/pages/${pageId}/frame?w=800&h=600&format=png`, { headers: { "X-LivePad-Local": "1" } });
  const png = Buffer.from(await frame.arrayBuffer());
  check("a drawing comes back as a picture: the canvas library loads", frame.status === 200 && png.subarray(1, 4).toString() === "PNG" && png.length > 3000, `HTTP ${frame.status}, ${png.length} bytes`);
  const pair = await fetch(`${at}/api/pair`, { headers: auth }).then((r) => r.json());
  check("pairing shows a code and a QR picture", /^\d{6}$/.test(pair.code) && pair.qr?.includes("<svg"));
  const keys = await fetch(`${at}/api/keys`, { headers: auth }).then((r) => r.json());
  check("no key is set", keys.local === true && Object.values(keys.keys).every((k) => k.set === false && k.last4 === null));
  ws.close();
  p.stdin.end();
  const t1 = Date.now();
  check("it ends when the app does", (await Promise.race([p.ended, sleep(4000).then(() => "still running")])) === 0, `${Date.now() - t1} ms`);

  p = start();
  await health();
  const ws2 = new WebSocket(`${at.replace("http", "ws")}/ws?token=${token}`);
  got.length = 0;
  ws2.onmessage = (m) => typeof m.data === "string" && got.push(JSON.parse(m.data));
  await new Promise((r) => (ws2.onopen = r));
  ws2.send(JSON.stringify({ v: 1, type: "hello", role: "web", clientId: "cl_trypack2", clientMono: 1, sessionId: state.id }));
  const again = (await heard("state")).state;
  check("after a restart the drawing is there", again.strokes.some((s) => s.id === "st_trypack1"));
  ws2.close();
  p.stdin.end();
  await Promise.race([p.ended, sleep(4000)]);

  const other = createServer().listen(port, "127.0.0.1");
  await sleep(200);
  p = start();
  check("a taken port is told apart from a fault", (await Promise.race([p.ended, sleep(10000)])) === 98);
  other.close();
  check("nothing was written beside the pack", !existsSync(join(pack, "data")));
} catch (e) {
  check(e.message, false);
} finally {
  await sleep(300);
  rmSync(home, { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);
