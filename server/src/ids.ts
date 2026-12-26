import { randomBytes } from "node:crypto";

/** Short random id with a type prefix, e.g. ses_k3j9x2m1qa. */
export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(8).toString("base64url").replace(/[-_]/g, "").slice(0, 10).toLowerCase()}`;
}
