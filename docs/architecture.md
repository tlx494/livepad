# LivePad architecture

How the parts fit together. Messages between them: `protocol.md`. "Round" with a number is when a part was built.

## Providers (decided)

| Job | Choice | Where it runs |
|---|---|---|
| Image generation (live, refine, inpaint) | FLUX.2 klein 4B on a RunPod serverless endpoint, scale to zero | RunPod, called by the Mac server |
| Director (reads sketch + intents, writes prompts) | Claude Haiku 5.5 (`claude-haiku-5-5`), effort low, structured JSON | Anthropic API, called by the Mac server |
| Speech-to-text | Local on the Mac, behind the server's `Stt` interface. First candidate Apple SpeechTranscriber (`en-AU`) in a small Swift sidecar; second sherpa-onnx (Parakeet) in-process. | Mac |

No new accounts beyond Deepgram for speech (round 4): no fal, no Gemini. The phone holds no key and runs no model.

## Components

```
livepad/
  shared/    protocol types (TypeScript) + JSON fixtures both clients test against
  server/    Node 20 + TypeScript. Runs on the Mac as a LaunchAgent
  web/       Vite + TypeScript web client (Mac live view; also draws)
  android/   Kotlin + Compose + androidx.ink app (the main client)
  gpu/       RunPod endpoint config and handler
  stt/       speech-to-text sidecar and benchmark
  tools/     small scripts (page screenshot, end-to-end runs)
  data/      sessions on disk (gitignored)
```

### Server (Mac)
- HTTP + WebSocket on `0.0.0.0:7777` for the phone and browsers on the LAN, gated by the pairing token.
- MCP endpoint `/mcp` (streamable HTTP) on loopback only. It takes no key, so it answers programs only: a request with an `Origin`, with a `Host` that is not this computer's own, or that a browser marks as coming from a page (`Sec-Fetch-Site`) gets 403. `/api/claude/events` has the same rule.
- Holds all keys (`~/.config/livepad/*.env`, chmod 600).
- Renders snapshots with `@napi-rs/canvas`, runs fusion, the live loop, speech-to-text and the budget guard, serves the web client.
- Runs `caffeinate -i` while a client is connected, so the Mac does not sleep mid-session.

### Android app
- androidx.ink `InProgressStrokesView` for low-latency pen ink. Pen draws, fingers pan and zoom, S Pen button held = eraser.
- Tools: pen, highlighter, eraser, Examine (lasso), colour, width, undo/redo, pages, mic, live on/off.
- Options strip: top or bottom in portrait, left or right in landscape. Tap = place under the strokes. Long-press = refine.
- Live transcript line; tap opens the full transcript to edit words or add a typed note.
- Audio: `AudioRecord` 16 kHz mono, streamed to the Mac while the mic is on (foreground service). No recognition on the phone.
- Pairing by QR from the Mac's `/pair` page, or typed host and token.
- Round 2: a gallery (sessions by project, with thumbnails; new, rename, move, delete), a pages sheet (thumbnails; add, rename, delete, clear), the history of every option made for a page, export and share as PNG, a photo or camera picture as a new page to draw over, an underlay opacity slider, a full settings screen, and the stroke shown on the Mac while it is still being drawn.

### Web client
Same protocol. Live canvas, editable transcript, options, session list by project. Draws with mouse or pen. Round 2 adds the same gallery, history, export, image import and settings as the phone, plus keyboard shortcuts, the names editor, and on the Mac view a number badge on each stroke group that matches the transcript line said with it. The browser mic works only when the page is opened on the Mac at `http://localhost:7777` (browsers refuse the microphone on plain-HTTP LAN addresses); the phone browser can draw and view but not listen.

