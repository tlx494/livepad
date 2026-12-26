// Cheapest live verification call per provider: proves auth and checks credit where possible.
// Never returns or logs the key.
import type { KeyCheckResult, KeyName } from "../../../shared/src/protocol.js";

export type KeyChecker = (name: KeyName, apiKey: string, signal?: AbortSignal) => Promise<KeyCheckResult>;

export interface KeyCheckerDeps {
  fetch?: typeof fetch;
  timeoutMs?: number;
  anthropicModel?: string;
  runpodRestUrl?: string;
  runpodBaseUrl?: string;
  anthropicBaseUrl?: string;
  deepgramBaseUrl?: string;
}

const CREDIT_RE = /credit|balance|billing|insufficient\s+funds|payment\s+required/i;

async function fetchWithTimeout(doFetch: typeof fetch, url: string, init: RequestInit, timeoutMs: number, external?: AbortSignal): Promise<Response> {
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  external?.addEventListener("abort", onAbort, { once: true });
  if (external?.aborted) ac.abort();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  timer.unref?.();
  try {
    return await doFetch(url, { ...init, signal: ac.signal });
  } finally {
    clearTimeout(timer);
    external?.removeEventListener("abort", onAbort);
  }
}

export function createKeyChecker(deps: KeyCheckerDeps = {}): KeyChecker {
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 10_000;
  const anthropicModel = deps.anthropicModel ?? "claude-haiku-5-5";
  const runpodRestUrl = (deps.runpodRestUrl ?? "https://api.runpod.io/v2").replace(/\/$/, "");
  const runpodBaseUrl = (deps.runpodBaseUrl ?? "https://api.runpod.ai/v2").replace(/\/$/, "");
  const anthropicBaseUrl = (deps.anthropicBaseUrl ?? "https://api.anthropic.com").replace(/\/$/, "");
  const deepgramBaseUrl = (deps.deepgramBaseUrl ?? "https://api.deepgram.com").replace(/\/$/, "");

  async function checkRunpod(apiKey: string, signal?: AbortSignal): Promise<KeyCheckResult> {
    try {
      const res = await fetchWithTimeout(
        doFetch,
        `${runpodRestUrl}/billing/balance`,
        { method: "GET", headers: { authorization: `Bearer ${apiKey}` } },
        timeoutMs,
        signal,
      );
      if (res.status === 200) {
        try {
          const data = (await res.json()) as { balanceAmount?: unknown; billingMode?: unknown };
          if (data.billingMode === "PREPAID" && typeof data.balanceAmount === "number" && data.balanceAmount <= 0) {
            return "no_credit";
          }
        } catch {
          // 200 OK still proves the key is valid
        }
        return "works";
      }
      if (res.status === 401) return "refused";
      if (res.status === 402) return "no_credit";
      if (res.status === 429) return "works";
      if (res.status === 403) {
        // Scoped serverless-only keys lack billing:read; verify against the public endpoint status route ($0)
        const probe = await fetchWithTimeout(
          doFetch,
          `${runpodBaseUrl}/p-image-2/status/00000000-0000-0000-0000-000000000000`,
          { method: "GET", headers: { authorization: `Bearer ${apiKey}` } },
          timeoutMs,
          signal,
        );
        if (probe.status === 401 || probe.status === 403) return "refused";
        if (probe.status === 402) return "no_credit";
        if (probe.status >= 500) return "unreachable";
        // 200, 400 (invalid job id format), 404, 429 all prove auth succeeded
        return "works";
      }
      return "unreachable";
    } catch {
      return "unreachable";
    }
  }

  async function checkAnthropic(apiKey: string, signal?: AbortSignal): Promise<KeyCheckResult> {
    try {
      const res = await fetchWithTimeout(
        doFetch,
        `${anthropicBaseUrl}/v1/messages`,
        {
          method: "POST",
          headers: {
            "x-api-key": apiKey,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: anthropicModel,
            max_tokens: 1,
            messages: [{ role: "user", content: "hi" }],
          }),
        },
        timeoutMs,
        signal,
      );
      if (res.status === 200) return "works";
      if (res.status === 401 || res.status === 403) return "refused";
      if (res.status === 402) return "no_credit";
      if (res.status === 400 || res.status === 429) {
        const text = await res.text().catch(() => "");
        return CREDIT_RE.test(text) ? "no_credit" : "works";
      }
      return "unreachable";
    } catch {
      return "unreachable";
    }
  }

  async function checkDeepgram(apiKey: string, signal?: AbortSignal): Promise<KeyCheckResult> {
    try {
      // 50 ms of 16 kHz 16-bit mono silence: tests nova-3 speech permission and balance (~$0.000004)
      const silence = new Uint8Array(1600);
      const res = await fetchWithTimeout(
        doFetch,
        `${deepgramBaseUrl}/v1/listen?model=nova-3&encoding=linear16&sample_rate=16000`,
        {
          method: "POST",
          headers: {
            authorization: `Token ${apiKey}`,
            "content-type": "audio/raw",
          },
          body: silence,
        },
        timeoutMs,
        signal,
      );
      if (res.status === 200) return "works";
      if (res.status === 401 || res.status === 403) return "refused";
      if (res.status === 402) return "no_credit";
      if (res.status === 400 || res.status === 429) {
        const text = await res.text().catch(() => "");
        return CREDIT_RE.test(text) ? "no_credit" : "works";
      }
      return "unreachable";
    } catch {
      return "unreachable";
    }
  }

  return (name, apiKey, signal) => {
    switch (name) {
      case "runpod":
        return checkRunpod(apiKey, signal);
      case "anthropic":
        return checkAnthropic(apiKey, signal);
      case "deepgram":
        return checkDeepgram(apiKey, signal);
    }
  };
}
