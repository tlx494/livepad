// Small facts about where this page runs and what makes its pictures.
import type { SessionState } from "../../../shared/src/protocol.js";

/** The page is open on the computer itself: only there can keys be set and the mic be used. */
export function onComputer(hostname: string = location.hostname): boolean {
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

/**
 * The pictures come from a GPU of his own, which warms up and is paid by the hour. The computer says so; with a
 * public model there are no GPU words or settings.
 */
export function ownGpu(s: Pick<SessionState, "ownGpu"> | null | undefined): boolean {
  return s?.ownGpu === true;
}

/**
 * What connects Claude Code to this LivePad, with the port it really has: 7777 can be taken, and then it is the next
 * free one. Null on another device: `/mcp` answers this computer only.
 */
export function agentCommand(baseUrl: string): string | null {
  if (!URL.canParse(baseUrl)) return null;
  const { hostname, port } = new URL(baseUrl);
  return onComputer(hostname) ? `claude mcp add --transport http livepad http://127.0.0.1:${port || 80}/mcp` : null;
}

/** Send is there only with somebody to send to; a computer from before round 8 does not say, and keeps it. */
export function sendShown(s: Pick<SessionState, "agentConnected"> | null | undefined): boolean {
  return !!s && s.agentConnected !== false;
}
