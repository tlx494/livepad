import type { ClaudeStatus } from "../../../shared/src/protocol.js";

export const NOT_LISTENING_MS = 20_000;
export const PAGE_SWITCH_IDLE_MS = 3_000;

export type ClaudeLine = { key: "sent" | "notListening" } | { key: "received" | "done"; text?: string };

/** Starting value for "last pointer use": a page pushed right after load may switch at once. */
export const INITIAL_POINTER_AT = Number.NEGATIVE_INFINITY;

/** What to show next to Send. `now` is session time. */
export function claudeLine(c: ClaudeStatus | undefined, now: number): ClaudeLine | null {
  if (!c) return null;
  if (c.state === "sent") return now - c.t > NOT_LISTENING_MS ? { key: "notListening" } : { key: "sent" };
  if (c.state === "received") return c.text ? { key: "received", text: c.text } : { key: "received" };
  return c.text ? { key: "done", text: c.text } : { key: "done" };
}

/** A page Claude pushed is switched to only when the pointer has been idle for 3 s. */
export function shouldSwitchPage(p: { lastPointerAt: number; pointerDown: boolean }, now: number): boolean {
  return !p.pointerDown && now - p.lastPointerAt >= PAGE_SWITCH_IDLE_MS;
}
