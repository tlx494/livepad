import { describe, expect, it } from "vitest";
import { createKeyChecker } from "../../src/keys/check.js";

function mockFetch(handler: (url: string, init?: RequestInit) => Promise<Response> | Response): typeof fetch {
  return ((input: string | URL | Request, init?: RequestInit) => Promise.resolve(handler(String(input), init))) as typeof fetch;
}

describe("provider key checker", () => {
  it("runpod: checks billing balance first, detects no_credit on prepaid <= 0, falls back on 403 scoped key", async () => {
    const ok = createKeyChecker({
      fetch: mockFetch(async (url) => {
        expect(url).toContain("/billing/balance");
        return new Response(JSON.stringify({ balanceAmount: 12.5, billingMode: "PREPAID" }), { status: 200 });
      }),
    });
    expect(await ok("runpod", "rpa_good_1234")).toBe("works");

    const empty = createKeyChecker({
      fetch: mockFetch(async () => new Response(JSON.stringify({ balanceAmount: 0, billingMode: "PREPAID" }), { status: 200 })),
    });
    expect(await empty("runpod", "rpa_empty_1234")).toBe("no_credit");

    const postpaid = createKeyChecker({
      fetch: mockFetch(async () => new Response(JSON.stringify({ balanceAmount: 0, billingMode: "POSTPAID" }), { status: 200 })),
    });
    expect(await postpaid("runpod", "rpa_post_1234")).toBe("works");

    const refused = createKeyChecker({
      fetch: mockFetch(async () => new Response('{"title":"Unauthorized"}', { status: 401 })),
    });
    expect(await refused("runpod", "rpa_bad_1234")).toBe("refused");

    // Scoped Serverless-only key gets 403 on billing/balance, then 400 (valid auth, invalid job id) on p-image-2/status
    const calls: string[] = [];
    const scoped = createKeyChecker({
      fetch: mockFetch(async (url) => {
        calls.push(url);
        if (url.includes("/billing/balance")) return new Response("forbidden", { status: 403 });
        return new Response('{"detail":"invalid job id format"}', { status: 400 });
      }),
    });
    expect(await scoped("runpod", "rpa_scoped_1234")).toBe("works");
    expect(calls).toHaveLength(2);

    const scopedRefused = createKeyChecker({
      fetch: mockFetch(async (url) => (url.includes("/billing/balance") ? new Response("forbidden", { status: 403 }) : new Response("unauthorized", { status: 401 }))),
    });
    expect(await scopedRefused("runpod", "rpa_scoped_bad")).toBe("refused");

    const down = createKeyChecker({
      fetch: mockFetch(async () => {
        throw new Error("ECONNREFUSED");
      }),
    });
    expect(await down("runpod", "rpa_down_1234")).toBe("unreachable");
  });

  it("anthropic: uses a 1-token Haiku call and distinguishes works, refused, no_credit, unreachable", async () => {
    const seen: { url: string; body: string; key: string | null }[] = [];
    const ok = createKeyChecker({
      anthropicModel: "claude-haiku-5-5",
      fetch: mockFetch(async (url, init) => {
        const h = new Headers(init?.headers);
        seen.push({ url, body: String(init?.body ?? ""), key: h.get("x-api-key") });
        return new Response('{"id":"msg_1"}', { status: 200 });
      }),
    });
    expect(await ok("anthropic", "sk-ant-ok-1234")).toBe("works");
    expect(seen[0]!.url).toContain("/v1/messages");
    expect(JSON.parse(seen[0]!.body)).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 1 });
    expect(seen[0]!.key).toBe("sk-ant-ok-1234");

    expect(await createKeyChecker({ fetch: mockFetch(async () => new Response("nope", { status: 401 })) })("anthropic", "sk-ant-bad")).toBe("refused");
    expect(
      await createKeyChecker({
        fetch: mockFetch(async () => new Response(JSON.stringify({ error: { message: "Your credit balance is too low to access the Anthropic API." } }), { status: 400 })),
      })("anthropic", "sk-ant-broke"),
    ).toBe("no_credit");
    expect(await createKeyChecker({ fetch: mockFetch(async () => new Response("err", { status: 503 })) })("anthropic", "sk-ant-503")).toBe("unreachable");
  });

  it("deepgram: sends 50 ms silent PCM to nova-3 and distinguishes works, refused, no_credit, unreachable", async () => {
    const ok = createKeyChecker({
      fetch: mockFetch(async (url, init) => {
        expect(url).toContain("/v1/listen");
        expect(url).toContain("model=nova-3");
        const h = new Headers(init?.headers);
        expect(h.get("authorization")).toBe("Token dg_ok_1234");
        return new Response('{"results":{}}', { status: 200 });
      }),
    });
    expect(await ok("deepgram", "dg_ok_1234")).toBe("works");
    expect(await createKeyChecker({ fetch: mockFetch(async () => new Response("invalid", { status: 401 })) })("deepgram", "dg_bad")).toBe("refused");
    expect(await createKeyChecker({ fetch: mockFetch(async () => new Response("insufficient funds", { status: 402 })) })("deepgram", "dg_broke")).toBe("no_credit");
    expect(await createKeyChecker({ fetch: mockFetch(async () => new Response("bad gateway", { status: 502 })) })("deepgram", "dg_down")).toBe("unreachable");
  });
});
