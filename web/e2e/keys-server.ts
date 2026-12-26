// A LivePad server with no keys and no network, for keys.mjs: the real key routes, checker and providers run
// against a pretend RunPod, Anthropic and Deepgram inside this process. The test sets over IPC how each one
// answers. Nothing leaves the computer: any other address throws.
// Bundled into server/dist (so it finds server/node_modules).
// REAL_RUNPOD=<path of a runpod.env> (real.mjs only): calls to RunPod go through, with the key of that file put in
// here, in memory. The page, the config folder and the log only ever have the made-up key; at most MAX_REAL pictures.
import { mkdirSync, readFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { createApp } from "../../server/src/app.js";
import { defaultConfig } from "../../server/src/config.js";
import { stubVariant } from "../../server/src/render/snapshot.js";

type Mood = "works" | "refused" | "no_credit" | "down";
const how: Record<"runpod" | "anthropic" | "deepgram", Mood> & { pictureMs: number } = { runpod: "works", anthropic: "works", deepgram: "works", pictureMs: 1500 };
/** what was asked of whom: hosts and paths only, never a key */
const asked: Record<string, number> = {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const pictures = new Map<string, Buffer>();
let made = 0;

const net = globalThis.fetch;
const realKey = process.env.REAL_RUNPOD ? /^\s*(?:export\s+)?RUNPOD_API_KEY\s*=\s*["']?([^\s"']+)/m.exec(readFileSync(process.env.REAL_RUNPOD, "utf8"))?.[1] : undefined;
if (process.env.REAL_RUNPOD && !realKey) throw new Error("no key in the file REAL_RUNPOD names");
const MAX_REAL = Number(process.env.MAX_REAL ?? 40);

/** what the pretend AI writes: real.mjs and site-shots.mjs change it for each drawing. [pictures]: files the pretend
 *  RunPod answers with, one for each prompt (the quick first look then takes the last, so no picture comes twice); [sliders]: low, high, value */
const says = { title: "House on a hill", prompts: [] as string[], pictures: [] as string[], sliders: [] as [string, string, number][] };
const PROMPTS = ["A small house on a hill at dusk, gouache", "A red house by the sea, photograph", "A paper house on a desk, stop motion set"];
const prompts = () => (says.prompts.length ? says.prompts : PROMPTS);
function words(body: { system?: { text: string }[]; max_tokens: number }): string {
  const s = JSON.stringify(body.system ?? "");
  if (s.includes("Glance at the page")) return JSON.stringify({ change: 75, prompt: says.pictures.length ? prompts().at(-1) : prompts()[0] });
  if (s.includes("sketch-to-image")) return JSON.stringify({ change: 75, options: prompts().map((prompt) => ({ prompt })), title: says.title, brief: `${says.title}.`, intents: [] });
  return JSON.stringify({
    mood: "calm",
    sliders: (says.sliders.length ? says.sliders : [["Calm", "Tense", 24], ["Daylight", "Dusk", 40], ["Empty", "Lived in", 62], ["Plain", "Ornate", 35]]).map(([low, high, value]) => ({ low, high, value })),
    menu: [["Cosy", "Grand"], ["Near", "Far away"]].map(([low, high]) => ({ low, high })),
  });
}

function anthropic(body: { stream?: boolean; system?: { text: string }[]; max_tokens: number }): Response {
  const text = body.max_tokens === 1 ? "h" : words(body);
  const msg = { id: "msg_1", type: "message", role: "assistant", model: "stub", content: [] as unknown[], stop_reason: null as string | null, stop_sequence: null, usage: { input_tokens: 900, output_tokens: 80 } };
  if (!body.stream) return json({ ...msg, content: [{ type: "text", text }], stop_reason: "end_turn" });
  const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const all =
    ev("message_start", { message: msg }) +
    ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) +
    ev("content_block_delta", { index: 0, delta: { type: "text_delta", text } }) +
    ev("content_block_stop", { index: 0 }) +
    ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 80 } }) +
    ev("message_stop", {});
  return new Response(all, { headers: { "content-type": "text/event-stream" } });
}

