// Wraps the signed LivePad.app in a compressed .dmg with an Applications link.
// Usage: node desktop/scripts/make-dmg.mjs   (after electron-builder and codesign)
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, symlinkSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = join(dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8"));
const app = join(desktop, "out", "mac-arm64", "LivePad.app");
const stage = join(desktop, "out", "dmg-stage");
const dmg = join(desktop, "out", `LivePad-${version}-arm64.dmg`);
if (!existsSync(app)) throw new Error(`no app at ${app}`);
rmSync(stage, { recursive: true, force: true });
rmSync(dmg, { force: true });
mkdirSync(stage, { recursive: true });
// ditto keeps the signature's extended attributes intact
execFileSync("ditto", [app, join(stage, "LivePad.app")]);
symlinkSync("/Applications", join(stage, "Applications"));
execFileSync("hdiutil", ["create", "-volname", "LivePad", "-srcfolder", stage, "-ov", "-format", "UDZO", "-fs", "HFS+", dmg], { stdio: "ignore" });
rmSync(stage, { recursive: true, force: true });
console.log(dmg);
