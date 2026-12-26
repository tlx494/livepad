// The mic test in Settings (round 5 W): sound in, words back, and nothing kept. A socket of its own at
// /ws/mic-test, so a test makes no transcript, no recording and no round. Client sends LPA1 frames; the
// server answers { text, final } and, once, { ready: true } or { speech: false }. It ends after a minute.
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { decodeAudioFrame } from "../../../shared/src/audio.js";
import { speechAvailable } from "../providers/stt-select.js";
import type { Stt } from "../providers/types.js";
import { requestUrl } from "./http.js";
import type { PairKey } from "./pairing.js";
import { localKeyAccess } from "./routes-keys.js";

export const MIC_TEST_PATH = "/ws/mic-test";
export const MIC_TEST_MS = 60_000;

export class MicTest {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  /** true: from the computer itself */
  private sockets = new Map<WebSocket, boolean>();

  constructor(
    private key: PairKey,
    private stt: Stt,
    private maxMs = MIC_TEST_MS,
  ) {}

  /** Swap the STT provider live and end any active mic test cleanly. */
  setStt(stt: Stt): void {
    this.stt = stt;
    for (const ws of this.sockets.keys()) ws.close();
  }

  /** All devices were unpaired. */
  dropOthers(): void {
    for (const [ws, own] of this.sockets) if (!own) ws.terminate();
  }

  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (!this.key.matches(requestUrl(req)?.searchParams.get("token"))) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.run(ws, localKeyAccess(req)));
  }

  private run(ws: WebSocket, own: boolean): void {
    this.sockets.set(ws, own);
    const say = (m: object) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));
    if (!speechAvailable(this.stt)) {
      say({ speech: false });
      this.sockets.delete(ws);
      return ws.close();
    }
    const stream = this.stt.start({ onPartial: (s) => say({ text: s.text, final: false }), onFinal: (s) => say({ text: s.text, final: true }) });
    say({ ready: true });
    const end = setTimeout(() => ws.close(), this.maxMs);
    ws.on("message", (data, binary) => {
      if (!binary) return;
      const buf = Buffer.isBuffer(data) ? data : Buffer.concat(data as Buffer[]);
      const f = decodeAudioFrame(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
      if (f) stream.write(f.pcm);
    });
    ws.on("close", () => {
      this.sockets.delete(ws);
      clearTimeout(end);
      void stream.end();
    });
    ws.on("error", () => ws.close());
  }
}