const blank = () => {
  const c = createCanvas(512, 512);
  const x = c.getContext("2d");
  x.fillStyle = "#fff";
  x.fillRect(0, 0, 512, 512);
  return c.toBuffer("image/png");
};

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const u = new URL(input instanceof Request ? input.url : String(input));
  const at = `${u.host}${u.pathname.replace(/[0-9a-f-]{20,}/, "ID")}`;
  asked[at] = (asked[at] ?? 0) + 1;
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  const key = headers.get("x-api-key") ?? headers.get("authorization") ?? "";
  if (u.host === "img.test") return new Response(new Uint8Array(pictures.get(u.pathname)!), { headers: { "content-type": "image/png" } });
  if (realKey && !/anthropic|deepgram/.test(u.host)) {
    if (!u.host.endsWith("runpod.ai") && !u.host.endsWith("runpod.io")) return net(input, { signal: init?.signal ?? null }); // a finished picture
    if (/\/run(sync)?$/.test(u.pathname) && ++made > MAX_REAL) throw new TypeError("the limit of this run is used up");
    headers.set("authorization", `Bearer ${realKey}`);
    return net(input, { ...init, headers });
  }
  const who = u.host.includes("runpod") ? "runpod" : u.host.includes("anthropic") ? "anthropic" : u.host.includes("deepgram") ? "deepgram" : null;
  if (!who) throw new TypeError(`no network in this test: ${u.host}`);
  const mood: Mood = key.includes("wrong") ? "refused" : how[who];
  await sleep(120);
  if (mood === "down") throw new TypeError("fetch failed");
  if (mood === "refused") return json({ error: { type: "authentication_error", message: "invalid key" } }, 401);
  const credit = mood === "no_credit";
  if (who === "runpod") {
    if (u.pathname.endsWith("/billing/balance")) return json({ balanceAmount: credit ? 0 : 12, billingMode: "PREPAID" });
    if (credit) return json({ error: "insufficient funds" }, 402);
    if (!u.pathname.endsWith("/runsync")) return json({ status: "CANCELLED" });
    const body = JSON.parse(String(init?.body)) as { input: { images?: string[]; prompt?: string } };
    const n = made++;
    await sleep(how.pictureMs + (n % 3) * 500);
    const src = body.input.images?.[0]?.split(",")[1];
    const file = says.pictures[says.prompts.findIndex((p) => body.input.prompt?.includes(p))];
    if (file) pictures.set(`/${n}.png`, readFileSync(file));
    else pictures.set(`/${n}.png`, await stubVariant(src ? Buffer.from(src, "base64") : blank(), n % 4, `option ${(n % 3) + 1}`));
    return json({ id: `job-${n}`, status: "COMPLETED", executionTime: 1200, output: { result: `https://img.test/${n}.png`, cost: 0.006 } });
  }
  if (credit) return json({ type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low" } }, who === "anthropic" ? 400 : 402);
  if (who === "deepgram") return json({ results: {} });
  return anthropic(JSON.parse(String(init?.body)) as Parameters<typeof anthropic>[0]);
}) as typeof fetch;

const cfg = defaultConfig();
mkdirSync(cfg.dataDir, { recursive: true });
const app = createApp(cfg);
await app.listen();
process.send?.({ token: app.token });

type Cmd = { cmd: "how"; set: Partial<typeof how> } | { cmd: "asked" } | { cmd: "says"; set: Partial<typeof says> } | { cmd: "notice"; sid: string; text: string; level: "info" | "warn" };
process.on("message", (m: Cmd & { n: number }) => {
  if (m.cmd === "how") Object.assign(how, m.set);
  else if (m.cmd === "says") Object.assign(says, m.set);
  else if (m.cmd === "notice") app.store.get(m.sid)?.record({ v: 1, type: "notice", level: m.level, text: m.text });
  process.send?.({ ack: m.n, asked });
});
process.on("SIGTERM", () => void app.close().then(() => process.exit(0)));
