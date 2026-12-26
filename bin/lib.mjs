// What the livepad-* commands share: talking to the server on this computer, and reaching the phone by adb.
import { execFileSync } from "node:child_process";

export const PORT = process.env.LIVEPAD_PORT ?? "7777";
const APP = "com.danielodea.livepad";

export function die(message, code = 1) {
  console.error(message);
  process.exit(code);
}

export async function call(path, body) {
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${PORT}${path}`, {
      method: body ? "POST" : "GET",
      headers: { "x-livepad-local": "1", "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    die(`LivePad is not running on port ${PORT}.`);
  }
  const text = await res.text();
  if (!res.ok) die(res.status === 404 && !text.startsWith("{") ? `${text} (${path})` : text);
  return JSON.parse(text);
}

/** Phones on adb, real ones only: an emulator belongs to whoever started it. LIVEPAD_ADB names one to use. */
export function adbPhone() {
  if (process.env.LIVEPAD_ADB) return process.env.LIVEPAD_ADB === "off" ? undefined : process.env.LIVEPAD_ADB;
  try {
    const out = execFileSync("adb", ["devices"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
    return out.split("\n").map((l) => l.split("\t")).find(([id, state]) => state === "device" && !id.startsWith("emulator-"))?.[0];
  } catch {
    return undefined; // no adb here
  }
}

/** The same call the push makes. The app decides for itself whether to open. */
export function adbShow(phone, set) {
  try {
    const out = execFileSync("adb", ["-s", phone, "shell", "am", "broadcast", "--receiver-foreground", "-a", `${APP}.SHOW`, "-n", `${APP}/.review.ShowReceiver`,
      "--es", "set", set.id, "--es", "session", set.sessionId, "--es", "page", set.at ?? set.pictures[0].pageId, "--ei", "count", String(set.pictures.length)], { encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "ignore"] });
    return out.includes("Broadcast completed");
  } catch {
    return false;
  }
}

export const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
