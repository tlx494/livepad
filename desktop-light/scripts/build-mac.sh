#!/bin/bash
# The Mac app (Apple silicon), signed ad hoc, into out/mac/.
#   scripts/build-mac.sh                 out/mac/LivePad.app and LivePad.dmg, no server inside
#   scripts/build-mac.sh --with-server   out/mac-server/..., with the server pack (run stage-server.mjs first)
#   ... --e2e                            out/mac-e2e or out/mac-server-e2e: with the test control channel, no .dmg
#   ... --developer-id                   signed as the download is (sign-mac.sh) instead of ad hoc
# The download itself: scripts/release-mac.sh.
# Nothing is installed and no window opens: the .dmg is made with hdiutil, not
# with Tauri's dmg target, which drives Finder.
set -euo pipefail
light="$(cd "$(dirname "$0")/.." && pwd)"
server="" e2e="" id=""
for a in "$@"; do
  case "$a" in
    --with-server) server="-server" ;;
    --e2e) e2e="-e2e" ;;
    --developer-id) id=1 ;;
    *) echo "unknown option $a" >&2; exit 2 ;;
  esac
done
out="$light/out/mac$server$e2e"
cd "$light"
# the program remembers where its source lay: not in whose home folder
export RUSTFLAGS="--remap-path-prefix=$HOME/.cargo=/cargo --remap-path-prefix=$HOME/.rustup=/rustup --remap-path-prefix=$(cd .. && pwd)=/livepad"
npm run --silent build

args=(build --bundles app --ci)
[ -n "$e2e" ] && args+=(--features e2e)
if [ -n "$server" ]; then
  [ -f out/pack/server/dist/launch.mjs ] || { echo "no server pack: node scripts/stage-server.mjs first" >&2; exit 1; }
  args+=(--config '{"bundle":{"resources":{"../out/pack/":"pack/"}}}')
fi
npx --no-install tauri "${args[@]}"

empty() { node -e 'const fs=require("node:fs");fs.rmSync(process.argv[1],{recursive:true,force:true});fs.mkdirSync(process.argv[1],{recursive:true})' "$1"; }
empty "$out"
ditto "src-tauri/target/release/bundle/macos/LivePad.app" "$out/LivePad.app"
if [ -n "$e2e" ]; then
  # a test app must never take the keyboard: without this, macOS starts a bundle
  # as a regular app and only then hears otherwise from it
  plutil -insert LSBackgroundOnly -bool true "$out/LivePad.app/Contents/Info.plist"
  [ -n "$id" ] || codesign --force --deep --sign - "$out/LivePad.app"
fi
[ -z "$id" ] || "$light/scripts/sign-mac.sh" "$out/LivePad.app"
codesign --verify --deep --strict "$out/LivePad.app"
echo "signature is clean"
[ -n "$e2e" ] || "$light/scripts/make-dmg.sh" "$out"
du -sk "$out"/* | awk '{printf "%.1f MB  %s\n", $1/1024, $2}'
