// A stand-in LivePad server for overlay checks before builder W's view is on
// main: /healthz as LivePad answers it, and test/fixtures/overlay.html for
// every page. Usage: node e2e/fake-server.mjs <port>
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[2] ?? 7798);
const html = readFileSync(join(here, "..", "test", "fixtures", "overlay.html"));
createServer((req, res) => {
  if (req.url === "/healthz") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ok: true, clients: 0, speech: false, platform: process.platform }));
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(html);
}).listen(port, "127.0.0.1", () => console.log(`fake server on ${port}`));
