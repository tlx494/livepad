import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  clearKeyCheck,
  keyLast4,
  keyStatusLocal,
  keyStatusRemote,
  readKey,
  redactSecrets,
  removeKey,
  validateKeyInput,
  writeKey,
  writeKeyCheck,
} from "../../src/keys/store.js";
import { tempDir } from "../tmp.js";

describe("keys store", () => {
  it("writes keys atomically with mode 600 and preserves other lines", () => {
    const dir = tempDir("lp-keys-");
    const envFile = join(dir, "runpod.env");
    writeFileSync(envFile, "# my comment\nOTHER_VAR=keep-me\nRUNPOD_API_KEY=old_key_1234\nTRAILING=yes\n", { mode: 0o644 });

    writeKey(dir, "runpod", "rpa_new_secret_9876");
    expect(statSync(envFile).mode & 0o777).toBe(0o600);
    const text = readFileSync(envFile, "utf8");
    expect(text).toContain("# my comment\n");
    expect(text).toContain("OTHER_VAR=keep-me\n");
    expect(text).toContain("TRAILING=yes\n");
    expect(text).toContain("RUNPOD_API_KEY=rpa_new_secret_9876\n");
    expect(text).not.toContain("old_key_1234");
    expect(readKey(dir, "runpod")).toBe("rpa_new_secret_9876");
  });

  it("appends a new key when the file has other lines without that variable", () => {
    const dir = tempDir("lp-keys-");
    const envFile = join(dir, "anthropic.env");
    writeFileSync(envFile, "FOO=bar"); // no trailing newline
    writeKey(dir, "anthropic", "sk-ant-test-5678");
    expect(statSync(envFile).mode & 0o777).toBe(0o600);
    expect(readFileSync(envFile, "utf8")).toBe("FOO=bar\nANTHROPIC_API_KEY=sk-ant-test-5678\n");
    expect(readKey(dir, "anthropic")).toBe("sk-ant-test-5678");
  });

  it("reads export-prefixed and quoted values", () => {
    const dir = tempDir("lp-keys-");
    writeFileSync(join(dir, "deepgram.env"), 'export DEEPGRAM_API_KEY="dg_secret_abcd"\n', { mode: 0o600 });
    expect(readKey(dir, "deepgram")).toBe("dg_secret_abcd");
  });

  it("removes only the key variable and keeps other lines; removes empty files", () => {
    const dir = tempDir("lp-keys-");
    const runpodFile = join(dir, "runpod.env");
    writeFileSync(runpodFile, "KEEP=1\nRUNPOD_API_KEY=rpa_12345678\n", { mode: 0o600 });
    removeKey(dir, "runpod");
    expect(existsSync(runpodFile)).toBe(true);
    expect(statSync(runpodFile).mode & 0o777).toBe(0o600);
    expect(readFileSync(runpodFile, "utf8")).toBe("KEEP=1\n");
    expect(readKey(dir, "runpod")).toBeUndefined();

    const dgFile = join(dir, "deepgram.env");
    writeKey(dir, "deepgram", "dg_only_9999");
    removeKey(dir, "deepgram");
    expect(existsSync(dgFile)).toBe(false);
  });

  it("tracks check status by key fingerprint and marks manually changed keys as unchecked", () => {
    const dir = tempDir("lp-keys-");
    expect(keyStatusLocal(dir, "runpod")).toEqual({ set: false, last4: null, check: null, checkedAt: null });
    expect(keyStatusRemote(dir, "runpod")).toEqual({ set: false });

    writeKey(dir, "runpod", "rpa_first_1111");
    expect(keyStatusLocal(dir, "runpod")).toEqual({ set: true, last4: "1111", check: "unchecked", checkedAt: null });

    writeKeyCheck(dir, "runpod", "rpa_first_1111", "works", 123456789);
    expect(statSync(join(dir, "key-checks.json")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dir, "key-checks.json"), "utf8")).not.toContain("rpa_first_1111");
    expect(keyStatusLocal(dir, "runpod")).toEqual({ set: true, last4: "1111", check: "works", checkedAt: 123456789 });
    expect(keyStatusRemote(dir, "runpod")).toEqual({ set: true });

    // User manually edits runpod.env on disk
    writeFileSync(join(dir, "runpod.env"), "RUNPOD_API_KEY=rpa_second_2222\n");
    chmodSync(join(dir, "runpod.env"), 0o600);
    expect(keyStatusLocal(dir, "runpod")).toEqual({ set: true, last4: "2222", check: "unchecked", checkedAt: null });

    clearKeyCheck(dir, "runpod");
    removeKey(dir, "runpod");
    expect(keyStatusLocal(dir, "runpod")).toEqual({ set: false, last4: null, check: null, checkedAt: null });
  });

  it("never exposes a whole key via last4, validates input, and redacts secrets", () => {
    expect(keyLast4("abcd")).toBeNull();
    expect(keyLast4("abcde")).toBe("bcde");
    expect(validateKeyInput("  sk-ant-1234  ")).toEqual({ ok: true, key: "sk-ant-1234" });
    expect(validateKeyInput("").ok).toBe(false);
    expect(validateKeyInput("line1\nline2").ok).toBe(false);
    expect(validateKeyInput(123).ok).toBe(false);
    expect(redactSecrets("failed with rpa_super_secret_key in header", ["rpa_super_secret_key"])).toBe("failed with [redacted] in header");
  });
});
