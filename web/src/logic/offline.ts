// Why the socket is down, for the offline line: the Mac does not answer, the
// token was refused, or a reconnect is scheduled.
export type OfflineReason =
  | { kind: "unreachable"; retryInS: number; pending: number }
  | { kind: "refused"; pending: number }
  | { kind: "reconnecting"; retryInS: number; pending: number };

export interface OfflineProbe {
  /** GET /healthz answered */
  healthOk: boolean;
  /** HTTP status of an authed request, when the Mac answered */
  authStatus?: number;
}

export function offlineReason(probe: OfflineProbe | null, nextRetryAt: number, now: number, pending: number): OfflineReason {
  const retryInS = Math.max(0, Math.ceil((nextRetryAt - now) / 1000));
  if (probe && probe.healthOk && (probe.authStatus === 401 || probe.authStatus === 403)) return { kind: "refused", pending };
  if (probe && !probe.healthOk) return { kind: "unreachable", retryInS, pending };
  return { kind: "reconnecting", retryInS, pending };
}
