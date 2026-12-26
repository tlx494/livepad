// Round 5: which computer this is. Designs have a home, known by a random id made once and kept in the
// data folder, so it goes where the designs go: a new name, address or pairing token changes nothing.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

export interface Computer {
  id: string;
  name: string;
}

export const COMPUTER_ID = /^cmp_[a-f0-9]{16}$/;

/** "My-Laptop" from "My-Laptop.local". */
export function computerName(host = hostname()): string {
  return host.split(".")[0] || "computer";
}

export function ensureComputer(dataDir: string): Computer {
  const file = join(dataDir, "computer.json");
  if (existsSync(file)) {
    // a file that is there but unreadable must not turn into a new id: every phone would lose its home
    const { id } = JSON.parse(readFileSync(file, "utf8")) as { id?: unknown };
    if (typeof id !== "string" || !COMPUTER_ID.test(id)) throw new Error(`${file} holds no computer id`);
    return { id, name: computerName() };
  }
  mkdirSync(dataDir, { recursive: true });
  const id = `cmp_${randomBytes(8).toString("hex")}`;
  writeFileSync(`${file}.tmp`, JSON.stringify({ id }));
  renameSync(`${file}.tmp`, file);
  return { id, name: computerName() };
}
