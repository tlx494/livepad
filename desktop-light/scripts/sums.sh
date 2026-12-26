#!/bin/bash
# SHA256SUMS for the finished files in a folder.   scripts/sums.sh <folder>
set -euo pipefail
cd "$1"
find . -maxdepth 1 -type f ! -name SHA256SUMS ! -name '.*' -print0 | sort -z | xargs -0 shasum -a 256 | sed 's|  \./|  |' > SHA256SUMS
cat SHA256SUMS
