import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { ServerMessage } from "../../../shared/src/protocol.js";
import { createApp, stubProviders, type App } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import { Deliverer, webhookPush } from "../../src/review/deliver.js";
import { ReviewSets, type ReviewSet } from "../../src/review/sets.js";
import { titleFrom } from "../../src/review/show.js";
import { tempDir } from "../tmp.js";

const L = { "x-livepad-local": "1", "content-type": "application/json" };
let app: App;
let dir: string;
let base: string;
let port: number;
let pushed: ReviewSet[];
let onPush: (set: ReviewSet) => Promise<boolean>;

beforeEach(async () => {
  dir = tempDir("livepad-show-");
  const cfg = defaultConfig({ LIVEPAD_DATA_DIR: join(dir, "data"), LIVEPAD_CONFIG_DIR: join(dir, "config"), LIVEPAD_HOST: "127.0.0.1", LIVEPAD_WEB_DIST: join(dir, "web"), LIVEPAD_CAFFEINATE: "0" });
  cfg.port = 0;
  pushed = [];
  onPush = async () => false;
  app = createApp(cfg, stubProviders(cfg), () => {}, async (set) => {
    pushed.push(set);
    return onPush(set);
  });
  port = await app.listen();
  base = `http://127.0.0.1:${port}`;
});
afterEach(async () => app.close());

function picture(name: string, w = 320, h = 180): string {
  const c = createCanvas(w, h);
  c.getContext("2d").fillRect(0, 0, w, h);
  const p = join(dir, name);
  writeFileSync(p, c.toBuffer("image/png"));
  return p;
}
const show = (body: unknown) => fetch(`${base}/api/local/show`, { method: "POST", headers: L, body: JSON.stringify(body) });
const said = (id: string, how: string) => fetch(`${base}/api/reviews/${id}/phone?token=${app.token}`, { method: "POST", body: JSON.stringify({ how }) });

