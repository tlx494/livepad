// The "other app" under the overlay: a small Electron window of its own
// process with a bold test pattern, always on top one level below the
// overlay ("floating" against the overlay's "screen-saver"), shown without
// focus. Prints "READY", then "CLICK x y" for every click it receives.
// Usage: electron e2e/backdrop.cjs --bounds=x,y,w,h --mute-audio
const { app, BrowserWindow } = require("electron");

const arg = process.argv.find((a) => a.startsWith("--bounds="));
const [x, y, width, height] = (arg ? arg.slice(9) : "0,0,480,360").split(",").map(Number);
app.commandLine.appendSwitch("mute-audio");
if (process.platform === "darwin") app.setActivationPolicy("accessory");
app.setPath("userData", require("node:path").join(require("node:os").tmpdir(), `livepad-backdrop-${process.pid}`));

const page = `<!doctype html><html><body style="margin:0;overflow:hidden">
<canvas id="c"></canvas>
<script>
const c = document.getElementById("c");
c.width = innerWidth; c.height = innerHeight;
const g = c.getContext("2d");
const s = 40;
for (let j = 0; j * s < innerHeight; j++) for (let i = 0; i * s < innerWidth; i++) {
  g.fillStyle = (i + j) % 2 ? "#00c853" : "#2962ff";
  g.fillRect(i * s, j * s, s, s);
}
g.fillStyle = "#ffd600"; g.fillRect(innerWidth / 2 - 6, 0, 12, innerHeight);
addEventListener("mousedown", (e) => console.log("CLICK " + e.screenX + " " + e.screenY));
</script></body></html>`;

app.whenReady().then(() => {
  const w = new BrowserWindow({ x, y, width, height, show: false, frame: false, resizable: false, hasShadow: false, skipTaskbar: true, focusable: true,
    webPreferences: { sandbox: true, contextIsolation: true } });
  w.setAlwaysOnTop(true, "floating");
  w.webContents.on("console-message", (e, _level, message) => {
    const msg = String(e.message ?? message ?? "");
    if (msg.startsWith("CLICK")) process.stdout.write(msg + "\n");
  });
  w.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(page)).then(() => {
    w.showInactive();
    const b = w.getBounds();
    process.stdout.write(`READY ${b.x} ${b.y} ${b.width} ${b.height}\n`);
  });
  setTimeout(() => app.quit(), Number(process.env.BACKDROP_MS ?? 20000));
});
