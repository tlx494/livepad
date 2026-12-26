// Guards: which pages may use the host seam, when a capture is allowed, and
// which permissions a page gets. Pure.

export function originOf(url: string | undefined | null): string | null {
  if (!url) return null;
  try {
    const o = new URL(url).origin;
    return o === "null" ? null : o;
  } catch {
    return null;
  }
}

/** Every IPC handler: the sending frame must be on the chosen server's origin. */
export function senderAllowed(senderOrigin: string | undefined | null, chosen: string | null): boolean {
  return !!chosen && !!senderOrigin && senderOrigin === chosen;
}

/** Navigation and new windows: only to the chosen server's origin. */
export function navigationAllowed(url: string, chosen: string | null): boolean {
  return !!chosen && originOf(url) === chosen;
}

/** Capture what is under: only within `windowMs` of a real input in the overlay, the shortcut or the tray. */
export class InputClock {
  private last = -Infinity;
  constructor(private windowMs = 1000) {}
  mark(now: number): void {
    this.last = now;
  }
  allowed(now: number): boolean {
    return now - this.last >= 0 && now - this.last <= this.windowMs;
  }
}

/**
 * Permission requests (decision 24): the microphone for the chosen server's
 * origin; clipboard writes for the same origin (the export sheet's Copy);
 * everything else refused.
 */
export function permissionAllowed(
  permission: string,
  o: { origin: string | null; mediaTypes?: readonly string[] },
  chosen: string | null,
): boolean {
  if (!chosen || o.origin !== chosen) return false;
  if (permission === "media") {
    const types = o.mediaTypes ?? [];
    return types.length > 0 && types.every((t) => t === "audio");
  }
  return permission === "clipboard-sanitized-write";
}

/** Permission checks (synchronous): the same rule, one media type at a time. */
export function permissionCheckAllowed(permission: string, origin: string | null, mediaType: string | undefined, chosen: string | null): boolean {
  if (!chosen || origin !== chosen) return false;
  if (permission === "media") return mediaType === "audio";
  return permission === "clipboard-sanitized-write";
}
