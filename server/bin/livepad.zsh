# LivePad launcher for Claude Code. Source this file from ~/.zshrc:
#   source <this repo>/server/bin/livepad.zsh
#
# Usage, from the project directory you want Claude to work in:
#   livepad              project = this directory's name (e.g. market-day)
#   livepad website      project named explicitly
#   livepad website --model sonnet   extra arguments go to claude
#
# Starts an interactive Claude Code session with the LivePad MCP bridge
# loaded for this session only (never registered at user scope) and its
# channel enabled, so tapping Send on the phone reaches this session.
# LivePad's own tools are pre-approved so the receipt never waits on a prompt.
# The LivePad pane plugin (claude-plugin/ in this repo) is loaded
# for this session with --plugin-dir: the drawing shows live in a pane beside
# the prompt (/livepad opens and closes it). Set LIVEPAD_NO_PANE=1 to leave it
# out; it is also left out when the plugin folder is missing.
# If the LivePad server is not running, it starts it in the background
# (log: logs/server.log in this repo).

# this repo, from where this file is
typeset -g LIVEPAD_ROOT="${${(%):-%x}:A:h:h:h}"

livepad() {
  local project="${1:-${PWD:t}}"
  (( $# )) && shift
  local root=$LIVEPAD_ROOT
  if [[ ! -f $root/server/dist/mcp-stdio.js ]]; then
    print -u2 "livepad: $root/server/dist/mcp-stdio.js is missing; build it: (cd $root/server && npm run build)"
    return 1
  fi
  if ! curl -fsS -m 2 -o /dev/null http://127.0.0.1:7777/healthz; then
    print -u2 "livepad: server not running; starting it (log: $root/logs/server.log)"
    mkdir -p $root/logs
    nohup node $root/server/dist/main.js >>$root/logs/server.log 2>&1 &!
    local i
    for i in {1..20}; do
      curl -fsS -m 1 -o /dev/null http://127.0.0.1:7777/healthz && break
      sleep 0.25
    done
  fi
  local -a pane
  if [[ -z ${LIVEPAD_NO_PANE-} && -f $root/claude-plugin/.claude-plugin/plugin.json ]]; then
    pane=(--plugin-dir $root/claude-plugin)
  fi
  LIVEPAD_PROJECT="$project" claude --mcp-config "{\"mcpServers\":{\"livepad\":{\"command\":\"node\",\"args\":[\"$root/server/dist/mcp-stdio.js\"]}}}" --dangerously-load-development-channels server:livepad --allowedTools mcp__livepad "${pane[@]}" "$@"
}
