// User-supplied API key storage: <configDir>/<name>.env (mode 600, atomic rename)
// and last-check metadata in <configDir>/key-checks.json (fingerprint only, never a whole key).
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  KEY_NAMES,
  type KeyCheckStatus,
  type KeyName,
  type KeyStatusLocal,
  type KeyStatusRemote,
} from "../../../shared/src/protocol.js";

export interface KeySpec {
  file: string;
  envVar: string;
}

export const KEY_SPECS: Record<KeyName, KeySpec> = {
  runpod: { file: "runpod.env", envVar: "RUNPOD_API_KEY" },
  anthropic: { file: "anthropic.env", envVar: "ANTHROPIC_API_KEY" },
  deepgram: { file: "deepgram.env", envVar: "DEEPGRAM_API_KEY" },
};

export function isKeyName(raw: string): raw is KeyName {
  return (KEY_NAMES as readonly string[]).includes(raw);
}

/** Validate a user-supplied API key string: trimmed, non-empty, single line, no control chars. */
export function validateKeyInput(raw: unknown): { ok: true; key: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "key must be a string" };
  const key = raw.trim();
  if (!key) return { ok: false, error: "key is empty" };
  if (key.length > 512) return { ok: false, error: "key is too long" };
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return { ok: false, error: "key contains invalid characters" };
  }
  return { ok: true, key };
}

function lineMatcher(envVar: string): RegExp {
  return new RegExp(`^[ \\t]*(?:export[ \\t]+)?${envVar}[ \\t]*=[ \\t]*(.*)$`);
}

export function atomicWrite600(configDir: string, filePath: string, content: string): void {
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, filePath);
  chmodSync(filePath, 0o600);
}

/** Read a provider key from <configDir>/<name>.env; undefined if absent or empty. */
export function readKey(configDir: string, name: KeyName): string | undefined {
  const spec = KEY_SPECS[name];
  const file = join(configDir, spec.file);
  if (!existsSync(file)) return undefined;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  const re = new RegExp(`^[ \\t]*(?:export[ \\t]+)?${spec.envVar}[ \\t]*=[ \\t]*(.*)$`, "m");
  const m = re.exec(text);
  if (!m) return undefined;
  const val = m[1]!.trim().replace(/^(["'])(.*)\1$/, "$2").trim();
  return val || undefined;
}

/** Write a provider key to <configDir>/<name>.env (mode 600, atomic rename), keeping other lines. */
export function writeKey(configDir: string, name: KeyName, value: string): void {
  const spec = KEY_SPECS[name];
  const file = join(configDir, spec.file);
  const matcher = lineMatcher(spec.envVar);
  const existing = existsSync(file) ? readFileSync(file, "utf8") : "";
  const lines = existing ? existing.replace(/\r\n/g, "\n").split("\n") : [];
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const nextLine = `${spec.envVar}=${value}`;
  let replaced = false;
  const out: string[] = [];
  for (const line of lines) {
    if (matcher.test(line)) {
      if (!replaced) {
        out.push(nextLine);
        replaced = true;
      }
    } else {
      out.push(line);
    }
  }
  if (!replaced) out.push(nextLine);
  atomicWrite600(configDir, file, out.join("\n") + "\n");
}

/** Remove the key variable from <configDir>/<name>.env, keeping other lines (or deleting if empty). */
export function removeKey(configDir: string, name: KeyName): void {
  const spec = KEY_SPECS[name];
  const file = join(configDir, spec.file);
  if (!existsSync(file)) return;
  const matcher = lineMatcher(spec.envVar);
  const lines = readFileSync(file, "utf8").replace(/\r\n/g, "\n").split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const kept = lines.filter((line) => !matcher.test(line));
  if (kept.some((line) => line.trim() !== "")) {
    atomicWrite600(configDir, file, kept.join("\n") + "\n");
  } else {
    unlinkSync(file);
  }
}

/** Last four characters of a key; null if the key is 4 chars or shorter (never expose a whole key). */
export function keyLast4(key: string): string | null {
  return key.length > 4 ? key.slice(-4) : null;
}

function fingerprint(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

interface StoredCheck {
  check: KeyCheckStatus;
  checkedAt: number;
  fingerprint: string;
}

type ChecksFile = Partial<Record<KeyName, StoredCheck>>;

const CHECKS_FILE = "key-checks.json";

function readChecks(configDir: string): ChecksFile {
  const file = join(configDir, CHECKS_FILE);
  if (!existsSync(file)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as ChecksFile) : {};
  } catch {
    return {};
  }
}

export function writeKeyCheck(configDir: string, name: KeyName, key: string, check: KeyCheckStatus, checkedAt: number): void {
  const all = readChecks(configDir);
  all[name] = { check, checkedAt, fingerprint: fingerprint(key) };
  atomicWrite600(configDir, join(configDir, CHECKS_FILE), JSON.stringify(all, null, 2) + "\n");
}

export function clearKeyCheck(configDir: string, name: KeyName): void {
  const file = join(configDir, CHECKS_FILE);
  if (!existsSync(file)) return;
  const all = readChecks(configDir);
  if (!(name in all)) return;
  delete all[name];
  if (Object.keys(all).length === 0) unlinkSync(file);
  else atomicWrite600(configDir, file, JSON.stringify(all, null, 2) + "\n");
}

export function keyStatusLocal(configDir: string, name: KeyName): KeyStatusLocal {
  const key = readKey(configDir, name);
  if (!key) return { set: false, last4: null, check: null, checkedAt: null };
  const rec = readChecks(configDir)[name];
  if (rec && rec.fingerprint === fingerprint(key)) {
    return { set: true, last4: keyLast4(key), check: rec.check, checkedAt: rec.checkedAt };
  }
  return { set: true, last4: keyLast4(key), check: "unchecked", checkedAt: null };
}

export function keyStatusRemote(configDir: string, name: KeyName): KeyStatusRemote {
  return { set: readKey(configDir, name) !== undefined };
}

export function allKeysLocal(configDir: string): Record<KeyName, KeyStatusLocal> {
  return {
    runpod: keyStatusLocal(configDir, "runpod"),
    anthropic: keyStatusLocal(configDir, "anthropic"),
    deepgram: keyStatusLocal(configDir, "deepgram"),
  };
}

export function allKeysRemote(configDir: string): Record<KeyName, KeyStatusRemote> {
  return {
    runpod: keyStatusRemote(configDir, "runpod"),
    anthropic: keyStatusRemote(configDir, "anthropic"),
    deepgram: keyStatusRemote(configDir, "deepgram"),
  };
}

/** Strip any occurrence of known keys from a string before logging or returning an error. */
export function redactSecrets(text: string, keys: (string | undefined)[]): string {
  let out = text;
  for (const k of keys) {
    if (k && k.length >= 6) out = out.split(k).join("[redacted]");
  }
  return out;
}
