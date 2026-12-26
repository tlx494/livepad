// End-to-end check of server + web client + MCP with stub providers.
// Starts its own server on a spare port with temp data/config dirs, opens
// the web client twice in headless Chrome (muted), draws, and drives MCP.
// Usage: node web/e2e/check.mjs   (server and web must be built)
// Screenshots: round-1 shots go to a temp dir (E2E_SHOTS to keep them);
// builder D's checks (round 2) follow the round-1 ones.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { agentOn } from "./lib.mjs";
import puppeteer from "puppeteer-core";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");
const sdk = join(repo, "server", "node_modules", "@modelcontextprotocol", "sdk", "dist", "esm");
const { Client } = await import(join(sdk, "client", "index.js"));
const { StreamableHTTPClientTransport } = await import(join(sdk, "client", "streamableHttp.js"));

const PORT = Number(process.env.E2E_PORT ?? 7790);
const base = `http://127.0.0.1:${PORT}`;
const CHROME =
  process.env.CHROME ??
  join(homedir(), "Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell");

const tmp = mkdtempSync(join(process.env.E2E_DIR ?? tmpdir(), "livepad-e2e-"));
const shots = process.env.E2E_SHOTS ?? join(tmp, "shots");
mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, step = 100) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await sleep(step);
  }
  return null;
}