## Clocks
Every event carries `t`, ms on the session clock (the Mac's epoch ms). Each client keeps an offset from ping round-trips (lowest-RTT sample). Pen points and audio frames are stamped on the phone from the same monotonic clock (audio from `AudioRecord.getTimestamp`, so it is capture time, not read time), which makes speech-to-stroke alignment independent of network delay. Speech-to-text word times are offsets into the audio stream; the server maps them to session time with the per-frame stamps.

## Speech-to-text
The phone (or the Mac browser) streams audio frames; the server writes them to disk and feeds the `Stt` provider, which returns partial text within about a second and final segments with word times. Partials and finals go to every client as `transcript.partial` / `transcript.final`. The raw audio stays on the Mac, so a better engine can re-transcribe old sessions.

Engine choice (round 4 V, `server/src/speech/cloud-stt.ts`): Deepgram Nova-3 (`en-AU`, streaming) on every platform while `~/.config/livepad/deepgram.env` holds a working `DEEPGRAM_API_KEY`, read at each mic run; otherwise the Apple sidecar on a Mac and nothing on Windows or Linux. Names, glossary, project name and the files in the latest packet go to Deepgram as keyterms and are replaced mid-stream when they change. A dropped line replays from the last final; after 8 s down, or a refused key, the run carries on in the computer's own engine with one notice. Every request opts out of Deepgram's model training. `LIVEPAD_STT=apple` keeps all audio on the computer. Benchmark: `tools/stt-bench/`.

Cleanup (round 3 C): after the engine's final, Claude Haiku returns the line without fillers and self-corrections ("Ableton Live, sorry, Ableton Link" becomes "Ableton Link"); a second `transcript.final` with the same id carries the cleaned text, raw words and times stay underneath, a word-by-word guard drops any answer that adds a word, and an edit always wins. Setting `speechCleanup`, on by default; about A$0.08 an hour of speech. Code in `server/src/speech/`.

Edits: `transcript.edit` sends a segment's new text; the server aligns old and new words, keeps times for unchanged words, gives replaced words the span they replaced, and freezes edited words against later recognition results. Typed notes (`note.add`) become segments stamped at the time typing started. A per-project glossary (`server/glossary/<project>.txt`: names like Reedmen or Meg Berry) is passed to the recogniser as hints and to the director.

### Names (round 2)
The image model has never heard of the person's own names, so a name alone renders as something generic. Each project keeps a list of names in `data/projects/<project>/names.json`, seeded from the glossary file (a line may now read `Name: one line on what it looks like`). An entry holds the name, an optional `looks` line and an optional reference picture. The recogniser gets the names as hints. The director gets `name = looks` and must write the look into the prompt whenever the name is used, because the name itself means nothing to the image model. When an entry has a picture and the name is in the words of this round, the picture goes to the generator as one more reference image (at most two per round). Names are edited in the web client's settings, over HTTP (`protocol.md`), and by Claude through the MCP tool `livepad_set_name` (so a Claude session that has just rendered a figure can register that render as the name's picture).

On-device recognition on the phone (ML Kit GenAI) is the fallback if no Mac engine works; it is not built in v1.

## Live loop (server)
1. Any change marks the page dirty: stroke added or erased, Examine selection, final or edited segment, typed note, option picked.
2. A round fires when dirty AND no round is in flight AND at least `minIntervalMs` (4000) since the last round started AND one of: pen idle for `penIdleMs` (1000), an utterance just ended, or the page has been dirty for `maxWaitMs` (8000) while the drawing goes on. Round 2: the interval only spaces out pen-only rounds. Words (an utterance end, a transcript edit, a typed note) fire as soon as the round before them has shown its first option, and cancel what is left of it; a spoken change followed by a correction no longer waits 4 s.
3. No queue. When a round ends and the page is still dirty, the next one starts from the latest state. A newer round cancels unfinished jobs of the older one.
4. Trivial changes (a few points, no words) are skipped.
5. A round:
   - Render the snapshot.
   - Fast option: if the page already has a brief from an earlier round, slot 0 goes to the GPU at once with that brief. Round 5: a quick look at the page (`director.look`, asked for 0.3 s after the pen lifts) writes slot 0, and the director writes the others; only new words on an unchanged page at a low amount still use the old line.
   - Director call in parallel: snapshot + intents in, page brief + one prompt per remaining slot out.
   - Remaining slots go to the GPU as the director returns. Each option is sent to clients as it finishes. Round 2: the director's reply is read as a stream and each slot is sent off as soon as its prompt is complete, and the remaining slots travel as one batched job (one job, a list of prompts) when the worker's memory allows, so one worker no longer runs three jobs in a row.
6. Slots are stable. Each slot keeps its seed and its line of interpretation across rounds on a page, so the strip updates in place instead of reshuffling. Slot 0 is the most literal reading; the others each vary one thing. After an option is picked, every slot becomes a small variation on that direction.
7. The 10-second interval in the first plan existed to limit per-image cost. RunPod bills for the time the worker is warm, not per image, so more rounds cost nothing extra; the interval is now 4 s and remains a setting.

### What the generator sees
| Page state | Image input | Strokes counted as new |
|---|---|---|
| Blank page with strokes | strokes on white | all |
| Reference image pushed by Claude (a render, a screenshot) | reference + strokes, and the clean reference | all on that page |
| Option picked as underlay | underlay + strokes drawn after that option's round | only those |

Strokes older than the picked option's round are already in the picture, so they are left out of the next generation and of the director's "what changed". They stay visible until they are erased; clients offer "Clear old ink" (one undoable erase) after a pick.

### Modes
- `live`: N low-fidelity options (default 3, about 768 px).
- `refine`: long-press an option; one higher-fidelity render of it.
- `inpaint`: fires by itself when the newest intent has an Examine selection plus words and the page has an underlay or reference image. The lasso is the mask; the server pastes the result back so pixels outside the mask are unchanged. With no image on the page, a selection only scopes the intent of a live round.

### GPU warm-up
The endpoint scales to zero, so the first job after a pause is a cold start (35 to 49 s measured; 4 s when RunPod still holds the FlashBoot snapshot). The endpoint's idle timeout is 300 s, so thinking pauses do not cool it. Clients show `gpu: cold | warming | ready` in the strip.

Round 2: the server warms the worker when the phone app comes to the front with live on (`hello` from a phone, or `presence { active: true }`), not on the first stroke, so most of the cold start passes while a page is opened and the pen picked up. A warm-up that no round follows costs about A$0.20 (the cold start plus the 300 s idle tail at A$2.03 an hour), so these speculative warm-ups are capped at 5 a day; after that the server waits for the first input as before. The setting is `warmOnOpen`. While warming, the server sends `etaMs`, the median of its recent cold starts minus the time already waited, and clients show it as a level that runs down.

### Latency budget (warm), pen lift to picture
| Step | Time |
|---|---|
| Pen idle | 1.0 s |
| Snapshot render | 0.1 s |
| Fast option on GPU, including network to RunPod and back | 1.5-2.5 s |
| First option visible | about 3-4 s (gate: median under 4 s) |
| Director (parallel with the fast option) | 1.5-2.5 s |
| Remaining options | visible by about 5-8 s (gate: under 8 s; round 2 gate: median 6.5 s or less) |
| Spoken word to partial text on the phone | gate: under 1 s |

`data/<session>/timings.jsonl` records these per round.

### Budget guard
Caps: A$3 per session, A$8 per day (config). GPU spend is counted as warm time (cold start + jobs + idle tail) times the endpoint's per-second price, accrued while the worker is warm, not per image. Director spend is counted from token usage. At a cap everything pauses and clients show it; `budget.extend` raises the session cap from the phone. Round 2: both caps are settings (`ServerSettings`, kept in `data/settings.json`), the day cap up to A$20. Backstops on the endpoint itself: max workers 1 (2 only while the `secondGpu` setting is on), execution timeout 60 s. Fixed cost when idle: the network volume, about A$3 a month.

## Fusion (speech + pen)
- Stroke groups: strokes join a group when the gap is under 1.0 s and they are near each other.
- Utterances: final segments split at pauses of 700 ms.
- An utterance pairs with groups and selections whose time span it overlaps, with speech allowed to start up to 1 s before the pen and up to 4 s after it (Oviatt: pen leads speech; speech follows within 4 s). Timing binds first; deictic words ("this", "here") bind to the group drawn nearest in time. While a lasso is active and for 4 s after, speech binds to it first.
- Output: intents `{ strokeIds, selectionId?, segmentIds, bbox, kind }`, settled after 4 s with nothing new.
- The heuristics only pair things up. The director does the reconciling: strokes give geometry (where, how big, what angle), words give content and style, words override geometry only when they state a number or size. A plain smile line plus "a big toothy grin" is an open mouth with many small teeth, as wide and as tilted as the line.

Not in v1: learning a person's own lag, dragging an utterance onto another stroke to re-bind it, per-word colour links.

## Storage
`data/<sessionId>/`: `session.json`, `events.jsonl` (append-only op log; state is a replay), `audio/`, `snapshots/`, `gens/<roundId>/`, `refs/`, `packets/<n>/`, `timings.jsonl`, `thumbs/` (round 2). Also round 2: `data/settings.json`, `data/projects/<project>/names.json` with the names' pictures, `data/gpu-stats.json` (recent cold-start times), and `data/.trash/<sessionId>/` for deleted sessions, emptied after 7 days. Sessions carry a `project` (`market-day`, `website`). Audio is converted from WAV to AAC when a session closes and deleted after 30 days (WAV is 115 MB an hour).

## Claude integration
Claude Code channels only work with a stdio MCP server that Claude Code itself spawns, and channel events are text only. So there are two pieces:

- The server's loopback HTTP MCP endpoint holds the tools.
- The stdio bridge (`server/src/mcp/stdio.ts`, built to `server/dist/mcp-stdio.js`) is a small stdio MCP server. Claude Code spawns it; it re-exposes the server's tools over its own HTTP MCP session and passes on the `notifications/claude/channel` event the server sends when Send is tapped. It connects to `/mcp?project=<LIVEPAD_PROJECT>` so the server knows which project each bridge serves.

Start a session with the `livepad` shell function (interactive only; the flag is ignored under `-p` and the Agent SDK):

```
source server/bin/livepad.zsh; livepad my-project
```

The MCP server is loaded per session this way, never registered at user scope: other Claude sessions should not carry its tools or be able to push to the phone.

Tools:
- `livepad_sessions`, `livepad_new_session`.
- `livepad_get`: the markup packet. Text plus at most 3 images, and the packet's file paths on disk.
- `livepad_push_reference { path, title?, sessionId? | project? }`: put an image file on a new page to draw over. Images go in by file path, never as base64 in a tool argument.
- `livepad_push_option { path, ... }`: add an image Claude made to the options strip.
- `livepad_say { text, done? }`: a line shown on the phone ("got it, changing the arm"), and the delivery receipt.
- `livepad_wait`: long-poll fallback for clients without channels (Codex, headless runs); progress every 30 s, capped at 20 minutes.

Send flow: Send is tapped; the server writes `data/<id>/packets/<n>/` and emits an event to bridges whose project matches the session's (all bridges if none match); clients show "sent". The channel text names the session, the note and the packet path. Claude calls `livepad_get` or `livepad_say`, which flips clients to "received". If nothing arrives within 20 s, clients say Claude is not listening; channel events to a session that did not load the bridge are dropped silently, so this receipt is the only way to know.

Packet (`packets/<n>/`): `packet.md` (project, page title, the note, transcript since the last send with times, intents), `markup.png` (reference or underlay with the new strokes and numbered groups, cropped to the marked area plus margin when the marks cover a small part of the page, up to 1568 px), `clean.png` (the same crop without strokes), `target.png` (the picked option, if any), `page.png` (whole page, by path only).

### Changing a 3D model
Claude can use the same loop on a model that is written in code: it renders a few views, pushes each as a titled page, you draw over a view and say what should change, and Send brings the marks back. It then edits the code, renders again and pushes the next version.

## Sync
The server is the authority: an append-only op log, ids make ops idempotent, erase is whole-stroke, undo is per client. One person on two devices rarely conflicts. Rules that matter:
- The current page is shared, so the Mac mirrors the phone. A page pushed by Claude does not pull the phone away mid-stroke: clients switch only when the pen has been idle for 3 s, otherwise they show a chip to tap.
- `state` carries the last 3 rounds per page plus any round holding a picked option, not the whole history.
- Clients show the newest round of the current page, by slot, and keep a slot's old image until its new one is ready.
- Strokes reach other clients on pen-up as `stroke.add`. Round 2: while the pen is down the client also sends `stroke.progress` (new points, at most 20 a second, not logged), so the Mac shows the line as it is drawn; the `stroke.add` that follows replaces it.
- Deleting a page or a session never destroys data at once: a deleted page stays in the log, a deleted session sits in the trash for 7 days.
- History: every round of a page is kept. `state` still carries only the last 3 rounds per page; the history view reads the rest over HTTP, and a pick from history is an ordinary `option.pick` (the server puts the image path in `underlay.image`).

## Text in pictures (round 2)
FLUX.2 klein cannot spell: page mockups come back with made-up words. The larger klein 9B does better but does not fit the 24 GB worker (34.7 GB; it needs a 48 GB worker or 8-bit weights, and its repository is gated). Decision: the image model draws no lettering. The director asks for text as plain grey bars in page and screen mockups and for no lettering elsewhere, unless the words were dictated; real copy is written when Claude turns the picked option into HTML. Refine stays klein 4B at higher resolution.

## Look (round 2)
The look is native: system type, system blue, a floating tool pill, light and dark following the OS, the same on Android and the web. On top of that only parts that do a job: time stamps as timecode on transcript lines, the stroke number badges, level meters for GPU warm-up and spend, and a tally colour on the option that is under the ink.

## Round 3: desktop app, overlay, terminal pane (built 2026-12-11)


```
livepad/
  desktop/         Electron shell for Mac and Windows around the web client; the overlay window
  claude-plugin/   Claude Code plugin: the LivePad pane in the terminal
```

- **One client, four hosts.** The web client gains an overlay view (`?view=overlay`) and a host seam (`web/src/host/host.ts`). The same view runs in the desktop app's borderless always-on-top window (see-through, click-through, window opacity, a still capture of what is under it), in a Document Picture-in-Picture window (Chrome and Edge on `localhost`), and in a plain popup elsewhere. Every view is its own client of the server, so pop out and pop in hand over only a session id.
- **Desktop app.** Uses the LivePad server already running on the computer, else starts the one bundled in the app, else connects to another computer by host and token. Mac build on the Mac (arm64, ad-hoc signed); Windows build and its acceptance run on a GitHub Actions Windows runner.
- **Drawing on the computer** is the web client's pointer input (mouse, trackpad, pen with pressure), at the same time as the phone, through the sync above. No protocol change.
- **Local API** (`/api/local/*`, loopback only, header `X-LivePad-Local: 1`, no token): a change stream for the focus session, the page as a PNG or raw pixels at any size (with ink in progress), pictures for the options strip, and an ops route that applies client messages as a `web` client would. It exists for the terminal pane; `protocol.md` holds the routes.
- **Terminal pane.** The plugin follows the change stream, fetches a frame at the pane's pixel size and swaps it in (`$.ui.blit`); braille where the terminal has no graphics; pointer strokes and buttons post to the ops route. Loaded per session by the `livepad` shell function with `--plugin-dir`.
- **Speech** is untouched; the app only declares the microphone and allows it for its own server's origin.

As built (round 3 reports S, W, D, T, C, F; joined by Z):
- **Local API** has two routes beyond the plan: `GET .../pages/<pageId>/strokes` (the pane's eraser) and `pageIds` in the `focus` event (Previous and Next). Frames carry `X-LivePad-Page: x,y,w,h`; any request with an `Origin` header is refused. Frames are cached per page rev and size; a warm 1000 by 750 PNG takes about 24 ms.
- **Desktop app** is Electron 45; the bundled server is `server/dist` run by Electron's Node in a utility process. The Mac app runs no speech sidecar of its own: speech needs the LaunchAgent server or the phone. Capture under the overlay takes one frame with the overlay hidden by content protection. Shortcut and tray commands reach the page as `livepadhost:capture` and `livepadhost:popout` window events.
- **Web local mode**: a browser with no token draws on a page kept in localStorage and sends it as `session.import` once paired, as the phone does.
- **One highlighter opacity**, 0.40, in `shared/src/look.ts`, read by the server's frames and snapshots, the web canvas and Android (through `shared/fixtures/look-ink.json`).

## Security
- LAN only. Pairing token: 32 random bytes in `~/.config/livepad/token` (chmod 600), shown as a QR on `/pair`, which is served to localhost only. The QR carries the Mac's IP and its `.local` name so a DHCP change does not break pairing.
- MCP, the events stream, the local API (round 3) and debug routes on loopback only. Nothing public, nothing deployed.
- Audio goes to Deepgram while its key is set up (opted out of model training, names redacted in its usage record), else it never leaves the computer. Snapshots and transcript text go to the Anthropic API and to RunPod.
