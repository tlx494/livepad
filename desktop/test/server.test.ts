import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { bundledEnv, chooseServer, configDir, probeHealth, readToken, waitHealthy, type FetchLike } from "../src/main/server.js";
import { defaultSettings } from "../src/main/settings.js";

const refused: FetchLike = async () => {
  throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
};
const livepad = (platform = "darwin"): FetchLike => async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true, clients: 0, speech: false, platform }) });
const foreignHttp: FetchLike = async () => ({ ok: true, status: 200, text: async () => "<html>some other app</html>" });
const timeout: FetchLike = async () => {
  throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
};
const garbage: FetchLike = async () => {
  throw Object.assign(new TypeError("fetch failed"), { cause: { code: "HPE_INVALID_CONSTANT" } });
};

describe("probeHealth", () => {
  it("knows LivePad by its /healthz JSON", async () => {
    expect(await probeHealth(livepad("win32"), "http://127.0.0.1:7777")).toEqual({ kind: "livepad", platform: "win32" });
  });
  it("says nothing is there when the connection is refused", async () => {
    expect(await probeHealth(refused, "http://127.0.0.1:7777")).toEqual({ kind: "none" });
  });
  it("says foreign for another program's answer, silence or garbage", async () => {
    expect((await probeHealth(foreignHttp, "x")).kind).toBe("foreign");
    expect((await probeHealth(timeout, "x")).kind).toBe("foreign");
    expect((await probeHealth(garbage, "x")).kind).toBe("foreign");
    const err404: FetchLike = async () => ({ ok: false, status: 404, text: async () => "{}" });
    expect(await probeHealth(err404, "x")).toEqual({ kind: "foreign", detail: "HTTP 404" });
  });
  it("asks /healthz on the origin", async () => {
    const seen: string[] = [];
    await probeHealth(async (u) => (seen.push(u), { ok: true, status: 200, text: async () => "{}" }), "http://127.0.0.1:7793");
    expect(seen).toEqual(["http://127.0.0.1:7793/healthz"]);
  });
});

describe("token and config dir", () => {
  it("reads ~/.config/livepad unless LIVEPAD_CONFIG_DIR is set", () => {
    expect(configDir({}, "/Users/x")).toBe(join("/Users/x", ".config", "livepad"));
    expect(configDir({ LIVEPAD_CONFIG_DIR: "/tmp/c" }, "/Users/x")).toBe("/tmp/c");
  });
  it("reads and trims the token, undefined when missing or empty", () => {
    const files: Record<string, string> = { [join("/c", "token")]: "abc\n" };
    expect(readToken((p) => files[p], "/c")).toBe("abc");
    expect(readToken(() => undefined, "/c")).toBeUndefined();
    expect(readToken(() => "  \n", "/c")).toBeUndefined();
  });
});

describe("chooseServer", () => {
  const files: Record<string, string> = { [join("/cfg", "token")]: "tok\n" };
  const deps = (fetch: FetchLike) => ({ fetch, readFile: (p: string) => files[p], configDir: "/cfg" });

  it("uses a running server and starts none", async () => {
    expect(await chooseServer(defaultSettings(), deps(livepad()))).toEqual({ kind: "running", origin: "http://127.0.0.1:7777", token: "tok" });
  });
  it("starts the bundled server when nothing answers", async () => {
    expect(await chooseServer({ ...defaultSettings(), port: 7795 }, deps(refused))).toEqual({ kind: "start", port: 7795, origin: "http://127.0.0.1:7795" });
  });
  it("names a foreign process on the port", async () => {
    const c = await chooseServer(defaultSettings(), deps(foreignHttp));
    expect(c.kind).toBe("foreign");
  });
  it("says so when a running server has no token file", async () => {
    const c = await chooseServer(defaultSettings(), { fetch: livepad(), readFile: () => undefined, configDir: "/none" });
    expect(c).toEqual({ kind: "noToken", origin: "http://127.0.0.1:7777", path: join("/none", "token") });
  });
  it("prefers a chosen remote computer, up or down", async () => {
    const s = { ...defaultSettings(), remote: { host: "192.168.1.20:7777", token: "rt" } };
    const seen: string[] = [];
    const up = await chooseServer(s, deps(async (u) => (seen.push(u), { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, clients: 1 }) })));
    expect(up).toEqual({ kind: "remote", origin: "http://192.168.1.20:7777", host: "192.168.1.20:7777", token: "rt", up: true });
    expect(seen).toEqual(["http://192.168.1.20:7777/healthz"]);
    expect((await chooseServer(s, deps(refused))) as { up: boolean }).toMatchObject({ kind: "remote", up: false });
  });
});

describe("bundledEnv", () => {
  const base = { PATH: "/bin", ELECTRON_RUN_AS_NODE: "1", LIVEPAD_PORT: "1" };
  it("sets port, data, web, config and drops Electron's variables", () => {
    const e = bundledEnv({ base, port: 7795, dataDir: "/u/data", webDist: "/r/web/dist", configDir: "/cfg", platform: "darwin" });
    expect(e).toMatchObject({ PATH: "/bin", LIVEPAD_PORT: "7795", LIVEPAD_DATA_DIR: "/u/data", LIVEPAD_WEB_DIST: "/r/web/dist", LIVEPAD_CONFIG_DIR: "/cfg" });
    expect(e.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(e.LIVEPAD_CAFFEINATE).toBeUndefined();
  });
  it("turns caffeinate off off macOS", () => {
    expect(bundledEnv({ base, port: 1, dataDir: "d", webDist: "w", configDir: "c", platform: "win32" }).LIVEPAD_CAFFEINATE).toBe("0");
    expect(bundledEnv({ base, port: 1, dataDir: "d", webDist: "w", configDir: "c", platform: "linux" }).LIVEPAD_CAFFEINATE).toBe("0");
  });
});

describe("waitHealthy", () => {
  const sleep = async () => {};
  it("is up once /healthz answers", async () => {
    let n = 0;
    const f: FetchLike = async (...a) => (++n < 3 ? refused(...a) : livepad()(...a));
    expect(await waitHealthy(f, "x", { timeoutMs: 10000, exited: () => false, sleep })).toBe("up");
    expect(n).toBe(3);
  });
  it("stops when the process exits", async () => {
    expect(await waitHealthy(refused, "x", { timeoutMs: 10000, exited: () => true, sleep })).toBe("exited");
  });
  it("times out", async () => {
    expect(await waitHealthy(refused, "x", { timeoutMs: 0, exited: () => false, sleep })).toBe("timeout");
  });
});
