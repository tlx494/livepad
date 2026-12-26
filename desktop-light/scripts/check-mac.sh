#!/bin/bash
# Looks at a finished disk image the way a stranger's Mac does: a copy marked as
# downloaded, opened, the app copied out, the signatures, Gatekeeper, the ticket,
# and the server inside started on its own with empty folders. No window opens.
#   scripts/check-mac.sh <image.dmg> [--not-notarised] [--port 7813]
set -euo pipefail
dmg="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
shift
notarised=1 port=7813
while [ $# -gt 0 ]; do
  case "$1" in
    --not-notarised) notarised="" ;;
    --port) port="$2"; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
tmp="$(mktemp -d)"
server=""
finish() {
  [ -z "$server" ] || kill "$server" 2>/dev/null || true
  hdiutil detach -quiet "$tmp/image" 2>/dev/null || true
  node -e 'require("node:fs").rmSync(process.argv[1],{recursive:true,force:true})' "$tmp"
}
trap finish EXIT
say() { echo "ok   $*"; }
bad() { echo "BAD  $*" >&2; exit 1; }

cp "$dmg" "$tmp/LivePad.dmg"
# without a ticket the mark would only make macOS ask on the screen
[ -z "$notarised" ] || xattr -w com.apple.quarantine "0083;$(printf %x "$(date +%s)");Safari;" "$tmp/LivePad.dmg"
mkdir "$tmp/image"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$tmp/image" "$tmp/LivePad.dmg"
[ -L "$tmp/image/Applications" ] || bad "no link to Applications beside the app"
ditto "$tmp/image/LivePad.app" "$tmp/LivePad.app"
app="$tmp/LivePad.app"
say "opens, and the app copies out"

codesign --verify --deep --strict "$app"
count=0
while IFS= read -r -d '' f; do
  file -b "$f" | grep -q '^Mach-O' || continue
  about="$(codesign -dvv "$f" 2>&1)"
  grep -q "Authority=Developer ID Application" <<<"$about" || bad "$f is not signed with Developer ID"
  grep -q "flags=.*runtime" <<<"$about" || bad "$f has no hardened runtime"
  grep -q "Timestamp=" <<<"$about" || bad "$f has no timestamp"
  count=$((count + 1))
done < <(find "$app/Contents" -type f -print0)
say "$count programs and libraries: Developer ID, hardened runtime, timestamp"
for f in "$app" "$app/Contents/Resources/pack/server/node"; do
  echo "     $(basename "$f"): $(codesign -d --entitlements - --xml "$f" 2>/dev/null | grep -oE '<key>[^<]*' | sed 's/<key>//' | tr '\n' ' ')"
done
plist() { /usr/libexec/PlistBuddy -c "Print :$1" "$app/Contents/Info.plist"; }
[ "$(plist CFBundleIdentifier)" = com.danielodea.livepad ] || bad "bundle id $(plist CFBundleIdentifier)"
! plutil -extract LSBackgroundOnly raw "$app/Contents/Info.plist" >/dev/null 2>&1 || bad "this is a test build"
! grep -qa LIVEPAD_TEST_CONTROL "$app/Contents/MacOS/LivePad" || [ "$(grep -ca 'X-LivePad-Test' "$app/Contents/MacOS/LivePad")" = 0 ] || bad "the test door is in it"
say "$(plist CFBundleIdentifier) $(plist CFBundleShortVersionString), $(lipo -archs "$app/Contents/MacOS/LivePad"), macOS $(plist LSMinimumSystemVersion) or later"

if [ -n "$notarised" ]; then
  xcrun stapler validate -q "$tmp/LivePad.dmg" && xcrun stapler validate -q "$app" || bad "no ticket stapled"
  say "the ticket is stapled to the image and to the app"
  spctl --assess --type open --context context:primary-signature -vv "$tmp/LivePad.dmg" 2>&1 | sed 's/^/     /'
  xattr -w com.apple.quarantine "0083;$(printf %x "$(date +%s)");Safari;" "$app"
  verdict="$(spctl --assess --type execute -vv "$app" 2>&1)" || bad "Gatekeeper refuses it: $verdict"
  grep -q "source=Notarized Developer ID" <<<"$verdict" || bad "$verdict"
  say "Gatekeeper: $(tr '\n' ' ' <<<"${verdict//$tmp\//}")"
fi

# the exact server a stranger gets, under its own signature
node "$(dirname "$0")/try-pack.mjs" "$app/Contents/Resources/pack" "$port"
