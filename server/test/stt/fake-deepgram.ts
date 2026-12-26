// A stand-in for wss://api.deepgram.com/v1/listen. The "speech" is in the samples: every
// 100 ms frame holds one value, 0 = silence, n = the word "w<n>". So the fake recognises only
// what it was really sent, and a test can see audio lost or repeated across reconnects.
// It answers as the Deepgram docs describe: interim results per frame, is_final when a region
// closes, speech_final after a pause, ConfigureSuccess, Metadata and a clean close on CloseStream.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";

const FRAME = 1600;

export interface FakeConn {
  query: URLSearchParams;
  auth: string | undefined;
  /** ms of audio received */
  audioMs: number;
  /** control messages, in order */
  texts: { type: string; keyterms?: string[] }[];
  ws: WebSocket;
  frozen: boolean;
}

export interface FakeBehaviour {
  /** refuse the upgrade of connection n (0-based) with this status */
  refuse?: (n: number, query: URLSearchParams) => { status: number; error: string } | undefined;
  /** cut connection n after this much audio */
  cutAfterMs?: (n: number) => number | undefined;
  /** stop answering (pongs too) on connection n after this much audio: a silent drop */
  freezeAfterMs?: (n: number) => number | undefined;
  /** answer a Configure with this failure code */
  configureFailure?: (keyterms: string[]) => string | undefined;
  /** never answers speech_final, only UtteranceEnd */
  noSpeechFinal?: boolean;
}

interface W {
  n: number;
  t0: number;
  t1: number;
}

export class FakeDeepgram {
  readonly conns: FakeConn[] = [];
  attempts = 0;
  behaviour: FakeBehaviour = {};
  private http: Server = createServer();
  private wss = new WebSocketServer({ noServer: true, autoPong: false });

  async listen(): Promise<string> {
    this.http.on("upgrade", (req, socket, head) => {
      socket.on("error", () => {}); // a refused client hangs up at once
      const n = this.attempts++;
      const query = new URL(req.url ?? "/", "http://x").searchParams;
      const no = this.behaviour.refuse?.(n, query);
      if (no) {
        const body = JSON.stringify({ err_msg: no.error });
        socket.end(`HTTP/1.1 ${no.status} No\r\ndg-error: ${no.error}\r\ndg-request-id: r${n}\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`);
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.serve(ws, query, req.headers.authorization));
    });
    await new Promise<void>((ok) => this.http.listen(0, "127.0.0.1", ok));
    return `ws://127.0.0.1:${(this.http.address() as AddressInfo).port}/v1/listen`;
  }

  async close(): Promise<void> {
    for (const c of this.conns) c.ws.terminate();
    this.wss.close();
    this.http.closeAllConnections();
    await new Promise<void>((ok) => this.http.close(() => ok()));
  }

  private serve(ws: WebSocket, query: URLSearchParams, auth: string | undefined): void {
    const idx = this.conns.length;
    const c: FakeConn = { query, auth, audioMs: 0, texts: [], ws, frozen: false };
    this.conns.push(c);
    let from = 0; // start of the region not yet final, ms
    let words: W[] = [];
    let quiet = 0;
    let last = 0;
    const send = (o: unknown) => !c.frozen && ws.readyState === ws.OPEN && ws.send(JSON.stringify(o));
    const results = (to: number, isFinal: boolean, speechFinal: boolean, fromFinalize = false) =>
      send({
        type: "Results",
        channel_index: [0, 1],
        start: from / 1000,
        duration: (to - from) / 1000,
        is_final: isFinal,
        speech_final: speechFinal,
        from_finalize: fromFinalize,
        channel: {
          alternatives: [
            {
              transcript: words.map((w) => `w${w.n}`).join(" "),
              confidence: 0.99,
              words: words.map((w) => ({ word: `w${w.n}`, punctuated_word: `w${w.n}`, start: w.t0 / 1000, end: w.t1 / 1000, confidence: 0.99 })),
            },
          ],
        },
      });
    const finish = (to: number, speechFinal: boolean, fromFinalize = false) => {
      results(to, true, speechFinal, fromFinalize);
      from = to;
      words = [];
    };
    const frame = (v: number) => {
      const t0 = c.audioMs;
      const t1 = t0 + 100;
      // a region closes on a word boundary once it is a second long, as Nova's chunks do mid-sentence
      if (v !== last && t0 - from >= 1000) finish(t0, false);
      c.audioMs = t1;
      if (v) {
        if (v === last && words.length) words[words.length - 1]!.t1 = t1;
        else words.push({ n: v, t0, t1 });
        quiet = 0;
      } else quiet += 100;
      last = v;
      if (!v && quiet === 300) {
        if (this.behaviour.noSpeechFinal) {
          const end = words.at(-1)?.t1 ?? t1;
          finish(t1, false);
          send({ type: "UtteranceEnd", channel: [0, 1], last_word_end: end / 1000 });
        } else finish(t1, true);
      } else results(t1, false, false);
    };
    ws.on("ping", (d) => !c.frozen && ws.pong(d));
    ws.on("message", (data, isBinary) => {
      if (c.frozen) return;
      if (isBinary) {
        const b = data as Buffer;
        for (let i = 0; i + FRAME * 2 <= b.length; i += FRAME * 2) {
          frame(b.readInt16LE(i));
          const cut = this.behaviour.cutAfterMs?.(idx);
          if (cut !== undefined && c.audioMs >= cut) return ws.terminate();
          const freeze = this.behaviour.freezeAfterMs?.(idx);
          if (freeze !== undefined && c.audioMs >= freeze) {
            c.frozen = true;
            return;
          }
        }
        return;
      }
      const m = JSON.parse(String(data)) as { type: string; keyterms?: string[] };
      c.texts.push(m);
      if (m.type === "Configure") {
        const code = this.behaviour.configureFailure?.(m.keyterms ?? []);
        send(code ? { type: "ConfigureFailure", request_id: "r", code, description: code } : { type: "ConfigureSuccess", request_id: "r", keyterms: m.keyterms });
      }
      if (m.type === "Finalize") finish(c.audioMs, false, true);
      if (m.type === "CloseStream") {
        if (words.length) finish(c.audioMs, true);
        send({ type: "Metadata", request_id: "r", duration: c.audioMs / 1000, channels: 1 });
        ws.close(1000);
      }
    });
  }
}

/** Audio for the fake: each number is a 100 ms frame (0 silence, n = word n). */
export function speech(...frames: number[]): Int16Array[] {
  return frames.map((v) => new Int16Array(FRAME).fill(v));
}

/** words a..b, 200 ms each with no gap between them, then a 300 ms pause */
export function sentence(a: number, b: number): Int16Array[] {
  const f: number[] = [];
  for (let n = a; n <= b; n++) f.push(n, n);
  return speech(...f, 0, 0, 0);
}

export async function until(ok: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}