async function phone(sessionId?: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${app.token}`);
  const msgs: ServerMessage[] = [];
  ws.on("message", (d) => msgs.push(JSON.parse(String(d))));
  await new Promise((ok) => ws.once("open", ok));
  ws.send(JSON.stringify({ v: 1, type: "hello", role: "phone", clientId: "ph", clientMono: 1, ...(sessionId ? { sessionId } : {}) }));
  const waitFor = async (type: string) => {
    for (let i = 0; i < 300; i++) {
      const m = msgs.find((x) => x.type === type);
      if (m) return m;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`no ${type}; got ${msgs.map((m) => m.type).join()}`);
  };
  await waitFor("clock");
  return { ws, msgs, waitFor };
}

describe("putting pictures up", () => {
  it("makes one design with a page per picture, in order, with no blank page and Live off", async () => {
    const r = (await (await show({ project: "market-day", title: "Bakery kitchen", pictures: [{ path: picture("01-kitchen_dusk.png") }, { path: picture("b.png", 200, 400), title: "With the lamp lower" }] })).json()) as { set: ReviewSet; phone: { how: string }; stream: string };
    const s = app.store.get(r.set.sessionId)!;
    expect(s.state).toMatchObject({ title: "Bakery kitchen", project: "market-day", live: false });
    expect(s.state.pages.map((p) => [p.title, p.aspect, p.review])).toEqual([
      ["Kitchen dusk", 1.7778, { setId: r.set.id, n: 1 }],
      ["With the lamp lower", 0.5, { setId: r.set.id, n: 2 }],
    ]);
    expect(s.state.currentPageId).toBe(s.state.pages[0]!.id);
    for (const p of s.state.pages) expect(existsSync(join(s.dir, p.refImage!))).toBe(true);
    expect(r.set.pictures.map((p) => p.source)).toEqual([join(dir, "01-kitchen_dusk.png"), join(dir, "b.png")]);
    expect(r.stream).toBe(join(dir, "data", "feedback", "stream.jsonl"));
    expect(r.phone.how).toBe("none"); // no phone, no push here
  });

  it("names the bad file and makes nothing", async () => {
    writeFileSync(join(dir, "notes.txt"), "hello");
    const bad = await show({ project: "p", title: "t", pictures: [{ path: picture("a.png") }, { path: join(dir, "notes.txt") }] });
    expect([bad.status, await bad.text()]).toEqual([400, `${join(dir, "notes.txt")}: not a PNG, JPEG or WebP picture`]);
    const gone = await show({ project: "p", title: "t", pictures: [{ path: join(dir, "no.png") }] });
    expect(await gone.text()).toContain("no such file");
    expect(readdirSync(join(dir, "data")).filter((x) => x.startsWith("ses_"))).toEqual([]);
  });

  it("takes nothing from a web page, another machine's name, or without pictures", async () => {
    const body = JSON.stringify({ project: "p", title: "t", pictures: [{ path: picture("a.png") }] });
    expect((await fetch(`${base}/api/local/show`, { method: "POST", headers: { "content-type": "application/json" }, body })).status).toBe(403);
    expect((await fetch(`${base}/api/local/show`, { method: "POST", headers: { ...L, origin: "https://evil.example" }, body })).status).toBe(403);
    expect((await show({ project: "p", title: "t", pictures: [] })).status).toBe(400);
    expect((await show({ project: "p", title: "t", pictures: [{ path: "relative.png" }] })).status).toBe(400);
    expect((await fetch(`${base}/api/reviews/set_x/phone`, { method: "POST", body: "{}" })).status).toBe(401);
  });

  it("reads a name from the file", () => {
    expect([titleFrom("/a/02-kitchen_dusk.png"), titleFrom("/a/hero.final.webp"), titleFrom("/a/3.png")]).toEqual(["Kitchen dusk", "Hero.final", "3"]);
  });
});

describe("telling the phone", () => {
  it("asks an open phone, whatever design it is in, and says what it did", async () => {
    const ph = await phone();
    const going = show({ project: "p", title: "Kitchen", pictures: [{ path: picture("a.png") }, { path: picture("b.png") }] });
    const m = await ph.waitFor("review.open");
    if (m.type !== "review.open") throw new Error();
    expect(m).toMatchObject({ title: "Kitchen", count: 2 });
    expect((await said(m.setId, "waiting")).status).toBe(200);
    expect(((await (await going).json()) as { phone: unknown }).phone).toEqual({ how: "waiting", via: "socket" });
    // later he put the pen down, and it opened: that is what counts from then on
    await said(m.setId, "opened");
    await said(m.setId, "notice");
    const now = (await (await fetch(`${base}/api/local/show/${m.setId}`, { headers: L })).json()) as { set: ReviewSet };
    expect(now.set.phone!.how).toBe("opened");
    expect(pushed).toEqual([]);
    ph.ws.close();
  });

  it("pushes when no phone is there, and shows it to a phone that comes in later until it was opened", async () => {
    onPush = async (set) => {
      setTimeout(() => void said(set.id, "quiet"), 20);
      return true;
    };
    const r = (await (await show({ project: "p", title: "Kitchen", pictures: [{ path: picture("a.png") }] })).json()) as { set: ReviewSet; phone: unknown };
    expect(r.phone).toEqual({ how: "quiet", via: "push" });
    const first = await phone();
    expect(await first.waitFor("review.open")).toMatchObject({ setId: r.set.id });
    await said(r.set.id, "opened");
    first.ws.close();
    const second = await phone();
    await new Promise((ok) => setTimeout(ok, 60));
    expect(second.msgs.some((x) => x.type === "review.open")).toBe(false);
    second.ws.close();
  });

  it("falls back to the push when the open socket says nothing, and gives up in the end", async () => {
    const sets = new ReviewSets(tempDir("livepad-sets-"));
    const set: ReviewSet = { id: "set_1", sessionId: "ses_1", project: "p", title: "t", t: Date.now(), pictures: [{ n: 1, pageId: "pg_1", source: "/a.png" }] };
    sets.add(set);
    const asked: string[] = [];
    const d = new Deliverer({ phones: () => 1, toPhones: () => asked.push("socket") }, sets, async () => (asked.push("push"), true), { socket: 10, push: 10 });
    expect(await d.show(set)).toEqual({ how: "none" });
    expect(asked).toEqual(["socket", "push"]);
  });

  it("does not come back to a set that is a day old, or to an older one than the newest", () => {
    const sets = new ReviewSets(tempDir("livepad-sets-"));
    const set = (id: string, t: number): ReviewSet => ({ id, sessionId: "s", project: "p", title: "t", t, pictures: [] });
    sets.add(set("set_a", 1000));
    expect(sets.unseen(2000)?.id).toBe("set_a");
    expect(sets.unseen(1000 + 25 * 3600 * 1000)).toBeUndefined();
    sets.add(set("set_b", 1500));
    sets.phone("set_b", "opened", 1600);
    expect(sets.unseen(2000)).toBeUndefined();
  });

  it("sends the webhook ids and a number only, and never logs its address", async () => {
    const config = tempDir("livepad-cfg-");
    const log: string[] = [];
    const set: ReviewSet = { id: "set_1", sessionId: "ses_1", project: "p", title: "Private title", t: 1, pictures: [{ n: 1, pageId: "pg_1", source: "/a.png" }] };
    expect(await webhookPush(config, (m) => log.push(m))(set)).toBe(false);
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, "phone-push-url"), "http://home.example/api/webhook/abc123\n");
    const calls: { url: string; body: string }[] = [];
    const post = (status: number) => (async (url: string, o: { body: string }) => (calls.push({ url, body: o.body }), new Response("", { status }))) as unknown as typeof fetch;
    expect(await webhookPush(config, (m) => log.push(m), post(200))(set)).toBe(true);
    expect(await webhookPush(config, (m) => log.push(m), post(500))(set)).toBe(false);
    expect(await webhookPush(config, (m) => log.push(m), (async () => { throw new Error("failed http://home.example/api/webhook/abc123"); }) as unknown as typeof fetch)(set)).toBe(false);
    expect(calls[0]).toEqual({ url: "http://home.example/api/webhook/abc123", body: '{"set":"set_1","session":"ses_1","page":"pg_1","count":1}' });
    expect(log.join(" ")).not.toContain("abc123");
  });
});

describe("bin/livepad-show", () => {
  const run = (...args: string[]) =>
    new Promise<{ code: number; out: string; err: string }>((ok) => {
      execFile(process.execPath, [join(import.meta.dirname, "../../../bin/livepad-show"), ...args], { cwd: dir, env: { ...process.env, LIVEPAD_PORT: String(port), LIVEPAD_ADB: "off" } }, (e, out, err) => ok({ code: (e?.code as number) ?? 0, out, err }));
    });

  it("puts the files up and says how it went", async () => {
    picture("one.png");
    picture("two.png");
    const r = await run("market-day", "Bakery", "one.png", "Lamp lower=two.png");
    expect(r.err).toBe("");
    expect(r.out).toMatch(/^The phone did not answer\. The pictures come up when he next opens LivePad, for 24 hours\.\nset {6}(set_[a-z0-9]+)\n {2}\1\.1 {2}One\n {2}\1\.2 {2}Lamp lower\nstream {3}.*stream\.jsonl\n$/);
    expect(JSON.parse(readFileSync(join(dir, "data/feedback/sets.json"), "utf8"))).toHaveLength(1);
  });

  it("says which file is missing, and how to call it", async () => {
    expect(await run("p", "t", "none.png")).toMatchObject({ code: 1, err: expect.stringContaining("none.png: no such file") as string });
    expect(await run("p", "t")).toMatchObject({ code: 2, err: expect.stringContaining("usage:") as string });
  });
});
