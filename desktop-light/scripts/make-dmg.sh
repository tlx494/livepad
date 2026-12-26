#!/bin/bash
# <folder>/LivePad.app -> <folder>/LivePad.dmg, with a link to Applications beside it.
set -euo pipefail
out="$(cd "$1" && pwd)"
stage="$(mktemp -d)"
ditto "$out/LivePad.app" "$stage/LivePad.app"
ln -s /Applications "$stage/Applications"
hdiutil create -quiet -volname LivePad -srcfolder "$stage" -fs HFS+ -format ULMO -ov "$out/LivePad.dmg"
node -e 'require("node:fs").rmSync(process.argv[1],{recursive:true,force:true})' "$stage"
