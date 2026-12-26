# LivePad pane for Claude Code

A Claude Code plugin that shows the live LivePad page in a pane beside the chat. On terminals that draw pictures (iTerm2 3.5 and later, kitty, Ghostty, WezTerm, in fullscreen rendering) the page is a picture; anywhere else it is braille in colour. The pane also shows the options (keys 1 to 4 pick one), the last transcript line, spend and GPU state, and buttons for Send, Refine, Examine, Undo, Pen or Eraser, Previous, Next and New page. Dragging with the mouse over the page draws on it.

It talks only to the LivePad server on this computer, over its loopback local API (`/api/local/...`, header `X-LivePad-Local: 1`).

## Use

- `/livepad` opens or closes the pane; `/livepad full` asks for the whole window.
- Sessions started by the `livepad` shell function (which sets `LIVEPAD_PROJECT`) open it by themselves where the terminal is wide enough.

## Install

From a clone of this repository, for one session: `claude --plugin-dir claude-plugin`. The `livepad` shell function (`server/bin/livepad.zsh`) does that for you.

## Settings

- `serverUrl` (default `http://127.0.0.1:7777`); the `LIVEPAD_URL` environment variable overrides it.
- `fallback`: `auto` (pictures where the terminal draws them, braille elsewhere), `pixels` or `braille`.

## Development

Load it for one session with `claude --plugin-dir <this folder>`. Check it with `claude plugin validate <this folder>`, `claude plugin test <this folder>` and `test/typecheck.sh`.
