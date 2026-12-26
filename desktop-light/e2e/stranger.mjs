// A first start on somebody else's computer, Mac and Windows: empty folders, no keys,
// and another program on the usual port. The windows are hidden.
//   node desktop-light/e2e/stranger.mjs --exe <LivePad, built with the feature e2e and the server inside> [--port 7813]
// On a Mac run `mac.mjs focus` on the same build first.
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { checker, fresh, health, joined, launchApp, lastOutput, portFree, reaper, sessionsIn, sleep, stroke, until } from "./lib.mjs";

const arg = (k) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : null);
const exe = resolve(arg("--exe"));
const usual = Number(arg("--port") ?? 7813);
const { results, check } = checker();
const kill = reaper(4 * 60000);

// what a real start has: no stand-ins for the paid services, and no keys for the real ones
const env = { LIVEPAD_STT: "auto", LIVEPAD_DIRECTOR: "haiku", LIVEPAD_IMAGEGEN: "runpod", LIVEPAD_CLEANUP: "haiku", LIVEPAD_STT_BIN: "/none" };

async function run() {
  const dir = fresh("stranger");
  const user = join(dir, "user");
  const config = join(user, "config");
  const data = join(user, "data");
  const settings = () => JSON.parse(readFileSync(join(user, "desktop.json"), "utf8"));
  const log = () => readFileSync(join(user, "logs", "desktop.log"), "utf8");
  if (!(await portFree(usual)) || !(await portFree(usual + 1))) throw new Error(`port ${usual} or ${usual + 1} is busy before the run`);
  const start = async () => {
    const app = await launchApp({ exe, port: usual, userData: user, env });
    kill.add(app.pid);
    return app;
  };

  const other = createServer((_q, r) => r.end("not livepad")).listen(usual, "127.0.0.1");
  await sleep(200);
  let app = await start();
  const sid = await joined(app, "main", 60000);
  const st = await app.state();
  const origin = `http://127.0.0.1:${usual + 1}`;
  check("another program on the usual port: LivePad starts on the next one", !!sid && st.chosen?.origin === origin && st.chosen.bundled, `${Date.now() - app.started} ms, ${JSON.stringify(st.chosen)} ${st.message ?? ""}`);
  if (!sid) throw new Error("the client did not come up");
  check("the port is remembered", settings().ownPort?.port === usual + 1 && settings().ownPort.insteadOf === usual, JSON.stringify(settings().ownPort));
  check("its key is in the app's own folder", existsSync(join(config, "token")) && (process.platform === "win32" || (statSync(join(config, "token")).mode & 0o77) === 0));
  check("the seam is there on that port too", (await app.eval("main", "return window.livepadHost?.kind")) === "desktop");
  const first = await app.eval("main", "const s=window.livepad.conn.state; return {pages:s.pages.length,strokes:s.strokes.length,pictures:s.picturesAvailable,speech:s.speechAvailable}");
  check("one blank page, no pictures and no speech without keys", first.pages === 1 && first.strokes === 0 && first.pictures === false && first.speech === false, JSON.stringify(first));

  const drawn = await stroke(app, "main");
  await app.eval("main", "document.getElementById('add-page')?.click()");
  const two = await until(() => app.eval("main", "const s=window.livepad.conn.state; return s.pages.length===2&&s.strokes.length===1"), 5000);
  check("he draws, and adds a page", !drawn && !!two, drawn ?? "");
  await sleep(300);
  const again = await stroke(app, "main", { y: 0.3 });
  check("and draws on the second", !again && !!(await until(() => app.eval("main", "const s=window.livepad.conn.state; return new Set(s.strokes.map((x)=>x.pageId)).size===2"), 5000)), again ?? "");

  await app.call("menu", { id: "pair" });
  const paired = await until(() => app.eval("pair", "const t=document.body.innerText; return /\\d{3}\\s?\\d{3}/.test(t)&&!!document.querySelector('svg')").catch(() => null), 8000);
  check("Pair a phone shows a code and the picture of it", !!paired);

  const keys = await app.eval("main", "const t=localStorage.getItem('livepad.token')??new URLSearchParams(location.hash.slice(1)).get('token'); const r=await fetch('/api/keys',{headers:{authorization:'Bearer '+t}}); return {status:r.status,...await r.json()}");
  check("the page may set keys on this computer, and none is set", keys.status === 200 && keys.local === true && Object.values(keys.keys ?? {}).every((k) => k.set === false), JSON.stringify(keys));

  const windows = (await app.windows()).length;
  const link = (u) => app.eval("main", (h) => {
    const a = Object.assign(document.createElement("a"), { href: h, target: "_blank", rel: "noopener" });
    document.body.append(a);
    a.click();
    a.remove();
  }, u);
  for (const u of ["https://console.runpod.io/user/settings", "https://danielodea.com.evil.example/", "http://danielodea.com/"]) await link(u);
  await sleep(600);
  const said = log();
  check("a link to a page where keys are made goes to the browser, a look-alike nowhere", said.includes("for the browser: https://console.runpod.io") && /refused: https:\/\/danielodea\.com\.evil\.example/.test(said) && /refused: http:\/\/danielodea\.com/.test(said) && said.split("for the browser: ").length === 2 && (await app.windows()).length === windows);

  // a lost phone: every key given out before stops working, this window goes on, and so does the next start
  const token = () => readFileSync(join(config, "token"), "utf8").trim();
  const status = (t) => fetch(`${origin}/api/sessions`, { headers: { authorization: `Bearer ${t}` } }).then((r) => r.status);
  const old = token();
  const press = (act) => app.eval("main", (a) => (document.querySelector(`#lp-unpair [data-act="${a}"]`)?.click(), !!document.querySelector("#lp-unpair")), act);
  await app.eval("main", "window.livepadFeatures.settings.open()");
  await until(() => app.eval("main", "return !!document.querySelector('#lp-unpair')"), 5000);
  const row = await press("unpair");
  await sleep(200);
  await press("unpairYes");
  const changed = await until(() => token() !== old, 5000);
  check("Unpair all devices: the key is a new one, the old one is refused", row && !!changed && (await status(old)) === 401 && (await status(token())) === 200, `row ${row}, changed ${!!changed}`);
  check("and this window goes on by itself", !!(await until(() => app.eval("main", "return window.livepad.conn.connected && localStorage.getItem('livepad.token') !== null"), 8000)) && !(await stroke(app, "main", { y: 0.5 })));
  check("the line drawn after it is stored", !!(await until(() => app.eval("main", "return window.livepad.conn.state.strokes.length===3"), 5000)));

  check("quits", await app.quit());
  check("its server ends with it", !!(await until(() => portFree(usual + 1), 6000)));
  check("the other program was left alone", (await fetch(`http://127.0.0.1:${usual}`).then((r) => r.text())) === "not livepad");
  await new Promise((r) => (other.closeAllConnections(), other.close(r)));

  app = await start();
  await joined(app, "main", 60000);
  check("opened again, with the usual port free now: the same address as before, for a paired phone", (await app.state()).chosen?.origin === origin && !!(await health(origin)), JSON.stringify((await app.state()).chosen));
  const back = await app.eval("main", "const s=window.livepad.conn.state; return {pages:s.pages.length,strokes:s.strokes.length}");
  check("both pages and both drawings are there", back.pages === 2 && back.strokes === 3, `${JSON.stringify(back)}, ${sessionsIn(data).length} design(s) stored`);
  check("quits again", await app.quit());
  check("no key, code or token in the app's log", !/token=|sk-|rpa_/.test(log()) && !log().includes(readFileSync(join(config, "token"), "utf8").trim()));
  const server = readFileSync(join(user, "logs", "server.log"), "utf8");
  check("nor in the server's", !server.includes(readFileSync(join(config, "token"), "utf8").trim()));
}

try {
  await run();
} catch (e) {
  check("the run finished", false, e.stack ?? String(e));
  console.log(lastOutput().replace(/token=[^&\s"]+/g, "token=…").slice(-2500));
}
const failed = results.filter((r) => r.ok === false).length;
console.log(`\n${results.filter((r) => r.ok).length} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
