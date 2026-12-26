#!/bin/bash
# Signs an app from the inside out with Developer ID and the hardened runtime:
# every program and library in the server pack, then the app itself.
#   scripts/sign-mac.sh <folder>/LivePad.app
set -euo pipefail
light="$(cd "$(dirname "$0")/.." && pwd)"
app="$(cd "$1" && pwd)"
kind="Developer ID Application"
identity="$(security find-identity -v -p codesigning | sed -nE "s/.*\"($kind: .*)\"/\1/p" | head -1)"
[ -n "$identity" ] || { echo "no \"$kind\" certificate in the keychain (Xcode, Settings, Accounts, Manage Certificates)" >&2; exit 1; }
sign() { codesign --force --timestamp --options runtime --sign "$identity" "$@"; }

node="$app/Contents/Resources/pack/server/node"
# everything that is machine code, whatever its name; the app's own program is signed with the app
while IFS= read -r -d '' f; do
  file -b "$f" | grep -q '^Mach-O' || continue
  case "$f" in
    "$app/Contents/MacOS/LivePad") ;;
    "$node") sign --identifier com.danielodea.livepad.server --entitlements "$light/src-tauri/entitlements-node.plist" "$f" ;;
    *) sign "$f" ;;
  esac
done < <(find "$app/Contents" -type f -print0)
sign --entitlements "$light/src-tauri/entitlements-app.plist" "$app"
codesign --verify --deep --strict "$app"
echo "signed by $identity"
