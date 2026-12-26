#!/bin/bash
# Remakes desktop/build/icon.icns, icon.ico and the tray icons, the web app's PNG
# icons and the light desktop app's copies from the SVGs in
# desktop/build/src (the Mac one is web/public/icon.svg on the 824-of-1024 grid;
# the Windows one is web/public/icon.svg full bleed). Mac only: needs sips,
# iconutil and Playwright's headless Chrome (for transparent renders).
# Usage: desktop/scripts/make-icons.sh
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
chrome="${CHROME:-$(ls -d "$HOME"/Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-mac-arm64/chrome-headless-shell | tail -1)}"
work="$(mktemp -d)"
render() { "$chrome" --headless --mute-audio --no-first-run --hide-scrollbars --user-data-dir="$work/prof" \
  --default-background-color=00000000 --window-size=1024,1024 --screenshot="$2" "file://$1" >/dev/null 2>&1; }
render "$here/build/src/icon-mac.svg" "$work/mac.png"
render "$here/build/src/icon-win.svg" "$work/win.png"
render "$here/build/src/icon-square.svg" "$work/square.png"
render "$here/build/src/tray.svg" "$work/tray.png"
mkdir -p "$work/LivePad.iconset"
for s in 16 32 128 256 512; do
  sips -z $s $s "$work/mac.png" --out "$work/LivePad.iconset/icon_${s}x${s}.png" >/dev/null
  sips -z $((s * 2)) $((s * 2)) "$work/mac.png" --out "$work/LivePad.iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$work/LivePad.iconset" -o "$here/build/icon.icns"
pngs=()
for s in 16 24 32 48 64 128 256; do
  sips -z $s $s "$work/win.png" --out "$work/win-$s.png" >/dev/null
  pngs+=("$work/win-$s.png")
done
python3 "$here/scripts/png2ico.py" "$here/build/icon.ico" "${pngs[@]}"
mkdir -p "$here/build/tray"
cp "$work/win-32.png" "$here/build/tray/tray.png"
sips -z 18 18 "$work/tray.png" --out "$here/build/tray/trayTemplate.png" >/dev/null
sips -z 36 36 "$work/tray.png" --out "$here/build/tray/trayTemplate@2x.png" >/dev/null
repo="$(cd "$here/.." && pwd)"
sips -z 180 180 "$work/square.png" --out "$repo/web/public/apple-touch-icon.png" >/dev/null
for s in 192 512; do sips -z $s $s "$work/square.png" --out "$repo/web/public/icon-$s.png" >/dev/null; done
light="$repo/desktop-light/src-tauri/icons"
cp "$here/build/icon.icns" "$here/build/icon.ico" "$here/build/tray/"*.png "$light/"
sips -z 512 512 "$work/mac.png" --out "$light/icon.png" >/dev/null
echo "icons written to $here/build, web/public and $light (scratch files in $work)"
