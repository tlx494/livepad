import { resolve, sep } from "node:path";

/** A session-relative path as an absolute one, refusing anything outside the session. */
export function insideSession(dir: string, rel: string | undefined): string | undefined {
  if (!rel) return undefined;
  const p = resolve(dir, rel);
  return p.startsWith(resolve(dir) + sep) ? p : undefined;
}
