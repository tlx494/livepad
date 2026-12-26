// Runs the bundled server and ends with the app: the shell holds this process's
// standard input open, so when the shell goes, however it goes, the input ends
// and the server stops. Copied into the server pack by stage-server.mjs.
let ending = false;
function end() {
  if (ending) return;
  ending = true;
  // the server's own clean stop (it saves and closes its sockets)
  if (process.listenerCount("SIGTERM") > 0) process.emit("SIGTERM", "SIGTERM");
  setTimeout(() => process.exit(0), process.listenerCount("SIGTERM") > 0 ? 1500 : 0);
}
process.stdin.on("end", end);
process.stdin.on("close", end);
process.stdin.on("error", end);
process.stdin.resume();
// Another program holds the port, or Windows has set it aside: the shell tries the
// next one (PORT_TAKEN in src-tauri/src/server.rs). Anything else ends it as before.
process.on("uncaughtException", (e) => {
  console.error(e);
  process.exit(e?.syscall === "listen" && ["EADDRINUSE", "EACCES"].includes(e.code) ? 98 : 1);
});
await import("./server.mjs");
