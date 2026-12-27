# LivePad

Draw on your phone and talk while you draw, and pictures come as you go. Tap one and it slides under your drawing, so you can keep drawing on top of it.

There's no Generate button. When the pen lifts, LivePad starts three pictures, and each takes 5 to 11 seconds. LivePad matches your words to your lines by when they happened, so you can say "make this longer" and it knows which line you mean.

It can also send a page to Claude Code: your marks, numbered, with what you said about each one.

Downloads for Mac, Windows and Android, with pictures and a pad to try: [danielodea.com/livepad](https://danielodea.com/livepad/). It's free. I made it for myself. To build it yourself, read on.

## What you need

- A computer with Node 20 or later. It runs the server and does the work.
- An Android phone (Android 10 or later), or just the browser on the computer.
- Your own API keys. LivePad asks for them on its Keys screen.

| Key | What for | About what it costs |
| --- | --- | --- |
| [RunPod](https://console.runpod.io/) | makes the pictures | A$0.03 for three pictures |
| [Anthropic](https://platform.claude.com/) | reads the page and your words | A$0.10 for 100 rounds |
| [Deepgram](https://console.deepgram.com/) | turns speech into words (optional) | A$0.56 an hour of talk |

Prices were read on 24 December 2026. The server stops at A$3 a session and A$8 a day unless you change that.

## Start it

```sh
npm ci --prefix shared
npm ci --prefix server && npm run --prefix server build
npm ci --prefix web && npm run --prefix web build
npm start --prefix server
```

Open http://localhost:7777/pair on that computer. `server/README.md` has the settings.

The Android app, with a JDK 17 and the Android SDK:

```sh
cd android && ./gradlew assembleDebug
```

Install `app/build/outputs/apk/debug/app-debug.apk`, then scan the code on the pairing page.

## What leaves your computer

Your drawing and your words go to Anthropic and RunPod to make the pictures. While the microphone is on, the sound goes to Deepgram if you gave it a key. Drawings, recordings and keys are kept in folders on your computer. I don't get any of it.

The server listens on your local network, and a phone has to be paired before it can connect. Don't put it on the open internet.

## What's in here

| Folder | What it is |
| --- | --- |
| `server/` | the server: pages, speech, pictures, Claude Code |
| `web/` | the page in the browser |
| `android/` | the phone app, in Kotlin |
| `desktop-light/` | the Mac and Windows app, on Tauri |
| `desktop/` | an older one on Electron, which still holds words the new one uses |
| `claude-plugin/` | a pane in Claude Code that shows the page |
| `gpu/` | your own image worker on RunPod, if you'd rather not use the public one |
| `stt/` | speech on a Mac without Deepgram |
| `shared/` | the messages they all speak, with examples |
| `docs/` | how it works, and the protocol |

Some comments point to notes that aren't in this copy.

## Tests

```sh
npm test --prefix shared
npm test --prefix server
npm test --prefix web
(cd android && ./gradlew testDebugUnitTest)
```

None of them needs a key.

## Licence

MIT, see `LICENSE`. The typeface is Figtree and the icons are Material Symbols; their licences are in `web/public/fonts` and `android/licences`.
