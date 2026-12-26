# LivePad server

Node 20 or later. The server holds the sessions, serves the web page and the pairing page, and talks to the phone over a WebSocket. Protocol: `docs/protocol.md`.

## Run the server (macOS, Linux, Windows)

Build once, from the repo root:

```sh
(cd server && npm ci && npm run build)
(cd web && npm ci && npm run build)
```

Then start it:

```sh
cd server
npm start
```

On Windows PowerShell set variables with `$env:LIVEPAD_PORT = "7777"` before `npm start`; in cmd use `set LIVEPAD_PORT=7777`.

The first start writes a pairing token to the config folder and prints the pairing page address. Open that page on the computer (or press the QR button in LivePad) and scan its code from the phone, or type its six digits. The phone draws without a computer too; pairing later carries those pages over as a new session.

### Environment variables

| Variable | Default | What it does |
| --- | --- | --- |
| `LIVEPAD_PORT` | `7777` | Port for the web page, the pairing page, the WebSocket and `/mcp`. |
| `LIVEPAD_HOST` | `0.0.0.0` | Address to listen on. The phone needs the computer reachable on the LAN. |
| `LIVEPAD_DATA_DIR` | `<repo>/data` | Sessions (one folder each, `events.jsonl` op log). |
| `LIVEPAD_ANNOUNCE` | `1` | Says on the local network that this computer is here (Bonjour), so the phone finds it by name. `0` turns it off. |
| `LIVEPAD_CONFIG_DIR` | `~/.config/livepad` | Pairing token and provider keys (`anthropic.env`, `runpod.env`). Keep it out of the repo. |
| `LIVEPAD_WEB_DIST` | `<repo>/web/dist` | Built web client. |
| `LIVEPAD_STT` | `auto` | Speech-to-text: `auto` (Deepgram Nova-3 while `<config>/deepgram.env` holds a working `DEEPGRAM_API_KEY`, else the Apple sidecar), `apple` (macOS sidecar in `stt/apple`; audio stays on the computer, never Deepgram), `none`, or `stub` for tests. In `auto`, when one fails the next takes over; `speechAvailable` turns false only when the last one has failed. |
| `LIVEPAD_STT_BIN` | `<repo>/stt/apple/.build/release/livepad-stt` | Path to the built Apple sidecar. |
| `LIVEPAD_DIRECTOR` | `haiku` | Calls Claude Haiku with the key in `anthropic.env`. No key: no pictures, and every client is told (`picturesAvailable: false`). `stub` must be asked for. |
| `LIVEPAD_IMAGEGEN` | `runpod` | Uses the key in `runpod.env`, with RunPod's public image model, or your own endpoint when `gpu.json` names one (see `gpu/README.md`). Costs money. No key: no pictures. `stub` must be asked for. |
| `LIVEPAD_FIRST_LOOK` | on | `0` turns off the quick look that writes option 1 (it then goes out with the previous prompt). |
| `LIVEPAD_GLANCE_MS` | `300` | How long after the pen lifts the first look is asked for, ahead of the round. `0`: only when the round starts. |
| `LIVEPAD_CAP_SESSION_AUD`, `LIVEPAD_CAP_DAY_AUD` | `3`, `8` | Spend caps in AUD. |
| `LIVEPAD_CAFFEINATE` | on (macOS) | `0` stops the server keeping a Mac awake. Ignored elsewhere. |
| `LIVEPAD_AUDIO_AAC` | on (macOS) | `0` turns off AAC audio conversion. macOS only. |
| `LIVEPAD_DEBUG` | off | `1` adds the debug routes used by tests. |

### Speech on Linux and Windows

Speech-to-text uses Deepgram where `deepgram.env` holds a key, on any system, and Apple's on-device recogniser on a Mac with the sidecar built (`stt/apple`). With neither, the server starts with speech off. It logs one line saying so, `/healthz` reports `"speech": false`, and the session state carries `speechAvailable: false`. The phone then says that this computer has no speech-to-text and points to a typed note. Drawing, options, pages, pictures and Send to Claude all work.

## Run at login on a Mac

`bin/install-launchagent.sh` writes `~/Library/LaunchAgents/com.danielodea.livepad.plist` for the built server with the real providers. Start it with `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.danielodea.livepad.plist`; stop it with `launchctl bootout gui/$(id -u)/com.danielodea.livepad`. Logs go to `logs/` in the repo.

## Tests

```sh
npm test           # vitest (tests ask for the stubs themselves; none needs a key)
npm run typecheck  # types
npm run lint       # eslint
```
