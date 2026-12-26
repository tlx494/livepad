// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pairButton } from "../src/ui/pair.js";

// The server announces itself on the network when it is asked for a pairing code, and macOS then asks the
// person about the local network. So nothing may ask before the panel is opened.
beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("asks for a pairing code only while the panel is open", async () => {
  const get = vi.fn(async () => new Response(JSON.stringify({ qr: "<svg></svg>", code: "048213", waitS: 0, address: "10.0.0.2:7777", phones: 0 })));
  vi.stubGlobal("fetch", get);
  const b = pairButton("t");
  document.body.append(b);
  await vi.advanceTimersByTimeAsync(5000);
  expect(get).not.toHaveBeenCalled();
  b.click();
  await vi.advanceTimersByTimeAsync(2100);
  expect(get.mock.calls.length).toBeGreaterThanOrEqual(2);
  b.click();
  const n = get.mock.calls.length;
  await vi.advanceTimersByTimeAsync(5000);
  expect(get).toHaveBeenCalledTimes(n);
});
