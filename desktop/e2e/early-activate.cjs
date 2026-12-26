// Preloaded with `electron -r`: sends "activate" and "second-instance" before the app is ready, as macOS
// does when the app is started from the Dock. Before 2026-12-12 this threw "Cannot create BrowserWindow
// before app is ready".
const { app } = require("electron");
process.on("uncaughtException", (e) => { process.stdout.write(`EARLY-FAIL ${e.message}\n`); app.exit(3); });
setImmediate(() => {
  process.stdout.write(`EARLY ready=${app.isReady()}\n`);
  app.emit("activate", {}, false);
  app.emit("second-instance", {}, [], "");
  app.whenReady().then(() => setTimeout(() => { process.stdout.write("EARLY-OK\n"); app.exit(0); }, 4000));
});
