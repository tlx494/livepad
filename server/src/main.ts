// LivePad server entry: node dist/main.js
import { mkdirSync } from "node:fs";
import { createApp, SERVER_VERSION } from "./app.js";
import { deleteOldAudio, sweepAudio } from "./audio/archive.js";
import { defaultConfig } from "./config.js";
import { announce, announcer } from "./net/announce.js";
import { lanIp } from "./net/pairing.js";
import { makeProviders } from "./providers/select.js";

const cfg = defaultConfig();
mkdirSync(cfg.dataDir, { recursive: true });
const log = (m: string) => console.log(new Date().toISOString(), m);
const providers = makeProviders(cfg, log);
const app = createApp(cfg, providers, log, undefined, { onPairing: () => here.pairing() });
// sessions deleted more than 30 days ago leave the trash
const emptyTrash = () => {
  const purged = app.store.purgeTrash();
  if (purged.length) log(`trash: removed ${purged.join(", ")}`);
};
emptyTrash();
const port = await app.listen();
const here = announcer(cfg.announce, cfg.dataDir, () => announce(app.computer, port, SERVER_VERSION, log));
here.started();
console.log(`LivePad on http://${lanIp()}:${port} (LAN), pairing page http://127.0.0.1:${port}/pair, MCP http://127.0.0.1:${port}/mcp`);
console.log(`data ${cfg.dataDir}, web ${cfg.webDist}, providers ${JSON.stringify({ director: providers.director.name, imageGen: providers.imageGen.name, stt: providers.stt.name, mood: providers.mood?.name ?? "none", cleanup: providers.cleanup?.name ?? "none" })}`);

// audio older than 30 days goes; WAVs left by a run that never closed become AAC
sweepAudio(cfg.dataDir, Date.now(), cfg.audioAac ? undefined : async () => Promise.reject(new Error("AAC off")))
  .then((r) => (r.deleted || r.compressed ? log(`audio: ${r.deleted} old files deleted, ${r.compressed} WAVs compressed`) : undefined))
  .catch((e) => log(`audio sweep: ${(e as Error).message}`));

// 30 days is a promise (the privacy page), also when LivePad is left open for months
setInterval(() => {
  try {
    emptyTrash();
    const n = deleteOldAudio(cfg.dataDir);
    if (n) log(`audio: ${n} old files deleted`);
  } catch (e) {
    log(`old files: ${(e as Error).message}`);
  }
}, 6 * 3600 * 1000).unref();

const stop = async () => {
  await here.stop();
  await app.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
