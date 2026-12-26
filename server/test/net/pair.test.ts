// Round 5 (C): six digits instead of the long key.
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createApp, type App } from "../../src/app.js";
import { defaultConfig } from "../../src/config.js";
import { CODE_LIFE_MS, PairCodes } from "../../src/net/pair-code.js";
import { isLocalNetwork, localName, pairQr, pairUrl, sameOrigin } from "../../src/net/pairing.js";
import { tempDir } from "../tmp.js";

describe("the code", () => {
  const set = () => {
    let t = 1000;
    let n = 100000;
    const codes = new PairCodes(() => t, () => String(n++), () => `secret-${n}`);
    return { codes, pass: (ms: number) => (t += ms) };
  };

  it("nothing is taken while no code is shown: not by luck, and trying costs nobody a wait", () => {
    const { codes, pass } = set();
    for (let i = 0; i < 50; i++) expect(codes.try("100000")).toEqual({ ok: false, error: "wrong_code" });
    expect(codes.current()).toMatchObject({ code: "100000", waitMs: 0 });
    pass(CODE_LIFE_MS);
    expect(codes.try("100000")).toEqual({ ok: false, error: "wrong_code" });
  });

  it("the picture carries a secret of its own: good once, for as long as the digits, and a photo of it is worth nothing afterwards", () => {
    const { codes, pass } = set();
    const first = codes.current().secret;
    expect(codes.try(first)).toEqual({ ok: true });
    expect(codes.try(first)).toEqual({ ok: false, error: "wrong_code" });
    const second = codes.current().secret;
    expect(second).not.toBe(first);
    pass(CODE_LIFE_MS);
    expect(codes.try(second)).toEqual({ ok: false, error: "wrong_code" });
    // the digits and the secret go together
    const third = codes.current();
    expect(codes.try(third.code)).toEqual({ ok: true });
    expect(codes.try(third.secret)).toMatchObject({ ok: false });
  });

  it("an old picture costs no try, and somebody else's wrong digits do not stop a scan", () => {
    const { codes } = set();
    const old = codes.current().secret;
    codes.try(old);
    for (let i = 0; i < 30; i++) expect(codes.try(old)).toEqual({ ok: false, error: "wrong_code" });
    for (let i = 0; i < 5; i++) codes.try(codes.current().code === "0" ? "1" : "000000");
    const now = codes.current();
    expect(now.waitMs).toBeGreaterThan(0);
    expect(codes.try(now.code)).toMatchObject({ error: "wait" });
    expect(codes.try(now.secret)).toEqual({ ok: true });
  });

  it("the secret is too long to guess", () => {
    const seen = new Set(Array.from({ length: 200 }, () => new PairCodes().current().secret));
    expect(seen.size).toBe(200);
    for (const x of seen) expect(x).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it("is six digits, also by default", () => {
    for (let i = 0; i < 200; i++) expect(new PairCodes().current().code).toMatch(/^\d{6}$/);
  });

  it("lasts ten minutes, works once, and a new one takes its place", () => {
    const { codes, pass } = set();
    expect(codes.current().code).toBe("100000");
    pass(CODE_LIFE_MS - 1);
    expect(codes.current().code).toBe("100000");
    expect(codes.try("100000")).toEqual({ ok: true });
    expect(codes.try("100000")).toEqual({ ok: false, error: "wrong_code" });
    expect(codes.current().code).toBe("100001");
    pass(CODE_LIFE_MS);
    expect(codes.try("100001")).toMatchObject({ ok: false });
    expect(codes.current().code).toBe("100002");
  });

  it("five wrong tries make a new code and a wait that doubles; the right code is refused during it", () => {
    const { codes, pass } = set();
    const five = () => (codes.current(), Array.from({ length: 5 }, () => codes.try("000000")).at(-1));
    expect(five()).toEqual({ ok: false, error: "wait", waitMs: 30_000 });
    const next = codes.current().code;
    expect(next).toBe("100001");
    expect(codes.try(next)).toEqual({ ok: false, error: "wait", waitMs: 30_000 });
    pass(30_000);
    expect(five()).toMatchObject({ waitMs: 60_000 });
    pass(60_000);
    expect(five()).toMatchObject({ waitMs: 120_000 });
    pass(120_000);
    expect(codes.try(codes.current().code)).toEqual({ ok: true });
    expect(five()).toMatchObject({ waitMs: 30_000 });
  });

  it("wrong tries add up over codes that ran out, and the wait stops growing at an hour", () => {
    const { codes, pass } = set();
    codes.current();
    for (let i = 0; i < 4; i++) codes.try("000000");
    pass(CODE_LIFE_MS);
    codes.current();
    expect(codes.try("000000")).toMatchObject({ error: "wait" });
    let last = 0;
    for (let i = 0; i < 12; i++) {
      pass(60 * 60_000);
      codes.current();
      for (let k = 0; k < 5; k++) {
        const r = codes.try("000000");
        if (!r.ok && r.error === "wait") last = r.waitMs;
      }
    }
    expect(last).toBe(60 * 60_000);
  });
});

describe("who may pair", () => {
  it("takes the local network only", () => {
    for (const a of ["127.0.0.1", "::1", "::ffff:192.168.1.9", "10.1.2.3", "172.20.0.4", "169.254.3.3", "fe80::1%en0", "fd12::9"]) expect(isLocalNetwork(a, {}), a).toBe(true);
    for (const a of ["8.8.8.8", "::ffff:1.2.3.4", "172.32.0.1", "100.100.1.1", "2001:db8::5", ""]) expect(isLocalNetwork(a, {}), a).toBe(false);
  });

  it("takes a public address on a network this computer is on", () => {
    const own = { en0: [{ address: "2001:db8:1:2::9", netmask: "ffff:ffff:ffff:ffff::", family: "IPv6" as const, mac: "", internal: false, cidr: "2001:db8:1:2::9/64", scopeid: 0 }] };
    expect(isLocalNetwork("2001:db8:1:2::77", own)).toBe(true);
    expect(isLocalNetwork("2001:db8:1:3::77", own)).toBe(false);
  });

  it("refuses pages of other sites and names pointed at this computer", () => {
    expect(sameOrigin("192.168.1.2:7777", undefined)).toBe(true);
    expect(sameOrigin("my-mac.local:7777", "http://my-mac.local:7777")).toBe(true);
    expect(sameOrigin("192.168.1.2:7777", "https://elsewhere.example")).toBe(false);
    expect(sameOrigin("elsewhere.example:7777", "http://elsewhere.example:7777")).toBe(false);
    expect(sameOrigin("elsewhere.example:7777", undefined)).toBe(false);
  });
});

describe("over HTTP", () => {
  let app: App;
  let base: string;
  const log: string[] = [];
  beforeAll(async () => {
    const dir = tempDir("livepad-pair-");
    app = createApp(defaultConfig({ LIVEPAD_DATA_DIR: join(dir, "data"), LIVEPAD_CONFIG_DIR: join(dir, "config"), LIVEPAD_PORT: "0", LIVEPAD_HOST: "127.0.0.1", LIVEPAD_CAFFEINATE: "0" }), undefined, (m) => log.push(m));
    base = `http://127.0.0.1:${await app.listen()}`;
  });
  afterAll(async () => app.close());

  const panel = async () => (await fetch(`${base}/api/pair?token=${app.token}`)).json() as Promise<{ qr: string; code: string; waitS: number; address: string; phones: number }>;
  const post = (body: unknown, headers: Record<string, string> = {}) => fetch(`${base}/api/pair`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

  it("the panel needs the key", async () => {
    expect((await fetch(`${base}/api/pair`)).status).toBe(401);
    const p = await panel();
    expect(p.code).toMatch(/^\d{6}$/);
    expect(p.qr).toContain("<svg");
    expect(p.phones).toBe(0);
  });

  it("a right code gives the key and the computer once; nothing secret is logged", async () => {
    const { code } = await panel();
    const r = await post({ code, deviceName: "Test phone" });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toEqual({ token: app.token, computerId: app.computer.id, computerName: app.computer.name });
    expect((await post({ code })).status).toBe(403);
    expect((await panel()).code).not.toBe(code);
    expect(log.some((l) => l.includes("Test phone"))).toBe(true);
    expect(log.some((l) => l.includes(code) || l.includes(app.token))).toBe(false);
  });

  it("the picture never holds the key, and what it holds pairs one phone", async () => {
    const link = pairUrl("192.168.1.2:7777", "studio.local:7777", app.pairCodes.current().secret, app.computer);
    expect(link).toBe(`livepad://pair?host=192.168.1.2%3A7777&name=studio.local%3A7777&code=${app.pairCodes.current().secret}&id=${app.computer.id}&computer=${encodeURIComponent(app.computer.name)}`);
    const { qr } = await panel();
    // the same squares as the link with the secret, so not the ones with the key
    const { address } = await panel();
    expect(qr).toBe(await pairQr(address, `${localName()}:${address.split(":").at(-1)}`, app.pairCodes.current().secret, app.computer));
    const code = app.pairCodes.current().secret;
    expect(await (await post({ code, deviceName: "Scanner" })).json()).toMatchObject({ token: app.token });
    expect((await post({ code })).status).toBe(403);
    expect((await panel()).qr).not.toBe(qr);
  });

  it("what is no code at all is a bad request and costs no try; a page elsewhere is refused", async () => {
    for (const code of ["", "12345", "1234567", "12a456", "x".repeat(23), 123456]) expect((await post({ code })).status).toBe(400);
    const { code } = await panel();
    expect((await post({ code }, { origin: "https://elsewhere.example" })).status).toBe(403);
    expect((await panel()).code).toBe(code);
  });

  it("counts the phones that are connected", async () => {
    const ws = new WebSocket(`${base.replace("http", "ws")}/ws?token=${app.token}`);
    await new Promise((ok) => ws.once("open", ok));
    ws.send(JSON.stringify({ v: 1, type: "hello", role: "phone", clientId: "android-x", clientMono: 1 }));
    await new Promise((ok) => ws.once("message", ok));
    expect((await panel()).phones).toBe(1);
    ws.close();
  });

  it("the fifth wrong code answers 429 with the seconds to wait, and the panel says so too", async () => {
    let r = await post({ code: "000000" });
    for (let i = 0; i < 5 && r.status !== 429; i++) r = await post({ code: "000000" });
    expect(r.status).toBe(429);
    expect(await r.json()).toEqual({ error: "wait", waitS: 30 });
    const p = await panel();
    expect(p.waitS).toBeGreaterThan(28);
    expect((await post({ code: p.code })).status).toBe(429);
  });

  it("the page on the computer shows the digits and the code, never the key", async () => {
    const html = await (await fetch(`${base}/pair`)).text();
    const shown = html.replace(/<script[\s\S]*?<\/script>/g, "");
    expect(shown.includes(app.token)).toBe(false);
    const { code } = await panel();
    expect(shown.includes(`${code.slice(0, 3)}<span>${code.slice(3)}</span>`)).toBe(true);
  });

  it("the code stays under 60 squares a side, so a small one still reads", async () => {
    const svg = await pairQr("192.168.100.100:7777", "Studio-MacBook-Pro.local:7777", "f".repeat(64), { id: "cmp_0123456789abcdef", name: "Studio-MacBook-Pro" });
    expect(Number(/viewBox="0 0 (\d+)/.exec(svg)![1]) - 2).toBeLessThan(60);
  });
});
