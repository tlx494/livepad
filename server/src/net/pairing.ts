// Pairing: the 32-byte key in ~/.config/livepad/token (chmod 600), this computer's
// LAN address, the QR code, and who may ask to pair. Routes: routes-pair.ts.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { BlockList, isIP } from "node:net";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import QRCode from "qrcode";
import { atomicWrite600 } from "../keys/store.js";
import type { Computer } from "./computer.js";

export function ensureToken(configDir: string): string {
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const path = join(configDir, "token");
  if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString("hex") + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
  return readFileSync(path, "utf8").trim();
}

export function tokenMatches(expected: string, given: string | undefined | null): boolean {
  if (!given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The key as it is now: every paired device holds it, and Unpair all devices replaces it (round 8 Z2). */
export class PairKey {
  private now: string;

  constructor(private configDir: string) {
    this.now = ensureToken(configDir);
  }

  get value(): string {
    return this.now;
  }

  matches(given: string | undefined | null): boolean {
    return tokenMatches(this.now, given);
  }

  /** A new key; the old one is worth nothing from here on. Throws, and keeps the old one, if it cannot be written. */
  renew(): string {
    const next = randomBytes(32).toString("hex");
    atomicWrite600(this.configDir, join(this.configDir, "token"), next + "\n");
    return (this.now = next);
  }
}

/** The Mac's LAN IPv4 (en0 first). */
export function lanIp(): string {
  const ifs = networkInterfaces();
  const order = ["en0", "en1", ...Object.keys(ifs)];
  for (const name of order) {
    for (const a of ifs[name] ?? []) {
      if (a.family === "IPv4" && !a.internal) return a.address;
    }
  }
  return "127.0.0.1";
}

/** This computer's Bonjour name, e.g. My-Laptop.local, so pairing survives a DHCP change. */
export function localName(): string {
  const h = hostname();
  return h.endsWith(".local") ? h : `${h.split(".")[0]}.local`;
}

/**
 * Round 5: `id` and `computer` tell the phone which computer it is, whatever its address. Round 8: `code` is good
 * once and for ten minutes (pair-code.ts); the phone trades it for the key, which is never in the picture.
 */
export function pairUrl(hostPort: string, namePort: string, code: string, computer?: Computer): string {
  const who = computer ? `&id=${computer.id}&computer=${encodeURIComponent(computer.name)}` : "";
  return `livepad://pair?host=${encodeURIComponent(hostPort)}&name=${encodeURIComponent(namePort)}&code=${code}${who}`;
}

/** The pairing code as an SVG. Read off a screen, so the lightest error correction: fewer, larger squares. */
export function pairQr(hostPort: string, namePort: string, code: string, computer?: Computer): Promise<string> {
  return QRCode.toString(pairUrl(hostPort, namePort, code, computer), { type: "svg", margin: 1, errorCorrectionLevel: "L" });
}

const plain = (address: string) => address.replace(/^::ffff:/i, "").replace(/%.*$/, "").toLowerCase();

export function isLoopbackAddress(address: string): boolean {
  return /^(127\.|::1$)/.test(plain(address));
}

/** Private, link-local and loopback addresses, and any address on a network this computer is itself on. */
export function isLocalNetwork(address: string, own = networkInterfaces()): boolean {
  const a = plain(address);
  if (isLoopbackAddress(a)) return true;
  if (/^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a) || /^(fe[89ab]|f[cd])[0-9a-f]*:/.test(a)) return true;
  const family = isIP(a);
  if (!family) return false;
  return Object.values(own).some((list) =>
    list?.some((i) => {
      if (i.internal || !i.cidr || (i.family === "IPv4") !== (family === 4)) return false;
      const net = new BlockList();
      const type = family === 4 ? "ipv4" : "ipv6";
      net.addSubnet(i.address, Number(i.cidr.split("/")[1]), type);
      return net.check(a, type);
    }),
  );
}

/**
 * True for the phone (no `Origin`) and for a page this server itself served, reached by an address or a
 * `.local` name. A web page elsewhere, or one whose own name was pointed at this computer, is refused.
 */
export function sameOrigin(host: string | undefined, origin: string | undefined): boolean {
  const name = (host ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  if (!isIP(name) && name !== "localhost" && !/^[a-z0-9-]+\.local$/.test(name)) return false;
  return !origin || origin.replace(/^https?:\/\//, "").toLowerCase() === host?.toLowerCase();
}
