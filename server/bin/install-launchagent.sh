#!/bin/bash
# Writes ~/Library/LaunchAgents/com.danielodea.livepad.plist so the built
# LivePad server (server/dist/main.js) runs at login and restarts if it dies.
# It does not load the agent. To start it:
#   launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.danielodea.livepad.plist
# To stop:
#   launchctl bootout gui/$(id -u)/com.danielodea.livepad
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
# fnm multishell paths are per-shell and vanish; use the stable default alias.
NODE_BIN="${NODE_BIN:-$HOME/.local/share/fnm/aliases/default/bin/node}"
# Real providers by default (RunPod images, Haiku director, Apple speech).
DIRECTOR="${LIVEPAD_DIRECTOR:-haiku}"
IMAGEGEN="${LIVEPAD_IMAGEGEN:-runpod}"
PLIST="$HOME/Library/LaunchAgents/com.danielodea.livepad.plist"
LOGS="$REPO/logs"

if [ ! -f "$REPO/server/dist/main.js" ]; then
  echo "Build first: (cd $REPO/server && npm ci && npm run build) and (cd $REPO/web && npm ci && npm run build)" >&2
  exit 1
fi

mkdir -p "$LOGS" "$(dirname "$PLIST")"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.danielodea.livepad</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$REPO/server/dist/main.js</string>
  </array>
  <key>WorkingDirectory</key><string>$REPO/server</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(dirname "$NODE_BIN"):/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>LIVEPAD_DIRECTOR</key><string>$DIRECTOR</string>
    <key>LIVEPAD_IMAGEGEN</key><string>$IMAGEGEN</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOGS/server.log</string>
  <key>StandardErrorPath</key><string>$LOGS/server.err.log</string>
</dict>
</plist>
PLIST
plutil -lint "$PLIST"
echo "Wrote $PLIST (not loaded)."
