#!/bin/bash
# Builds LivePad.app (arm64) and LivePad-<version>-arm64.dmg from the checkout this
# script is in: shared, server, web, then the desktop app; ad-hoc signs the app
# and verifies the signature. Installs nothing anywhere.
#   desktop/scripts/build-mac.sh            install dependencies only where node_modules is missing
#   desktop/scripts/build-mac.sh --install  npm ci in every package first
# Output: desktop/out/mac-arm64/LivePad.app and desktop/out/LivePad-<version>-arm64.dmg
set -euo pipefail
desktop="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(cd "$desktop/.." && pwd)"
force=0
[ "${1:-}" = "--install" ] && force=1

deps() {
  if [ "$force" = 1 ] || [ ! -d "$1/node_modules" ]; then
    echo "== npm ci in $1"
    npm ci --prefix "$1" --no-audit --no-fund
  fi
}

deps "$repo/shared"
deps "$repo/server"
deps "$repo/web"
deps "$desktop"
# electron 45 fetches its binary on demand; get it now (a no-op when present)
node "$desktop/node_modules/electron/install.js"

echo "== server"
npm run --prefix "$repo/server" build
echo "== web"
npm run --prefix "$repo/web" build
echo "== desktop"
npm run --prefix "$desktop" build
node "$desktop/scripts/stage-server.mjs"

echo "== package"
cd "$desktop"
npx --no-install electron-builder --mac dir --arm64 --publish never
app="$desktop/out/mac-arm64/LivePad.app"
[ -d "$app" ] || { echo "no app at $app"; exit 1; }

echo "== sign (ad hoc)"
codesign --force --deep -s - "$app"
codesign --verify --deep --strict --verbose=2 "$app"

echo "== dmg"
dmg="$(node "$desktop/scripts/make-dmg.mjs")"
echo "app: $app ($(du -sh "$app" | cut -f1))"
echo "dmg: $dmg ($(du -h "$dmg" | cut -f1))"