// ---- server ----
const server = spawn(process.execPath, [join(repo, "server", "dist", "main.js")], {
  env: {
    ...process.env,
    LIVEPAD_PORT: String(PORT),
    LIVEPAD_DATA_DIR: join(tmp, "data"),
    LIVEPAD_CONFIG_DIR: join(tmp, "config"),
    LIVEPAD_DEBUG: "1",
    LIVEPAD_CAFFEINATE: "0",
    LIVEPAD_STT: "stub",
    LIVEPAD_DIRECTOR: "stub",
    LIVEPAD_IMAGEGEN: "stub",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));
await until(async () => (await fetch(`${base}/healthz`).catch(() => null))?.ok, 10000);
process.on("uncaughtException", (e) => {
  console.log(`\n${e.stack ?? e}\n--- server log ---\n${serverLog.split("\n").slice(-30).join("\n")}`);
  server.kill("SIGTERM");
  process.exit(1);
});
server.on("exit", (code) => code && console.log(`server exited ${code}`));

const pairHtml = await (await fetch(`${base}/pair`)).text();
const token = /id="token">([0-9a-f]{64})</.exec(pairHtml)?.[1];
check("pair page shows token and QR", !!token && pairHtml.includes("<svg"));
const api = (p, init) => fetch(`${base}${p}${p.includes("?") ? "&" : "?"}token=${token}`, init);
await agentOn(base, token); // a session to send to, or there is no Send
const { id: sessionId } = await (await api("/api/sessions", { method: "POST", body: JSON.stringify({ title: "E2E figure", project: "market-day" }) })).json();

// ---- browsers ----
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--mute-audio", "--no-first-run"] });
const ctxA = await browser.createBrowserContext();
const ctxB = await browser.createBrowserContext();
const a = await ctxA.newPage();
const b = await ctxB.newPage();
await a.setViewport({ width: 1400, height: 860 });
await b.setViewport({ width: 1400, height: 860 });
const logs = [];
for (const [n, p] of [["A", a], ["B", b]]) p.on("console", (m) => logs.push(`${n}: ${m.text()}`));
await a.goto(`${base}/#token=${token}`);
await b.goto(`${base}/#token=${token}`);
const st = (p) => p.evaluate(() => window.livepad?.conn?.state ?? null);
await until(async () => (await st(a))?.id === sessionId && (await st(b))?.id === sessionId);
check("both clients joined the new session", (await st(a))?.id === sessionId && (await st(b))?.id === sessionId);
check("token removed from the address bar", !(await a.url()).includes("token"));

// ---- draw on A ----
const box = await a.$eval("#canvas", (c) => {
  const r = c.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
});
async function draw(p, pts, steps = 6) {
  await p.mouse.move(pts[0][0], pts[0][1]);
  await p.mouse.down();
  for (let i = 1; i < pts.length; i++) await p.mouse.move(pts[i][0], pts[i][1], { steps });
  await p.mouse.up();
}
const cx = box.x + box.w / 2;
const cy = box.y + box.h / 2;
// a stick figure: head (polyline circle), body, arms, legs
const head = Array.from({ length: 21 }, (_, i) => [cx + 45 * Math.cos((i / 20) * 2 * Math.PI), cy - 170 + 45 * Math.sin((i / 20) * 2 * Math.PI)]);
await draw(a, head, 2);
await draw(a, [[cx, cy - 125], [cx, cy + 40]]);
await draw(a, [[cx, cy - 80], [cx - 80, cy - 20]]);
await draw(a, [[cx, cy - 80], [cx + 80, cy - 20]]);
await draw(a, [[cx, cy + 40], [cx - 50, cy + 150]]);
await draw(a, [[cx, cy + 40], [cx + 50, cy + 150]]);
// highlighter swipe
await a.click('[data-tool="highlighter"]');
await draw(a, [[cx - 120, cy + 180], [cx + 120, cy + 180]]);
await a.click('[data-tool="pen"]');
await a.click("#style"); // colours sit in the style popover of the tool pill
await a.click('[data-color="#FF3B30"]');
await a.keyboard.press("Escape");
// smile
await draw(a, [[cx - 22, cy - 160], [cx, cy - 150], [cx + 22, cy - 160]], 4);

const aStrokes = (await st(a)).strokes.length;
const mirrored = await until(async () => (await st(b))?.strokes.length === aStrokes);
check("second client mirrors strokes", !!mirrored, `${aStrokes} strokes`);
const bStroke = (await st(b)).strokes.find((s) => s.tool === "highlighter");
check("highlighter stroke arrives as highlighter", !!bStroke && bStroke.color === "#FFD60A"); // the highlighter is always yellow
await sleep(300);
await a.screenshot({ path: join(shots, "a-1-drawn-client-a.png") });
await b.screenshot({ path: join(shots, "a-2-mirror-client-b.png") });

// ---- stub round ----
const ready = await until(async () => {
  const s = await st(b);
  const r = s?.rounds.at(-1);
  return r && r.options.length > 0 && r.options.every((o) => o.status === "ready") ? r : null;
}, 20000);
check("a stub round produces options on the other client", !!ready, ready ? `${ready.options.length} options, mode ${ready.mode}` : "");
await sleep(500);
await b.screenshot({ path: join(shots, "a-3-options-strip.png") });

// ---- pick an option on B, underlay shows on A ----
await b.click('.thumb[data-slot="1"]');
const picked = await until(async () => (await st(a))?.pages[0]?.underlay?.optionId);
check("picked option becomes the underlay on both clients", picked === ready?.options[1]?.id);
await sleep(800);
await a.screenshot({ path: join(shots, "a-4-underlay-picked.png") });
check("Clear old ink offered after a pick", await a.$eval("#clear-ink", (e) => !e.hidden));

// ---- transcript edit round trip ----
await api("/api/debug/transcript", { method: "POST", body: JSON.stringify({ sessionId, text: "a big toothy grim", id: "seg_e2e" }) });
await until(async () => (await st(a))?.segments.some((s) => s.id === "seg_e2e"));
await a.waitForSelector('[data-segment="seg_e2e"] .text');
await a.click('[data-segment="seg_e2e"] .text', { clickCount: 3 });
await a.keyboard.type("a big toothy grin");
await a.keyboard.press("Enter");
const edited = await until(async () => (await st(b))?.segments.find((s) => s.id === "seg_e2e" && s.edited));
check("transcript edit round-trips to the other client", edited?.text === "a big toothy grin", edited ? `${edited.text}; words ${edited.words.map((w) => w.w).join(" ")}` : "");
check("edit keeps word times of unchanged words", !!edited && edited.words.length === 4 && edited.words[0].t0 < edited.words[3].t0);

// typed note from B
await b.type("#note", "three teeth only");
await b.keyboard.press("Enter");
const note = await until(async () => (await st(a))?.segments.find((s) => s.src === "typed"));
check("typed note arrives as a typed segment", note?.text === "three teeth only");
await sleep(300);
await a.screenshot({ path: join(shots, "a-5-transcript-edited.png") });

// ---- Send + MCP packet ----
await a.click("#send");
const sent = await until(async () => (await st(b))?.claude?.state === "sent");
check("Send shows as sent on the other client", !!sent, await b.$eval("#claude-status", (e) => e.textContent));
const client = new Client({ name: "e2e", version: "1" });
await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
const tools = (await client.listTools()).tools.map((t) => t.name);
check("MCP lists its tools (six or more)", tools.length >= 6, tools.join(","));
const pkt = await client.callTool({ name: "livepad_get", arguments: { sessionId } });
const imgs = pkt.content.filter((c) => c.type === "image");
check("livepad_get returns a packet with images", imgs.length >= 2 && imgs.length <= 3, `${imgs.length} images; text ${pkt.content[0].text.length} chars`);
const imgPaths = imgs.map((img, i) => join(shots, `a-6-mcp-image-${i + 1}.${img.mimeType === "image/png" ? "png" : "jpg"}`));
imgs.forEach((img, i) => writeFileSync(imgPaths[i], Buffer.from(img.data, "base64")));
writeFileSync(join(tmp, "packet.txt"), pkt.content[0].text);
check("packet text has transcript and intents", pkt.content[0].text.includes("toothy grin") && pkt.content[0].text.includes("Intents"));
const recv = await until(async () => (await st(a))?.claude?.state === "received");
check("livepad_get flips the Send status to received", !!recv, await a.$eval("#claude-status", (e) => e.textContent));

// ---- push a reference by path; page switches after 3 s idle ----
const refPath = imgPaths.at(-1); // the options sheet: easy to tell apart from page 1
const pagesBefore = (await st(a)).pages.length;
await client.callTool({ name: "livepad_push_reference", arguments: { sessionId, path: refPath, title: "Ref from Claude" } });
const switched = await until(async () => {
  const s = await st(a);
  return s && s.pages.length === pagesBefore + 1 && s.currentPageId === s.pages.at(-1).id;
}, 10000);
check("livepad_push_reference adds a titled page and the client switches to it", !!switched);
await sleep(800);
await a.screenshot({ path: join(shots, "a-7-pushed-reference.png") });

// ---- tall layout ----
await b.setViewport({ width: 600, height: 1000 });
await sleep(800);
await b.screenshot({ path: join(shots, "a-8-tall-layout.png") });
check("tall window puts the strip below the canvas", (await b.$eval("#app", (e) => e.className)) === "tall");

// ---- undo on A ----
await a.click('[data-page]:first-of-type');
await sleep(200);
const n0 = (await st(a)).strokes.length;
await a.click("#undo");
const undone = await until(async () => (await st(b))?.strokes.length === n0 - 1);
check("undo from A removes its last stroke on B", !!undone);

await client.close();
await round2(a, b);
await browser.close();
server.kill("SIGTERM");
await sleep(300);
const errors = logs.filter((l) => /error/i.test(l));
check("no console errors", errors.length === 0, errors.slice(0, 3).join(" | "));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
if (!failed.length) rmSync(tmp, { recursive: true, force: true });
if (failed.length) {
  console.log(serverLog.split("\n").slice(-30).join("\n"));
  process.exit(1);
}

// ---- round 2, builder D: gallery, history, export, import, settings, shortcuts, live ink, badges ----
async function round2(a, b) {
  const ev = (p, fn, ...args) => p.evaluate(fn, ...args);
  await b.setViewport({ width: 1400, height: 860 });
  const { id: s1 } = await (await api("/api/sessions", { method: "POST", body: JSON.stringify({ title: "R2D one", project: "r2d" }) })).json();
  for (const p of [a, b]) await ev(p, (id) => window.livepad.conn.join(id), s1);
  await until(async () => (await st(a))?.id === s1 && (await st(b))?.id === s1);

  // gallery thumbnail for the round-1 session (it has strokes)
  await ev(a, () => window.livepadFeatures.actions.openGallery());
  const thumbW = await until(() => ev(a, (id) => document.querySelector(`[data-card="${id}"] img`)?.naturalWidth ?? 0, sessionId), 8000);
  check("gallery shows a loaded thumbnail for a session with strokes", (thumbW ?? 0) > 0, `naturalWidth ${thumbW}`);
  check("gallery marks the open session", await ev(a, (id) => document.querySelector(`[data-card="${id}"] .lp-card-open`)?.getAttribute("aria-current") === "true", s1));

  // rename in the gallery: list and the second client
  await a.click(`[data-card="${s1}"] [data-action="menu"]`);
  await a.click('.lp-menu-open [data-menu="rename"]');
  await a.keyboard.type("R2D renamed");
  await a.keyboard.press("Enter");
  const listed = await until(() => ev(a, (id) => document.querySelector(`[data-card="${id}"] .lp-name-btn`)?.textContent === "R2D renamed", s1), 5000);
  const onB = await until(async () => (await st(b))?.title === "R2D renamed", 5000);
  check("rename changes the title in the gallery and on the second client", !!listed && !!onB);

  // delete a session nobody has open
  const { id: s2 } = await (await api("/api/sessions", { method: "POST", body: JSON.stringify({ title: "R2D delete me", project: "r2d" }) })).json();
  await ev(a, () => window.livepadFeatures.gallery.refresh());
  await a.waitForSelector(`[data-card="${s2}"] [data-action="menu"]`, { timeout: 5000 }).catch(() => null);
  await a.click(`[data-card="${s2}"] [data-action="menu"]`).catch(() => null);
  await a.click('.lp-menu-open [data-menu="delete"]').catch(() => null);
  const gone = await until(async () => !(await ev(a, (id) => !!document.querySelector(`[data-card="${id}"]`), s2)) && !(await (await api("/api/sessions")).json()).some((x) => x.id === s2), 5000);
  check("delete removes the session from the gallery and the list", !!gone);
  await ev(a, () => window.livepadFeatures.closeSheets());

  // draw on s1 and wait for a stub round
  const cbox = await a.$eval("#canvas", (c) => c.getBoundingClientRect().toJSON());
  const x0 = cbox.x + cbox.width / 2;
  const y0 = cbox.y + cbox.height / 2;
  await draw(a, [[x0 - 60, y0 - 40], [x0 + 60, y0 - 40], [x0 + 60, y0 + 40]]);
  const r1 = await until(async () => (await st(a))?.rounds.find((r) => r.options.length && r.options.every((o) => o.status === "ready")), 20000);
  check("a stub round arrives on the new session", !!r1);

  // history: click an option, a page pixel turns to the option's colour
  const pageXY = await ev(a, () => {
    const s = window.livepad.conn.state;
    const page = s.pages.find((p) => p.id === s.currentPageId);
    const vp = window.livepad.app.canvas.vp;
    const px = 900;
    const py = (1000 / page.aspect) * 0.92;
    return { x: Math.round(vp.ox + px * vp.scale), y: Math.round(vp.oy + py * vp.scale), fx: px / 1000, fy: 0.92 };
  });
  const pixel = (p, x, y) => ev(p, (x, y) => [...window.livepad.app.canvas.flat().getContext("2d").getImageData(x * devicePixelRatio, y * devicePixelRatio, 1, 1).data].slice(0, 3), x, y);
  const before = await pixel(a, pageXY.x, pageXY.y);
  await ev(a, () => window.livepadFeatures.actions.openHistory());
  await a.waitForSelector(".lp-history-opt img", { timeout: 8000 }).catch(() => null);
  const optId = await ev(a, () => document.querySelector(".lp-history-opt")?.dataset.option);
  await a.click(".lp-history-opt").catch(() => null);
  const under = await until(async () => {
    const x = await st(a);
    return x?.pages.find((p) => p.id === x.currentPageId)?.underlay;
  }, 5000);
  await sleep(800);
  const tint = await ev(
    a,
    async (src, fx, fy) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0);
      return [...g.getImageData(Math.floor(img.naturalWidth * fx), Math.floor(img.naturalHeight * fy), 1, 1).data].slice(0, 3);
    },
    await ev(a, (id) => {
      const o = window.livepad.conn.state.rounds.flatMap((r) => r.options).find((x) => x.id === id);
      return o ? window.livepad.app.imageUrl(o.image) : "";
    }, optId),
    pageXY.fx,
    pageXY.fy,
  ).catch(() => null);
  const after = await pixel(a, pageXY.x, pageXY.y);
  const op = under?.opacity ?? 0.5;
  const expect = tint ? tint.map((c) => Math.round(255 * (1 - op) + c * op)) : null;
  const close = expect && after.every((c, i) => Math.abs(c - expect[i]) <= 14);
  check("history click puts the option under the ink (page pixel takes the option's colour)", under?.optionId === optId && !!close, `before ${before} after ${after} expected ${expect}`);
  await b.screenshot({ path: join(shots, "r2d-check-history-b.png") });
  await ev(a, () => window.livepadFeatures.closeSheets());

  // exports: three layerings, PNG, 2048 px long side
  const s = await st(a);
  for (const layers of ["all", "ink", "image"]) {
    const r = await api(`/api/sessions/${s1}/pages/${s.currentPageId}/export.png?layers=${layers}`);
    const buf = Buffer.from(await r.arrayBuffer());
    const png = buf.length > 24 && buf.toString("latin1", 1, 4) === "PNG";
    const w = png ? buf.readUInt32BE(16) : 0;
    const hgt = png ? buf.readUInt32BE(20) : 0;
    check(`export ${layers} is a PNG with a 2048 px long side`, r.ok && png && Math.max(w, hgt) === 2048, `${r.status} ${w}x${hgt}`);
  }

  // a dropped file becomes part of the open page (round 5), never a page of its own
  const pagesBefore = s.pages.length;
  await ev(a, async (src) => {
    const blob = await (await fetch(src)).blob();
    const file = new File([blob], "drop.png", { type: "image/png" });
    const dt = new DataTransfer();
    dt.items.add(file);
    const c = document.getElementById("canvas");
    for (const type of ["dragenter", "dragover", "drop"]) c.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, await ev(a, () => window.livepad.app.imageUrl(window.livepad.conn.state.rounds.at(-1).options[0].image)));
  const dropped = await until(async () => {
    const x = await st(a);
    return x.pages.length === pagesBefore && x.images?.length === 1 && x.images[0].pageId === x.currentPageId;
  }, 8000);
  check("a dropped image lands on the open page", !!dropped);
  await ev(a, () => window.livepadFeatures.pictures.select(null));
  await a.click("#add-page");
  await until(async () => (await st(a)).pages.length === pagesBefore + 1, 4000);

  // settings: 4 options per round from the panel
  await ev(a, () => window.livepadFeatures.actions.openSettings());
  await a.waitForSelector('[data-setting="options"] [data-value="4"]', { timeout: 5000 }).catch(() => null);
  await a.click('[data-setting="options"] [data-value="4"]').catch(() => null);
  const put = await until(async () => (await (await api("/api/settings")).json().catch(() => ({}))).options === 4, 5000);
  await ev(a, () => window.livepadFeatures.closeSheets());
  const roundsBefore = (await st(a)).rounds.length;
  await draw(a, [[x0 - 80, y0 + 60], [x0 + 80, y0 + 90]]);
  const r4 = await until(async () => {
    const x = await st(a);
    const r = x.rounds.at(-1);
    return x.rounds.length > roundsBefore && r.pageId === x.currentPageId && r.options.length === 4 && r.options.every((o) => o.status === "ready") ? r : null;
  }, 20000);
  await sleep(600);
  const thumbs = await ev(a, () => document.querySelectorAll(".strip .thumb img").length);
  check("settings panel sets 4 options; the next stub round shows 4 thumbnails", !!put && !!r4 && thumbs === 4, `put ${!!put}, round ${r4?.options.length}, thumbs ${thumbs}`);
  await api("/api/settings", { method: "PUT", body: JSON.stringify({ options: 3 }) });

  // shortcuts
  const tools = () => ev(a, () => ({ ...window.livepad.app.tools }));
  await ev(a, () => document.activeElement?.blur());
  const results2 = [];
  for (const [key, tool] of [["h", "highlighter"], ["e", "eraser"], ["x", "examine"], ["p", "pen"]]) {
    await a.keyboard.press(key);
    results2.push((await tools()).tool === tool);
  }
  check("P H E X pick the tools", results2.every(Boolean), JSON.stringify(results2));
  const w0 = (await tools()).widthIdx;
  await a.keyboard.press("]");
  const w1 = (await tools()).widthIdx;
  await a.keyboard.press("[");
  const w2 = (await tools()).widthIdx;
  check("[ and ] change the width", w1 === Math.min(2, w0 + 1) && w1 !== w0 && w2 === w0, `${w0} ${w1} ${w2}`);
  await draw(a, [[x0 - 30, y0 - 90], [x0 + 30, y0 - 90]]);
  const nA = (await st(a)).strokes.length;
  const n1 = await until(async () => ((await st(b)).strokes.length === nA ? nA : null), 5000);
  const undoCombo = async (shift) => {
    await a.keyboard.down("Meta");
    if (shift) await a.keyboard.down("Shift");
    await a.keyboard.press("z");
    if (shift) await a.keyboard.up("Shift");
    await a.keyboard.up("Meta");
  };
  await undoCombo(false);
  const undone2 = await until(async () => (await st(b)).strokes.length === n1 - 1, 5000);
  await undoCombo(true);
  const redone = await until(async () => (await st(b)).strokes.length === n1, 5000);
  check("Cmd+Z undoes and Cmd+Shift+Z redoes", !!undone2 && !!redone);
  const pg0 = (await st(a)).currentPageId;
  await a.keyboard.press("ArrowLeft");
  const pgL = await until(async () => {
    const x = (await st(a)).currentPageId;
    return x !== pg0 ? x : null;
  }, 5000);
  await a.keyboard.press("ArrowRight");
  const pgR = await until(async () => (await st(a)).currentPageId === pg0, 5000);
  check("left and right change the page", !!pgL && !!pgR);
  await a.keyboard.down("Meta");
  await a.keyboard.press("Enter");
  await a.keyboard.up("Meta");
  const sent2 = await until(async () => {
    const c = (await st(b)).claude;
    return c?.state === "sent" && c.t > Date.now() - 10000;
  }, 5000);
  check("Cmd+Enter sends", !!sent2);
  await a.keyboard.press("?");
  const help = await ev(a, () => !document.getElementById("lp-shortcuts").hidden);
  await a.keyboard.press("Escape");
  const helpClosed = await ev(a, () => document.getElementById("lp-shortcuts").hidden);
  check("? lists the shortcuts and Escape closes the list", help && helpClosed);
  // none fires while the note field has focus
  await a.focus("#note");
  const t0 = await tools();
  const s0 = await st(a);
  for (const k of ["h", "]", "ArrowLeft", "?"]) await a.keyboard.press(k);
  await a.keyboard.down("Meta");
  await a.keyboard.press("z");
  await a.keyboard.up("Meta");
  await sleep(600);
  const t1 = await tools();
  const s1b = await st(a);
  check(
    "no shortcut fires while the note field has focus",
    t1.tool === t0.tool && t1.widthIdx === t0.widthIdx && s1b.currentPageId === s0.currentPageId && s1b.strokes.length === s0.strokes.length && (await ev(a, () => document.getElementById("lp-shortcuts").hidden)),
    JSON.stringify([t0, t1, s0.currentPageId, s1b.currentPageId, s0.strokes.length, s1b.strokes.length, await ev(a, () => document.activeElement.id)]),
  );
  await ev(a, () => {
    document.getElementById("note").value = "";
    document.activeElement?.blur();
  });

  // live ink: B sends stroke.progress, A's canvas shows it before any stroke.add
  const live = await ev(a, () => {
    const s = window.livepad.conn.state;
    const page = s.pages.find((p) => p.id === s.currentPageId);
    const vp = window.livepad.app.canvas.vp;
    const pts = [0, 1, 2, 3, 4, 5].map((i) => ({ x: 150 + i * 40, y: (1000 / page.aspect) * 0.15, p: 1, t: Date.now() + i * 10 }));
    return { pageId: page.id, pts, screen: pts.map((p) => ({ x: Math.round(vp.ox + p.x * vp.scale), y: Math.round(vp.oy + p.y * vp.scale) })) };
  });
  const before3 = await Promise.all(live.screen.slice(1, 5).map((p) => pixel(a, p.x, p.y)));
  await ev(b, (pageId, pts) => {
    const c = window.livepad.conn;
    c.send({ v: 1, type: "stroke.progress", id: "st_liveprobe", pageId, tool: "pen", color: "#0040DD", width: 9, points: pts.slice(0, 3) });
    setTimeout(() => c.send({ v: 1, type: "stroke.progress", id: "st_liveprobe", pageId, tool: "pen", color: "#0040DD", width: 9, points: pts.slice(3) }), 60);
  }, live.pageId, live.pts);
  await sleep(700);
  const after3 = await Promise.all(live.screen.slice(1, 5).map((p) => pixel(a, p.x, p.y)));
  const inked = after3.filter((c) => c[2] > 150 && c[0] < 80).length;
  const noAdd = !(await st(a)).strokes.some((x) => x.id === "st_liveprobe");
  check("stroke.progress from another client draws on the canvas before any stroke.add", inked >= 3 && noAdd, `inked ${inked}/4; before ${JSON.stringify(before3[0])} after ${JSON.stringify(after3[0])}`);

  // badges: a speech+pen intent gets badge 1 on the canvas and in the transcript
  await ev(a, () => localStorage.setItem("livepad.badges", "on"));
  await ev(a, () => window.livepadFeatures.badges.setEnabled(true));
  const { id: s3 } = await (await api("/api/sessions", { method: "POST", body: JSON.stringify({ title: "R2D badges", project: "r2d" }) })).json();
  for (const p of [a, b]) await ev(p, (id) => window.livepad.conn.join(id), s3);
  await until(async () => (await st(a))?.id === s3);
  const tNow = await ev(a, () => window.livepad.conn.clock.now());
  await api("/api/debug/transcript", { method: "POST", body: JSON.stringify({ sessionId: s3, text: "a tall lamp post", t0: tNow, id: "seg_badge" }) });
  await draw(a, [[x0 - 20, y0 - 100], [x0 - 20, y0 + 100]]);
  const intent = await until(async () => (await st(a)).intents.find((i) => i.kind === "speech+pen" && i.segmentIds.includes("seg_badge")), 15000);
  await sleep(400);
  const onCanvas = await ev(a, () => {
    const e = document.querySelector('.lp-badge[data-badge="1"]');
    return !!e && !e.hidden && e.getBoundingClientRect().width > 0;
  });
  const inTranscript = await ev(a, () => document.querySelector('[data-segment="seg_badge"] .lp-tbadge')?.textContent);
  check("badge 1 on the canvas and in the transcript for a speech+pen intent", !!intent && onCanvas && inTranscript === "1", `intent ${!!intent}, canvas ${onCanvas}, transcript "${inTranscript}"`);
  await a.screenshot({ path: join(shots, "r2d-check-badges.png") });

  // Examine: a click outside the open selection dismisses it
  await ev(a, () => document.activeElement?.blur());
  await a.keyboard.press("x");
  await draw(a, [[x0 + 100, y0 - 100], [x0 + 200, y0 - 100], [x0 + 150, y0 - 20], [x0 + 100, y0 - 100]]);
  const sel = await until(async () => (await st(b)).selections.at(-1), 5000);
  await a.mouse.click(x0 - 150, y0 + 150);
  const selGone = await until(async () => sel && !(await st(b)).selections.some((x) => x.id === sel.id), 5000);
  check("a click outside an Examine selection removes it", !!sel && !!selGone);
  await a.keyboard.press("p");

  // an emptied transcript line sends the empty edit and stays hidden
  await a.click('[data-segment="seg_badge"] .text', { clickCount: 3 });
  await a.keyboard.press("Backspace");
  await a.keyboard.press("Enter");
  const emptied = await until(async () => (await st(b)).segments.find((x) => x.id === "seg_badge" && x.text === "" && x.edited), 5000);
  await sleep(300);
  const hidden = await ev(a, () => document.querySelector('[data-segment="seg_badge"]')?.hidden ?? true);
  check("an emptied transcript line is removed from use and hidden", !!emptied && hidden);

  // names editor against the real routes: add, look, picture, reload, still there
  await ev(a, (id) => window.livepad.conn.join(id), s1);
  await until(async () => (await st(a))?.id === s1);
  await ev(a, () => window.livepadFeatures.actions.openSettings());
  await a.waitForSelector('[data-setting="options"]', { timeout: 5000 }).catch(() => null);
  await sleep(300);
  await a.click("#lp-open-names");
  await a.waitForSelector("#lp-name-new", { timeout: 5000 });
  await a.type("#lp-name-new", "Old man");
  await a.keyboard.press("Enter");
  await until(async () => (await (await api("/api/projects/r2d/names")).json()).names?.some((n) => n.name === "Old man"), 5000);
  await sleep(400); // the list re-renders with the Mac's answer
  await a.click('[data-name="Old man"] .lp-name-looks').catch(() => null);
  await a.keyboard.type("grey coat, flat cap, walking stick");
  await a.keyboard.press("Tab");
  await sleep(500);
  const fileInput = await a.$('[data-name="Old man"] input[type="file"]');
  await fileInput?.uploadFile(imgPaths[0]);
  await until(() => ev(a, () => (document.querySelector('[data-name="Old man"] img.lp-name-pic')?.naturalWidth ?? 0) > 0), 8000);
  await a.reload();
  await until(async () => (await st(a))?.id === s1);
  await ev(a, () => window.livepadFeatures.names.open());
  const kept = await until(
    () =>
      ev(a, () => {
        const row = document.querySelector('[data-name="Old man"]');
        const img = row?.querySelector("img.lp-name-pic");
        return row && img && img.naturalWidth > 0 ? { looks: row.querySelector(".lp-name-looks").value } : null;
      }),
    8000,
  );
  const served = await (await api("/api/projects/r2d/names")).json();
  check("names: add, look and picture survive a reload (real routes)", kept?.looks === "grey coat, flat cap, walking stick" && served.names?.[0]?.image, JSON.stringify(served.names));
  await a.screenshot({ path: join(shots, "r2d-check-names.png") });
}
