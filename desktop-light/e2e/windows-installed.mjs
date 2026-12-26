// The installer people get (no test door): install it silently into a
// folder of ours, start the installed app as a test instance, see its server
// answer, measure, quit.  node desktop-light/e2e/windows-installed.mjs
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { checker, fresh, health, lightDir, portFree, reaper, repo, sleep, until } from "./lib.mjs";

const { results, check } = checker();
const kill = reaper(5 * 60000);
const nsis = join(lightDir, "src-tauri", "target", "release", "bundle", "nsis");
const setup = join(nsis, readdirSync(nsis).find((f) => f.endsWith("-setup.exe")));
const size = (p) => (statSync(p).isDirectory() ? readdirSync(p).reduce((a, f) => a + size(join(p, f)), 0) : statSync(p).size);
const mb = (b) => `${(b / 1e6).toFixed(1)} MB`;

check("installer 50 MB or less", size(setup) <= 50e6, mb(size(setup)));
const to = join(lightDir, "out", "win", "LivePad");
mkdirSync(join(lightDir, "out", "win"), { recursive: true });
execFileSync(setup, ["/S", `/D=${to}`], { stdio: "inherit", timeout: 180000, windowsVerbatimArguments: true });
const exe = join(to, "LivePad.exe");
const there = await until(() => {
  try {
    return statSync(exe).size > 0;
  } catch {
    return false;
  }
}, 60000);
check("it installs", there, to);
await sleep(1000);
const version = JSON.parse(readFileSync(join(repo, "shared", "version.json"), "utf8")).version;
const said = execFileSync("powershell", ["-NoProfile", "-Command", `(Get-Item '${exe}').VersionInfo.ProductVersion`], { encoding: "utf8" }).trim();
check("the program and the installer carry the version", said === version && setup.includes(`_${version}_`), `${said}, ${basename(setup)}`);
check("the licences are in it", readFileSync(join(to, "pack", "licences.txt"), "utf8").includes("Node.js"));
check("installed folder 150 MB or less", size(to) <= 150e6, `${mb(size(to))}; LivePad.exe ${mb(size(exe))}, server ${mb(size(join(to, "pack")))}`);

const dir = fresh("win-installed");
const port = 7851;
const t0 = Date.now();
const p = spawn(exe, [], { env: { ...process.env, LIVEPAD_TEST: "1", LIVEPAD_NO_SHORTCUTS: "1", LIVEPAD_PORT: String(port), LIVEPAD_USER_DATA: join(dir, "user"), LIVEPAD_CONFIG_DIR: join(dir, "config"), LIVEPAD_HOST: "127.0.0.1", LIVEPAD_STT: "stub", LIVEPAD_DIRECTOR: "stub", LIVEPAD_IMAGEGEN: "stub", LIVEPAD_AUDIO_AAC: "0", LIVEPAD_TEST_CONTROL: "7852", LIVEPAD_TEST_TOKEN: "not-a-door-here" }, stdio: "ignore" });
kill.add(p.pid);
const h = await until(() => health(`http://127.0.0.1:${port}`), 30000, 50);
check("the installed app starts its own server", h?.ok === true, `${Date.now() - t0} ms`);
await sleep(3000);
check("the installed app has no test door", await portFree(7852));
check("the installed app is still running", p.exitCode === null);
process.kill(p.pid);
check("its server ends with it", await until(() => portFree(port), 5000));
process.exit(results.some((r) => r.ok === false) ? 1 : 0);
