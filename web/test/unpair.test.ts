// @vitest-environment jsdom
// Round 8 (Z2): Unpair all devices, and how every page of this browser goes on with the new key.
import { beforeEach, describe, expect, it } from "vitest";
import { tokenNow } from "../src/logic/token.js";
import { Api } from "../src/net/api.js";
import { Connection, type SocketLike } from "../src/net/connection.js";
import { fs } from "../src/strings.features.js";
import { UnpairRow } from "../src/ui/unpair.js";

const s = fs.settings;
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => localStorage.clear());

describe("the key of this browser", () => {
  it("is the stored one, once there is a newer one than the page started with", () => {
    expect(tokenNow("old")).toBe("old");
    localStorage.setItem("livepad.token", "new");
    expect(tokenNow("old")).toBe("new");
    expect(tokenNow("")).toBe(""); // a page with no computer stays without one
  });

  it("a page that is told the new key uses it for its next socket and its requests", async () => {
    const urls: string[] = [];
    const socks: SocketLike[] = [];
    const conn = new Connection({
      url: "ws://x/ws",
      token: "old",
      clientId: "w",
      role: "web",
      makeSocket: (u) => {
        urls.push(u);
        const w: SocketLike = { readyState: 1, binaryType: "", onopen: null, onclose: null, onmessage: null, onerror: null, send: () => {}, close: () => {} };
        socks.push(w);
        return w;
      },
    });
    conn.start();
    socks[0]!.onopen!();
    socks[0]!.onmessage!({ data: JSON.stringify({ v: 1, type: "token", token: "new" }) });
    expect(conn.connected).toBe(true);
    socks[0]!.onclose!();
    conn.reconnectNow();
    expect(urls).toEqual(["ws://x/ws?token=old", "ws://x/ws?token=new"]);
    conn.stop();
    let sent = "";
    const api = new Api("http://x", "old", (_u, i) => {
      sent = new Headers(i?.headers).get("authorization") ?? "";
      return Promise.resolve(new Response("[]"));
    });
    await api.trash();
    expect(sent).toBe("Bearer new");
    expect(api.url("/a")).toBe("http://x/a?token=new");
  });
});

describe("the row Unpair all devices", () => {
  const make = (answer: () => Promise<Response>) => {
    const asked: string[] = [];
    const row = new UnpairRow(new Api("http://x", "old", (u, i) => (asked.push(`${i?.method} ${u}`), answer())));
    document.body.replaceChildren(row.el);
    const press = (act: string) => row.el.querySelector<HTMLButtonElement>(`[data-act="${act}"]`)!.click();
    return { row, asked, press };
  };

  it("says what it does, asks once in the page, and can be left alone", () => {
    const { row, asked, press } = make(() => Promise.reject(new Error("not asked")));
    expect(row.el.textContent).toContain(s.unpair);
    expect(row.el.textContent).toContain(s.unpairHow);
    press("unpair");
    expect(row.el.textContent).toContain(s.unpairSure);
    expect((document.activeElement as HTMLElement).dataset.act).toBe("keep");
    press("keep");
    expect(row.el.textContent).toContain(s.unpairHow);
    expect(asked).toEqual([]);
  });

  it("asks the computer, keeps the new key and says it is done", async () => {
    const { row, asked, press } = make(() => Promise.resolve(new Response(JSON.stringify({ token: "new" }))));
    press("unpair");
    press("unpairYes");
    await tick();
    expect(asked).toEqual(["POST http://x/api/unpair"]);
    expect(localStorage.getItem("livepad.token")).toBe("new");
    expect(row.el.textContent).toContain(s.unpaired);
  });

  it("says so when it did not work", async () => {
    const { row, press } = make(() => Promise.resolve(new Response("", { status: 500 })));
    press("unpair");
    press("unpairYes");
    await tick();
    expect(row.el.textContent).toContain(s.unpairFailed);
    expect(localStorage.getItem("livepad.token")).toBe(null);
  });
});
