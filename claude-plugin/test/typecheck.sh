#!/bin/zsh
# Type-checks the plugin against the plugin API declarations of the Claude Code
# build on this Mac (written by the plugin-authoring skill), laid where the
# engine lays them for a hot-reloaded plugin (.claude-plugin/types, git-ignored).
set -eu
here=${0:A:h}
plugin=${here:h}
decl=$(ls -t /private/tmp/claude-*/bundled-skills/*/*/plugin-authoring/types/claude-code.d.ts 2>/dev/null | head -1)
if [[ -z "$decl" ]]; then
  echo "No plugin API declarations found: load the plugin-authoring skill once to write them." >&2
  exit 2
fi
mkdir -p "$plugin/.claude-plugin/types/claude-code"
cp "$decl" "$plugin/.claude-plugin/types/claude-code/index.d.ts"
print -r -- '*' > "$plugin/.claude-plugin/types/.gitignore"
exec npx -y -p typescript@5.9 tsc -p "$plugin/tsconfig.json"
