# LivePad wire protocol v1

Additions are listed under Changes at the end. `v` stays 1.

Source of truth for both clients. TypeScript types live in `shared/src/protocol.ts`; Kotlin mirrors them in `android/.../protocol/`. JSON fixtures in `shared/fixtures/*.json` must parse on both sides (each side has a test that loads every fixture).

## Transport
- WebSocket `ws://<mac-ip>:7777/ws?token=<pairing token>`.
- Text frames: JSON messages `{ "v": 1, "type": "...", ... }`.
- Binary frames: audio only (below).
- HTTP (token as query param or `Authorization: Bearer`): `GET /img/<sessionId>/<path>` serves snapshots, references and generated images. `GET /api/sessions` lists sessions (`id`, `title`, `project`, `changedAt`); `POST /api/sessions` with `{ title?, project? }` creates one. A client changes session by sending a new `hello` with that `sessionId`. `POST /api/sessions/<id>/refs` uploads a reference image.
- Pairing QR: `livepad://pair?host=<lan-ip>:7777&name=<hostname>.local:7777&code=<secret>&id=<computerId>&computer=<name>`. The secret is good once and for ten minutes; `POST /api/pair` exchanges it for the token. A client tries `host` and `name` and sends the secret only to the one that answers as LivePad. Before round 8 the picture held `token=<token>` itself; clients still read that form.

## Units
- Page coordinates: page width is 1000 units; height = 1000 / aspect. Origin top-left. Clients map to screen with their own pan/zoom.
- Time `t`: integer ms on the session clock (see `architecture.md`, Clocks).
- Colour: `#RRGGBB`. Width: page units at pressure 1.0.

## Core types
```ts
type Tool = "pen" | "highlighter";
interface Point { x: number; y: number; p: number; t: number }      // p = pressure 0..1
interface Stroke { id: string; pageId: string; tool: Tool; color: string; width: number; points: Point[] }
interface Selection { id: string; pageId: string; polygon: {x:number;y:number}[]; t0: number; t1: number }  // Examine lasso
interface Word { w: string; t0: number; t1: number; conf?: number }
interface Segment { id: string; text: string; words: Word[]; final: boolean; edited?: boolean; src?: "stt" | "typed"; t0: number; t1: number }
interface Page { id: string; aspect: number; title?: string; refImage?: string; underlay?: { optionId: string; opacity: number } }
interface Option { id: string; roundId: string; slot: number; status: "pending" | "ready" | "failed"; image?: string; prompt?: string; source: "gen" | "claude" }  // slot = position in the strip, 0-based, stable across rounds
interface Round { id: string; pageId: string; mode: "live" | "refine" | "inpaint"; t: number; options: Option[] }
interface Intent { id: string; kind: "speech+pen" | "pen-only" | "speech-only"; strokeIds: string[]; selectionId?: string; segmentIds: string[]; bbox?: [number,number,number,number]; summary?: string }
interface SessionState {
  id: string; title: string; project?: string; rev: number;
  pages: Page[]; currentPageId: string;
  strokes: Stroke[];          // live (not erased) strokes, all pages
  selections: Selection[];
  segments: Segment[];
  rounds: Round[];            // newest last; last 3 per page plus any round holding a picked option
  intents: Intent[];
  live: boolean;              // live generation on/off
  budget: { sessionAud: number; capSessionAud: number; dayAud: number; capDayAud: number; paused: boolean };
  gpu: "cold" | "warming" | "ready";
  claude?: { state: "sent" | "received" | "done"; text?: string; t: number };   // last Send and Claude's last line
}
```

## Client to server
| type | fields | effect |
|---|---|---|
| `hello` | `role: "phone"\|"web"`, `clientId`, `sessionId?`, `clientMono` | join (or create) a session; server replies `state` + `clock` |
| `ping` | `clientMono` | server replies `pong` with `clientMono`, `serverT` |
| `stroke.add` | `stroke` | |
| `stroke.erase` | `ids[]`, `images?[]` | erase whole strokes. Round 5: `images` = ids of placed pictures that go with them ("Clear page"), in one undo step; others get the erase and one `image.remove` each |
| `undo` / `redo` | `clientId` | server keeps a per-client op stack; undo of add = erase, of erase = restore |
| `page.add` | `page` (id, aspect) | |
| `page.select` | `pageId` | |
| `selection.add` | `selection` | Examine lasso finished |
| `transcript.edit` | `segmentId`, `text` | user fixed words; server aligns old and new words, keeps times, freezes edited words; page dirty |
| `transcript.add` | `segment` | round 4: a finished line the client transcribed itself; see "Round 4: lines made on the client" |
| `note.add` | `id`, `text`, `t` | typed note; server makes a final `Segment` with `src: "typed"`, `t0 = t1 = t` (when typing started) and broadcasts `transcript.final` |
| `option.pick` | `optionId`, `opacity?` | place option under strokes on current page; `optionId: null` clears |
| `option.refine` | `optionId` | high-fidelity round from that option |
| `send` | `note?` | "Send to Claude": server writes a packet, notifies the Claude bridge, resolves `livepad_wait`, sets `claude.state = "sent"` |
| `budget.extend` | `aud` | raise this session's cap by `aud` (the day cap stays hard); server replies with `budget` |
| `live.set` | `on: boolean` | |
| `mic.state` | `on: boolean`, `level?` | |

## Server to clients
| type | fields |
|---|---|
| `state` | `state: SessionState` (on join and after reconnect) |
| `clock` | `serverT` |
| `pong` | `clientMono`, `serverT` |
| `op` | `op`: any applied client message above, plus `rev`, `by: clientId` (broadcast to every client including sender; clients apply idempotently by id) |
| `transcript.partial` | `segment` (final=false; replaces the previous partial) |
| `transcript.final` | `segment` |
| `round.started` | `round` (options pending) |
| `option.ready` | `roundId`, `option` |
| `option.failed` | `roundId`, `optionId`, `reason` |
| `intents` | `intents[]` |
| `budget` | `budget` |
| `gpu` | `state: "cold"\|"warming"\|"ready"` |
| `claude` | `state: "sent"\|"received"\|"done"`, `text?`, `t` (Send was delivered, Claude picked it up, Claude said something or finished) |
| `notice` | `level: "info"\|"warn"`, `text` (e.g. "Daily cap reached, live paused") |
| `ref.pushed` | `page` (Claude pushed a reference. Clients switch to it only when the pen has been idle for 3 s; otherwise they show a chip to tap) |

## Audio (binary frames)
Header 16 bytes little-endian, then PCM:
- bytes 0-3: magic `LPA1`
- bytes 4-11: int64 session time `t` of the first sample (ms)
- bytes 12-15: uint32 sequence number
- then 16-bit signed mono PCM at 16 kHz (send ~100 ms per frame = 3200 bytes).

`t` is the capture time of the first sample (Android: from `AudioRecord.getTimestamp`, monotonic timebase, mapped through the clock offset), not the time of the read call. Frames are sent only while the mic is on; the server finds speech itself and detects lost frames from gaps in the sequence number. Speech-to-text runs on the computer whenever it is there and has it; a client sends transcript text only with `transcript.edit`, `note.add` and, for lines it made while the computer was away or had no speech-to-text, `transcript.add` and `session.import`.

## Versioning
`v` stays 1 until a breaking change. Unknown `type` values are ignored by clients and logged.

## Clarifications
- Session clock = server wall clock in epoch ms (`Date.now()` on the Mac). `clock.serverT` and every `t` use it.
- `hello` without `sessionId` joins the most recently changed session, or creates one if none exist.
- `op.op` is the full client message object, `v` included. `undo`/`redo` are never broadcast as-is: the server broadcasts the resulting `stroke.erase` (undo of add, redo of erase) or `stroke.add` with the full stroke (undo of erase, redo of add). The undo stack covers stroke add/erase only.
- Server-side idempotency: a `stroke.add`, `page.add` or `selection.add` whose id the session has already seen is dropped (not logged, not re-broadcast), so clients can resend queued ops after reconnect.
- `option.pick` applies to the current page; `opacity` defaults to 0.5.
- `mic.state` is broadcast as an op but not persisted and not part of `SessionState`.
- `Option.image` and `Page.refImage` are paths relative to the session dir; fetch with `GET /img/<sessionId>/<path>?token=...`.
- `ref.pushed` only adds the page, on the server too; a client switches with `page.select` when its pen has been idle 3 s.
- `state` messages carry `trimRounds(state)` (`shared/src/protocol.ts`): last 3 rounds per page plus any round holding a picked option.

## Fixtures
`shared/fixtures/*.json`, named by prefix:
- `c2s-<type>[-variant].json`: one client message (every client type covered).
- `s2c-<type>[-variant].json`: one server message (every server type covered).
- `state-*.json`: a bare `SessionState` (`state-full` uses every optional field).
- `audio-frame.json`: `{ t, seq, pcm: number[], hex }`; `hex` is the full binary frame (header + PCM) for codec tests.
Parsing a fixture and re-serialising it must give the same JSON (no dropped fields).

## Display rules (review)
- Options: show the newest round of the current page, laid out by `slot`. Keep a slot's previous image on screen until the new option for that slot is `ready`; a `pending` option never blanks a slot that already has a picture.
- "Clear old ink": after `option.pick`, clients offer one action that sends `stroke.erase` for the current page's strokes whose last point `t` is at or before the picked option's `Round.t`. It is one undo step.
- `gpu`: show `warming` in the strip while the first options are on their way; `cold` with live on needs no message.
- `claude`: after `send`, show `sent`; if no `received` arrives within 20 s, say Claude is not listening.
- Browser mic: offer it only when `location.hostname` is `localhost` or `127.0.0.1`.

## Changes
- 2026-12-10 (review): `Option.slot`, `Page.title`, `Segment.src`, `SessionState.gpu`, `SessionState.claude`; client messages `note.add`, `budget.extend`; server messages `gpu`, `claude`; `GET`/`POST /api/sessions`; `name` in the pairing QR; `state.rounds` trimmed; audio `t` defined as capture time; `ref.pushed` no longer forces a page switch. Each new message type and field needs a fixture (`c2s-note.add`, `c2s-budget.extend`, `s2c-gpu`, `s2c-claude`, and `state-full` using every new field).
- 2026-12-11 (round 2): see "v1.1 additions" below.
- 2026-12-14 (round 5): see "Round 5" at the end.
- Reserved, not built in v1: `stt.segment` (client to server) for recognition on the phone, should the engines on the computer fail.


## v1.1 additions (round 2, 2026-12-11)


### Types
```ts
interface Page { /* as before */ underlay?: { optionId: string; opacity: number; image?: string } }
// underlay.image: path of the picked option's image (same form as Option.image), filled in by the
// server on option.pick, so a client can draw an underlay whose round it no longer holds.

interface ServerSettings {
  options: 2 | 3 | 4;        // live options per round (default 3)
  warmOnOpen: boolean;       // warm the GPU when the phone app comes to the front with live on (default true)
  capSessionAud: number;     // default 3
  capDayAud: number;         // default 8, at most 20
  penIdleMs: number;         // 600..2500, default 1000
  secondGpu: boolean;        // allow a second worker (default false; about A$4 an hour while both are warm)
}

interface SessionState { /* as before */ gpuEtaMs?: number; settings?: ServerSettings }
// gpuEtaMs: while gpu is "warming", the server's estimate of the ms left (from past cold starts).

interface SessionSummary { id: string; title: string; project?: string; changedAt: number; createdAt: number; pageCount: number; thumb?: string }
interface NameEntry { name: string; looks?: string; image?: string }   // looks: one line on what it looks like
```

### Client to server
| type | fields | effect |
|---|---|---|
| `page.rename` | `pageId`, `title` | op. Empty title clears it |
| `page.delete` | `pageId` | op. Refused (with a `notice`) for the last page. If it was the current page the server follows with a `page.select` op for the nearest page. The page's strokes, rounds and images stay in the log and on disk |
| `session.update` | `title?`, `project?` | op. Renames the session or moves it to a project (empty `project` clears it) |
| `selection.remove` | `id` | op. Drops an Examine selection |
| `stroke.progress` | `id`, `pageId`, `tool`, `color`, `width`, `points[]` | the points added to an unfinished stroke since the last `stroke.progress` for that `id`; at most 20 a second. Not logged, no `rev`. Relayed to the session's other clients |
| `presence` | `active: boolean` | the client came to the front (`true`) or went to the background (`false`). Not logged, not relayed. The server may warm the GPU on `true` |

Changed meaning:
- `option.pick` with the `optionId` that is already under the page and a different `opacity` only changes the opacity; it does not mark the page dirty. To clear an underlay send `optionId: null`.
- `transcript.edit` with empty `text` removes the segment from use: it is kept as `text: ""`, `words: []`, `edited: true`; clients hide it and generation ignores it.
- `hello` with a `sessionId` the server does not know joins the most recently changed session (it used to create a new one) and the server sends a `notice`.
- `undo` / `redo` still cover stroke add and erase only.

### Server to clients
| type | fields |
|---|---|
| `stroke.progress` | as sent, plus `by: clientId`. A client draws it as ink in progress, replaces it when the `stroke.add` op with the same `id` arrives, and drops it after 5 s without an update |
| `settings` | `settings: ServerSettings` (sent to every client when a setting changes; also in `state.settings`) |
| `gpu` | gains `etaMs?` |
| `op` | now also carries `page.rename`, `page.delete`, `session.update`, `selection.remove` |

### HTTP (token as before)
| Route | Result |
|---|---|
| `GET /api/sessions` | `SessionSummary[]`, newest first. `thumb` is fetched like any image path |
| `PATCH /api/sessions/<id>` `{ title?, project? }` | same as `session.update`; joined clients get the op |
| `DELETE /api/sessions/<id>` | moves the session to `data/.trash/<id>`; 409 while a client is joined to it. The server empties trash older than 7 days on start |
| `GET /api/sessions/<id>/rounds?pageId=<id>&limit=<n>&before=<t>` | `{ rounds: Round[] }`, newest first, every mode, only options that are `ready`. The whole history of a page, for the history view |
| `GET /api/sessions/<id>/pages/<pageId>/thumb.jpg` | the page as drawn (image, ink), 320 px long side |
| `GET /api/sessions/<id>/pages/<pageId>/export.png?layers=all\|ink\|image&long=<px>` | the page at up to 4096 px (default 2048). `ink` has a transparent background; `image` is the reference or underlay at full strength without ink |
| `GET /api/settings`, `PUT /api/settings` (partial `ServerSettings`) | the settings after the change; out-of-range values are clamped |
| `GET /api/projects/<project>/names`, `PUT` `{ names: NameEntry[] }` | the project's names |
| `POST /api/projects/<project>/names/<name>/image` (image bytes), `GET` the same path; `DELETE` it to remove the picture and keep the name (round 3 Z) | a reference picture for a name |

### Fixtures to add
`c2s-page.rename`, `c2s-page.delete`, `c2s-session.update`, `c2s-selection.remove`, `c2s-stroke.progress`, `c2s-presence`, `s2c-stroke.progress`, `s2c-settings`, `s2c-gpu-eta`, `s2c-op-page.delete`, `s2c-op-session.update`, `s2c-op-option.pick` (with `image`), and `state-full` using `underlay.image`, `gpuEtaMs` and `settings`.

### Display rules
- History: a client may pick any option from `GET .../rounds`; it sends the ordinary `option.pick` and draws the underlay from `underlay.image`.
- `gpu: warming` with `etaMs`: show the time left as a level, counting down locally.
- `presence`: the phone app sends `true` when it comes to the front and `false` when it leaves; the web client sends `true` when its tab becomes visible.

### Clarifications (round 2, 2026-12-11)
Settled while building; the names above did not change.
- **`option.pick` op carries `image`.** The server adds `image` (the option's image path, looked up in the session's full round history) to the `option.pick` it broadcasts, so every client can fill `underlay.image` without holding the round. A client never needs to send `image`; if it does, the server overwrites it. Reducers: same `optionId` as the current underlay = change `opacity` only (keep `image`); otherwise `image` comes from the op, else from the client's own rounds.
- **`page.delete` in reducers.** Clients apply it themselves too: remove the page, its strokes and its selections; if it was the current page, move to the page now at the deleted index, else the last page (`nearestPage` in `shared/src/reduce.ts`). The server's `page.select` follow-up then changes nothing. A reducer never removes the last page. Rounds of a deleted page stay in the server's history; `trimRounds` leaves them out of `state`. The refusal `notice` goes to the sender only.
- **`session.update`**: a blank `title` is ignored (a session always has a name); `project: ""` clears the project. The server also writes title and project to `session.json`, so the gallery list shows them without replaying the log.
- **`transcript.edit`**: whitespace-only `text` counts as empty.
- **`stroke.progress`**: a message with more than 2,000 points (`STROKE_PROGRESS_MAX_POINTS`) fails validation and is dropped whole. The server relays at most 20 a second per client (`STROKE_PROGRESS_MAX_RATE`, sliding one-second window) and drops the rest; drawing clients should still send at most 20 a second. The relayed message keeps `v` and `type` and adds `by`; it is sent to the other clients of the session, not back to the sender.
- **`gpu`**: `etaMs` only means something with `state: "warming"`. Reducers set `state.gpuEtaMs` from it and delete `gpuEtaMs` on any `gpu` message without it or with another state.
- **`ServerSettings` limits** (`SETTINGS_LIMITS` in `shared/src/protocol.ts`): `options` 2..4 (rounded), `capSessionAud` 0..20, `capDayAud` 0..20, `penIdleMs` 600..2500. `PUT /api/settings` clamps, ignores unknown keys and wrong types, and answers the full settings. On the wire (`settings` message, `state.settings`) a value outside these limits is invalid. Defaults: `DEFAULT_SETTINGS` (options from `config.optionsPerRound.live`, caps from `config.caps`, pen idle from `config.scheduler.penIdleMs`). Stored in `<dataDir>/settings.json`.
- **`hello` with an unknown `sessionId`**: the `notice` (level `info`) goes to that client only, after `state` and `clock`.
- **`SessionSummary.thumb`** is a session-relative image path, `thumbs/<pageId>-<rev>.jpg`, fetched with `GET /img/<sessionId>/<thumb>` like any image (the page shown is the session's current page; `rev` is the session `rev` of that page's last change, so the path changes when the page does and can be cached for ever). `/img/` renders a missing thumb on demand.
- **HTTP details**: `PATCH /api/sessions/<id>` answers the updated `SessionSummary`. `DELETE` answers `{ "ok": true }`, 404 for an unknown id, 409 with a text body while a client is joined. `GET .../rounds`: `limit` default 50, at most 200; `before` is exclusive (`Round.t < before`); rounds with no `ready` option are left out; a deleted page's rounds are still returned. `export.png`: `long` is clamped to 64..4096; `layers` defaults to `all`; an unknown page is 404.
- **Session events** (server only; no wire change): after a `hello` the hub calls `session.emit("client.join", role)`; on `presence` it calls `session.emit("presence", clientId, role, active)` and does nothing else.

## Round 2 (P) additions: draw without pairing, any computer (2026-12-11)

`v` stays 1: one new client message type and one optional field.

### `session.import` (client to server, sent instead of `hello`)
A client that drew before it was paired (the phone in local mode) carries its pages to the computer.
```ts
interface ImportedSession {
  id: string;            // made by the client: /^ses_[a-z0-9]{6,32}$/ (IMPORT_SESSION_ID)
  title?: string; project?: string;
  pages: Page[];         // at least one; refImage and underlay are dropped by the server
  currentPageId: string; // one of pages
  strokes: Stroke[];     // live strokes, each on one of pages
  segments?: Segment[];  // round 4: finished transcript lines (final: true); left out when there are none
}
interface SessionImportMsg { v: 1; type: "session.import"; role: "phone" | "web"; clientId: string; clientMono: number; session: ImportedSession }
```
- **New id:** the server creates the session with that id, the given title (else "Untitled", and the director names it as usual), project and first page, then adds the other pages, the strokes and the current page.
- **Known id** (a retry, or more drawing after a lost reply): only what the session has not seen is added (pages and strokes by id). Nothing is erased, renamed or moved back.
- What is added is logged as ordinary `page.add`, `stroke.add` and `page.select` ops with `by: clientId`, so other clients of the session see them as `op`s. Imported strokes are on nobody's undo stack (the phone clears its own stack after an import).
- Then the client is joined exactly as after a `hello` with that `sessionId`: `state` (with the imported content) and `clock`.
- Invalid (bad id, no pages, `currentPageId` or a stroke's `pageId` not among the pages): ignored and logged; the client is not joined.
- Retry: the client sends it as the first message of every connection until a `state` for that id arrives. Ops made after that go through the ordinary outbox.
- Size: the whole message must fit the WebSocket limit (8 MB, about 100,000 points).

### Pictures of imported pages
`PUT /api/sessions/<id>/pages/<pageId>/ref` (image bytes, token as usual) gives an existing page its picture. The server stores it as `refs/<refId>.png` (long side at most 2048 px), keeps the page's own aspect, answers `{ page }` and broadcasts `ref.pushed` with the page. 404 for an unknown session or page.

Changed meaning: **`ref.pushed` for a page the client already has replaces that page** (shared `reduce.ts` now does what the Kotlin reducer did). A client does not switch to a page it uploaded the picture for.

### `SessionState.speechAvailable?: boolean`
`false` when the computer has no speech-to-text (any platform other than macOS today, or the Apple sidecar not built). Left out when speech works, so older clients and states are unchanged. `/healthz` also answers `speech: boolean`, `platform` and (round 3 Z) `version`, the server's version string. Clients show the mic as unavailable on `false`.

### Fixtures
`c2s-session.import.json`; `state-full.json` gains `speechAvailable: false`.

## Round 3: local API (2026-12-11)

HTTP routes for the Claude Code terminal pane (`claude-plugin/`) and any other program on the same computer. **No WebSocket message changes** (review 3, decision 22): `v` stays 1, no new types in `shared/`. Code: `server/src/net/routes-local.ts`, `live-feed.ts`, `live-ink.ts`, `server/src/render/frame.ts`.

### Guard
Every `/api/local/*` request must come from a loopback address (`127.0.0.1`, `::1`), carry a `Host` of `127.0.0.1`, `localhost` or `[::1]` (any port), carry the header `X-LivePad-Local: 1`, and carry **no** `Origin` header. Anything else is `403`. No token. A web page cannot send the header cross-origin without a preflight, and the preflight (`OPTIONS`, with an `Origin`) gets `403` too.

### Routes
| Route | Result |
|---|---|
| `GET /api/local/live?project=<name>` | Server-sent events for the focus session (below). `: connected` first, then `: ping` every 25 s. `project` is optional |
| `GET /api/local/sessions/<id>/pages/<pageId>/frame?w=&h=&format=png\|rgba&live=0\|1` | The page as every client sees it, fitted inside `w` by `h` and centred, transparent outside the page. `w`, `h` are clamped to 16..2048 (`400` when not a number). `format` defaults to `png`, `live` to `1`. `png`: `image/png`; `rgba`: `application/octet-stream`, `w*h*4` bytes, straight (not premultiplied) alpha, rows top to bottom. Headers: `X-LivePad-Rev` (the session rev), `X-LivePad-Page: x,y,w,h` (where the page sits inside the frame, whole frame pixels; page units are `x_page = (px - x) * 1000 / w`). `404` for an unknown session or page |
| `GET /api/local/sessions/<id>/pages/<pageId>/strokes` | `{ strokes: Stroke[] }`: the page's stored strokes in drawing order (erased ones gone), as in `SessionState.strokes`. Header `X-LivePad-Rev`. `404` for an unknown session or page. Added by round 3 F for the terminal pane's eraser |
| `GET /api/local/img/<sessionId>/<path>?long=<px>` | An option or reference picture (`path` under `refs/`, `gens/` or `snapshots/` of that session), scaled down to `long` on its long side (default 512, 16..2048, never enlarged), PNG. `404` for anything else |
| `POST /api/local/sessions/<id>/ops` `{ clientId, msgs }` | Each entry of `msgs` is validated with `parseClientMessage` and handled exactly as if a joined `web` socket client with that `clientId` had sent it (`Hub.applyAs`): same undo stack (`undo`/`redo` act on that `clientId`'s strokes), same relaying (`stroke.progress` goes to every socket client of the session with `by: clientId`, at most 20 a second per `clientId`), same live loop. `hello`, `session.import` and `ping` only make sense on a socket and are skipped. Answers `{ applied, skipped, rev }`: `skipped` counts invalid and socket-only messages. `clientId` must match `/^[A-Za-z0-9_.:-]{1,64}$/`; at most 1000 messages and 8 MB per request; `400` otherwise, `404` for an unknown session |

Picture paths in `status.options[].image` are session-relative (`gens/...`): fetch them with the `img` route.

### Focus session
The project's session with the latest client activity; if the project has no session (or no `project` is given), the latest of any project. Activity is a socket client joining the session, sending any message, or drawing (`stroke.progress`), and anything posted to the ops route. A session nobody has touched since the server started ranks below every touched one, newest change first. Same project matching as the Send event (`/api/claude/events`).

### Events on `/api/local/live`
```
event: focus   data: { sessionId, title, project?, pageId, pageIndex, pageCount, pageIds, aspect }
event: frame   data: { sessionId, pageId, rev, live }
event: status  data: { gpu, gpuEtaMs?, budget, transcript: { text, final }, options: [{ slot, id, image?, state, picked }], clients: { phone, web }, speechAvailable, sent? }
```
- `focus.pageIds`: the session's page ids in order (round 3 F), so a client can select the previous or next page with `page.select`.
- `focus` and `status` on connect and whenever they change (a page added, deleted or selected, a rename, another session taking focus). With no session at all, `focus` is `{ sessionId: null }` and nothing else is sent.
- `frame`: the focus page's pixels changed; fetch the frame route. `rev` is the session rev (the same as `X-LivePad-Rev`); `live: true` means only ink in progress changed (`rev` unchanged). One is also sent on connect and after every focus change, so a client can draw from `frame` alone. At most 30 a second per connection; a burst ends with one trailing `frame`, and a stored change wins over a live one inside the same 34 ms.
- `status.transcript`: the newest partial while one is being spoken (`final: false`), else the last final segment's text. `options`: the current page's newest round, by slot; `picked` is true for the page's underlay. `clients`: socket clients joined to the session by role (the pane itself is not counted). `sent`: `SessionState.claude` (the last Send and Claude's last line) when there has been one. `gpuEtaMs` only while warming.
- Field names are as in review 3, section 3; `sent` carries the `ClaudeStatus` object (`{ state, text?, t }`).

### Ink in progress on the server
The server now keeps `stroke.progress` points per session and stroke id (still not logged): a stroke is dropped when its `stroke.add` arrives or after 5 s without an update, the rule every client follows. Frames with `live=1` draw it over the stored ink and under the selection outline.

### Look
Frames use the snapshot renderer's strokes (`render/snapshot.ts` `drawStroke`: pressure width 0.35 to 1, highlighter alpha `HIGHLIGHTER_ALPHA` from `shared/src/look.ts`, 0.4, the same as the web canvas and Android since round 3 F) and picture fit, white paper in both themes, and the web canvas's selection outline (accent `#0a7cff`, 1.5 px dashed 8/6, fill at 8 %). No page shadow and no margin: the frame is the page.

## Round 3 (C): speech cleanup (2026-12-11)

No new message type. `v` stays 1.

### Cleaned finals
- After each recognised final the server may send a second `transcript.final` with the same `segment.id`: `text` is the cleaned line (fillers, stutters, false starts and self-corrections out, misheard project names fixed), `words` stays the engine's raw word list with its times. Clients already replace a segment by id, so they show the cleaned text with no change. Clients display `text`, never words joined.
- So for an unedited segment, `text` may differ from the words joined. The words absent from `text` are what cleanup removed; the server's fusion aligns `text` back onto `words` (removed words do not bind to strokes, kept words keep their raw times).
- The cleanup may also revise the line before (a correction across a pause: "Ableton Live," then "sorry, Ableton Link"). A line left with nothing but filler comes as `text: ""`, `edited: true` (out of use, the v1.1 empty-edit rule), with its raw words kept.
- Edits win: an edited segment is never cleaned, and a cleanup that lands after an edit is dropped. `transcript.edit` on a cleaned line aligns to the cleaned words. Typed notes are never cleaned.
- Partials are unchanged (raw).

### `ServerSettings.speechCleanup?: boolean`
On (`true` or absent) cleans every final as above; `false` leaves finals raw. Default `true` (`DEFAULT_SETTINGS`), set with `PUT /api/settings`. Older clients that do not know the field ignore it.

### Fixtures
`state-full.json` settings gain `speechCleanup: false`.

## Round 4: lines made on the client (2026-12-12)
The phone has its own speech-to-text for when the computer is not paired, is away, or has none. `v` stays 1: one optional field and one new client message type.

- **`ImportedSession.segments?: Segment[]`**: the lines made before pairing, finished ones only (`final: true`; a partial makes the whole import invalid). The server adds each id the session does not have, after the strokes.
- **`transcript.add { segment }`**: one finished line made while paired (the computer offline, or without speech-to-text). Goes through the client's outbox, so it may arrive late and more than once. `segment.final` must be `true`; a blank text is ignored.

Both are **idempotent by segment id**: an id the session has is left as it is, also when its text was edited since. New lines are logged and broadcast as `transcript.final` (so a client takes its own line coming back as the receipt) and count as finished speech for the next round. **Nothing is said twice.** When the connection drops mid-phrase, the computer finishes the line it had begun with the sound it got, and the phone hears the whole phrase from its start. Whichever of the two lines reaches the session second loses the words that the first one covers in time (`server/src/session/overlap.ts`; the cut moves up to three words to meet the other line's own word, because word times can be rough). A line with nothing left is stored emptied (`text: ""`, `edited: true`), so the client's own copy disappears. The `transcript.final` that comes back may therefore carry less text than the `transcript.add` that went out. Typed notes neither cut nor are cut.

A phone that joins on a new socket while its old one still looks open ends the old one, and with it the mic run.

Segments keep the order they arrive in; `t0` and `t1` say when they were said. Client-made ids start with `segp_`. `words` may be empty (Android below 14 gives no word times): the words then spread evenly over `t0` to `t1`. Speech cleanup does not run on these lines.

Fixtures: `c2s-transcript.add.json`; `c2s-session.import.json` gains `segments`.

## Round 5 (2026-12-14): sliders, placed pictures, ink layers, pages, sync

`v` stays 1: every addition is optional or a new type. Types: `shared/src/protocol.ts`; what they mean in code: `shared/src/layers.ts`, `steer.ts`, `reduce.ts` (Kotlin: `core/Layers.kt`, `core/Steers.kt`, `core/SessionReducer.kt`). Use those helpers rather than filtering strokes yourself, so "old" and "hidden" mean the same on every side.

### Types
`Slider`, `Steer`, `PlacedImage`, `InkLayer`, `PageContent`, `OptionSteer`, `TrashItem`, `SyncList`, `SyncSession`, `SyncPush`, `SyncOp`, `SyncPushResult`. New optional fields: `Stroke.layerId`, `Page.underlay.hidden`, `PlacedImage.hidden`, `Option.steer`, `SessionState.steers` / `images` / `layers` / `picturesAvailable`, `SessionSummary.rev`, `option.pick.pageId` and `.layer`, and on server messages `state.computerId` / `computerName` and `op.t`.

### Client to server (every one is an op: logged, given a `rev`, broadcast)
| type | fields | effect |
|---|---|---|
| `steer.set` | `pageId` and exactly one of `change: number`, `slider: {id, value}` (whole numbers 0 to 100) | a handle was let go. A round follows |
| `steer.lock` | `pageId`, `id` (slider id or `"change"`), `locked` | no round |
| `steer.reset` | `pageId`, `id` | back to `read` (or `auto`), `touched: false`. A round follows |
| `steer.use` | `pageId`, `menuId`, `replace?` | a slider from the menu comes into the row at 50; the replaced one goes to the menu. Ignored when the row has 5 and there is no `replace`, or the replaced one is locked |
| `steer.remove` | `pageId`, `id` | out of the row, first in the menu. Ignored for a locked slider |
| `steer.custom` | `pageId`, `id` (`sl_...`, made by the client), `text` | changes nothing by itself; the server answers with `steer` |
| `image.add` | `image: PlacedImage` | upload the file first. Ignored when the page or the file is not there |
| `image.update` | `id` and any of `x,y,w,h,rot,z` | |
| `image.remove` | `id` | |
| `layer.show` | `pageId`, `ids[]` (layer ids, placed picture ids, `"picture"`), `on` | a round follows only when what the AI gets changed |
| `layer.merge` | `pageId`, `id` | an old layer joins the newest one. A round follows |
| `layer.delete` | `pageId`, `id` | erases the layer's strokes, one undo step. An old layer goes with them; the newest stays, empty |
| `page.restore` | `pageId` | a deleted page is back in its old place with everything on it |
| `page.move` | `pageId`, `index` (0-based, counted with the page taken out) | |
| `page.duplicate` | `pageId`, `newId` (`pg_...`, made by the client) | a copy right after it |

`option.more` (no fields) is "One more", and like `option.refine` it is no op: the server adds one option to the newest round of the open page, up to 8. It comes as `round.started` with the **same round id** and one pending option more, then `option.ready`; the others stay as they are. Nothing happens while the round has no finished option.

Filled in by the server in the broadcast op, never needed from a client: `option.pick.image` and `.layer`, `page.restore.content`, `page.duplicate.content`. A reducer that gets the last two without `content` waits for the broadcast. `layer.restore { layer, ids }` is made by the server only (undo of a merge or a delete) and is ignored when a client sends it.

`undo` and `redo` cover strokes, `image.add` / `update` / `remove` and `layer.show` / `merge` / `delete`. They are broadcast as the ops that do it.

Changed meaning:
- `option.pick` without `opacity` means 1 (it was 0.5). `pageId` says which page; without it, the current one.
- `page.delete` of the only page is no longer refused: the server first adds a blank page of the same shape, then deletes. `page.restore` takes that blank page away again if nothing was put on it. Reducers still never remove the last page, so a client with no computer adds the blank page itself first.

### Server to clients
| type | fields |
|---|---|
| `steer` | `steer: Steer`, the page's whole set, after any change the AI makes. A client ignores the incoming value of a handle that is being dragged |
| `session.closed` | `sessionId`, `nextId`: the open design was deleted; send a `hello` with `sessionId: nextId` |

### Ink layers
- A page starts with one layer, `n = 1`, which need not be in `SessionState.layers`. Read layers through `pageLayers` / `Layers.of`. Ids are `ly_<page id without pg_>_<n>` on every side.
- Picking another option opens a new layer; the same option again, a new strength or clearing the pick opens none. `layer.t0` is the time of the picked option's **round**: ink drawn after that round began is not in the picture, so it moves into the new layer and stays new. Ink up to `t0` is old.
- **Old ink** = every layer but the newest, while the picked picture shows. With the pick cleared or switched off nothing stands in for that ink, so none of it is old.
- **The AI gets** the visible ink that is not old (`strokesForAi`), the visible placed pictures and the picked picture unless it is hidden.
- The server puts every arriving stroke in the page's newest layer and says so in `layerId`; a client's own copy takes it from the broadcast. A stroke without `layerId` goes by the time of its last point. Drawing into a newest layer that is hidden shows it again.
- A layer nothing is left in stays in the list. Leave empty old layers out of the Layers panel.
- Where nothing moves (frames, thumbnails, exports, Reduce Motion) old ink is drawn at `OLD_INK_STILL`, 0.35; on screen it ebbs between `OLD_INK_EBB`. Export `layers=ink` draws all visible ink at full strength.
- Sessions from before round 5 get their layers from the picks in their log.

### Placed pictures
Drawn above the reference and the picked picture and below the ink, by `z` then `t`. `x`, `y` are the centre in page units, `rot` degrees clockwise about it, and the file is stretched to `w` by `h`.

### HTTP
| Route | Result |
|---|---|
| `POST /api/sessions/<id>/images` (image bytes) | `{ image, width, height }`, long side at most 2048. The name comes from the picture's content, so sending the same file again gives the same path |
| `GET /healthz`, pairing link, `state` message | gain `computerId` and `computerName` (in the link: `id` and `computer`). Since round 8 `/healthz` gives them only to a caller that used an address, `localhost` or a `.local` name, or that sent the key |
| `POST /api/sessions/<id>/duplicate` | a full copy named "<title> copy"; its `SessionSummary` |
| `DELETE /api/sessions/<id>` | `{ ok: true, nextId? }`, also while clients are joined: each gets `session.closed`. With `?baseRev=<n>&computerId=<id>` (a phone passing on a delete made while apart): `412` when the design changed after rev `n`, `409` from another computer |
| `GET /api/trash` | `TrashItem[]`, newest first; the picture is `GET /api/trash/<id>/thumb.jpg` |
| `POST /api/sessions/<id>/restore` | out of the trash; its `SessionSummary`. 404 when it is not there |
| `DELETE /api/trash/<id>` | gone for good |

### Sync
Every design has one home, known by `computerId`. A phone syncs a design only with its home.

| Route | Result |
|---|---|
| `GET /api/sync/sessions` | `SyncList`: every design with its `rev`, and what was deleted and when |
| `GET /api/sync/sessions/<id>` | `SyncSession`: the state with the picked options' rounds only, and the `files` it needs (`GET /img/<id>/<path>`) |
| `POST /api/sync/sessions/<id>` `SyncPush` | replays changes made while apart; `SyncPushResult` with the joined state |

Two changes from the plan: an op travels as `{ id, t, op }`, since erases, renames and slider moves carry no id to know them by a second time and no time to tell which is newer; and the body carries `computerId`, or a server could not refuse a design that lives elsewhere.

- **Each op once.** The server keeps the op ids it has taken, per design. Send the same push again after any failure.
- **Order for a design the computer does not have:** 1. push with `create` (an `ImportedSession`) and the ops that need no file; 2. upload the pictures (`.../images`, and `PUT .../pages/<pageId>/ref` for references); 3. push the `image.add` ops with the paths the uploads gave.
- **Not replayed:** `hello`, `session.import`, `ping`, `presence`, `stroke.progress`, `mic.state`, `undo`, `redo`, `send`, `option.refine`, `option.more`, `budget.extend`, `live.set`, `layer.restore`. Turn an undo made while apart into the op it amounts to.
- **Answers:** `200`; `409` `{ computerId }` another computer; `410` `{ id, t }` it was deleted at `t` and none of the ops is newer (they are kept with it in the trash); `404` unknown and no `create`; `400` a bad body, nothing applied.

| Both sides changed while apart | What happens |
|---|---|
| Ink, pages, placed pictures, words added | joined by id, both stay |
| Erased or removed on one side | stays gone |
| The same thing changed (title, project, page name, page order, a picture's place, a word correction, the pick, a slider, a lock, an eye) | the newer change wins, by `t` |
| Drawn on a page the other side deleted | the page comes back, with the new ink |
| Deleted on one side, changed later on the other | the design comes back |
| Changed on one side, deleted later on the other | it stays in the trash, with the changes in it |
| Which page is open | a client that is joined keeps its page; with nobody joined, the newer wins |

### Fixtures
Every new message type has one; `state-full` uses every new field. New prefixes: `sync-list`, `sync-session`, `sync-push`, `sync-result`, `trash-list`.

### Pairing
`GET /pair` is a page: on the computer the QR code, six digits and the address; in a browser elsewhere on the local network a field for the six digits. The QR code carries a one-time secret (since round 8; before, the long key), so a photograph of it is worth nothing once it was used or ten minutes have passed. A scan is still one step, and phones already paired stay paired. Nobody types the key.

| Route | Result |
|---|---|
| `POST /api/pair` `{ code, deviceName }`: `code` is the six digits or the picture's secret | `200 { token, computerId, computerName }`. `403 { error: "wrong_code" }`; `429 { error: "wait", waitS }` (also `Retry-After`): no code is looked at for `waitS` seconds, a right one included; `400 { error: "bad_request" }`: neither six digits nor a secret, costs no try |
| `GET /api/pair` (needs the key) | `{ qr, code, waitS, address, phones }` for the panel: `qr` is an SVG, `phones` the number connected now |
| `POST /api/unpair` (needs the key; this computer only, the rule of `PUT /api/keys`) | `200 { token }`: Unpair all devices, below |

- **The code:** six digits as a string (it can start with 0), ten minutes, good once. The fifth wrong try since the last right one, from anywhere, makes a new code and a wait of 30 s, doubled each time up to an hour. A right code clears it. The picture's secret is 22 characters (128 bits) with the same life; a wrong one costs no try, and the wait for digits does not stop a scan. Using either ends both.
- **Only while it is shown:** no code exists until the pair page or the panel asks for one (`GET /pair`, `GET /api/pair`), and none is taken or counted before that.
- **A link from outside:** the phone asks before it pairs from a `livepad://pair` link that another app or a web page opened. A scan inside LivePad asks nothing.
- **Who may ask:** the local network only, by address or `.local` name, and no web page of another site. Anything else gets a plain `403`.
- **Unpair all devices (round 8):** `POST /api/unpair` writes a new key to the `token` file (mode 600, in one step) and answers with it. From then on the old key gets `401` everywhere. The code shown at that moment is dropped too. Sockets of other devices, and of any client with the role `phone`, end at once. Pages open on the computer itself keep theirs and get `token { token }` (server to client), which they store and use from then on. `/mcp` and `/api/local` take no key and are not touched. A file that cannot be written is a `500`, and the old key stays. The phone stops trying by itself after two refusals and shows "Pair again"; it looks once more when the app comes to the front.
- **Announcement:** Bonjour `_livepad._tcp`, instance name = the computer's name, TXT `id` (computerId), `name`, `version`. Off with `LIVEPAD_ANNOUNCE=0`, for a server with `LIVEPAD_DEBUG=1` and for one bound to this computer only.

### Mic test
`/ws/mic-test?token=...` is a socket of its own for the Test button in Settings, so a test makes no transcript, no recording and no round. The client sends the same LPA1 audio frames as on `/ws`. The server answers `{ ready: true }` or `{ speech: false }` once, then `{ text, final }` as words come, and closes after 60 s. Nothing is kept.

## Round 7: pictures put up for review, and feedback that flows back (2026-12-22)

An AI on this computer puts pictures up, the phone opens them, and the marks and words come back as files with nothing to send. Types: `Review`, `Verdict` in `shared/src/protocol.ts`; what counts as the answer: `shared/src/review.ts` and its mirror `core/ReviewSets.kt`.

### Commands
| Command | Does |
|---|---|
| `bin/livepad-show <project> <title> <picture...>` | one new design with a page per picture (PNG, JPEG, WebP; at most 30), then tells the phone. `Name=file.png` names a picture. `--json` prints `{ set, phone: { how, via? }, stream }` |
| `bin/livepad-say <setId>.<n> [text] --seen\|--working\|--done [--picture <file>]` | puts the AI's answer under a picture (`<setId>` alone: under all of them). `--picture` adds what was built at the end of the set and tells the phone again. Text: at most 400 characters |

Both talk to the local API (guard: "Round 3: local API"): `POST /api/local/show`, `GET /api/local/show/<setId>`, `POST /api/local/review/say`.

### Following the feedback
`tail -n 0 -F <dataDir>/feedback/stream.jsonl`. The file is there from the server's start and is only ever added to, one JSON object a line. `event` says which kind; skip kinds you do not know.

A page is written down when nothing new has come on it for 4 s: no line drawn, no word heard, no answer tapped. Pages are independent, so moving to the next picture does not hold up the one before.

```json
{ "v": 1, "event": "feedback", "id": "set_ab12.2", "version": 1, "t": 1797918574000, "at": "2026-12-22T05:49:34.000Z",
  "project": "market-day", "title": "Bakery kitchen", "setId": "set_ab12", "n": 2, "of": 3, "answered": 1,
  "picture": "Noon", "source": "/abs/noon.png", "pageId": "pg_...", "sessionId": "ses_...",
  "verdict": "change", "text": "Lower the lamp", "marks": 1, "withdrawn": false, "dir": "/abs/.../v1",
  "files": { "marked": "/abs/.../marked.png", "clean": "...", "close": "...", "text": "/abs/.../packet.md" },
  "packet": "/abs/.../packet.json" }
```

| Field | Holds |
|---|---|
| `id`, `version` | the same picture keeps its `id`. A later change makes the next `version`, which holds **all** of the marks and words and replaces the ones before. Act on the highest version |
| `verdict` | `good`: leave it. `change`: build what the marks and words say. `null`: only words, read `text` |
| `withdrawn` | `true`: everything was taken back, what an earlier version asked for no longer holds |
| `answered`, `of` | pictures of the set with any feedback, and pictures in the set |
| `source` | the file the picture was made from. Absent for a page added by hand, which joins the set at its end |
| `marks` | on the line a number; in `packet.json` a list of `{ n, box, words? }`: `n` is the G number on the pictures, `box` left, top, right, bottom from 0 to 1, `words` what was said while drawing it |

`event: "phone"` (`setId`, `how`, `t`, `at`) says what the phone did with a set, whenever that is.

After a crash between the files and the page's own record the same version can be written and announced twice.

### The packet folder
`<dataDir>/feedback/<project>/<setId>/<n>/v<version>/`, complete as soon as it exists: `marked.png` (page, marks, numbered boxes), `clean.png` (same size, without them), `close.png` (the marks close up, when they cover a small part), `packet.json` (the line's fields plus `words`, the list of marks and `key`), `packet.md` (the same to read). Nothing deletes them.

The answer: the tap counts, except that marks made after "Good as is" mean change. Marks with no tap mean change. Words alone decide nothing.

### Messages
| Message | Holds |
|---|---|
| `Page.review?` | `{ setId, n, verdict?, verdictT?, saved?: { version, t }, pending?, ai?: { text, state, t } }` |
| `review.verdict` (op, client) | `{ pageId, verdict: "good"\|"change"\|null, t }`; an older tap than the one held changes nothing |
| `review` (server, logged) | `{ pageId, setId?, n?, saved?, pending?, ai? }`, merged into the page's review. `setId` with `n` takes a page with no review into the set. `pending: true` = something is newer than `saved` |
| `review.open` (server, not logged) | `{ sessionId, pageId, setId, title, count }` to every phone, in whatever design it is. Sent again to a phone that connects while the newest set (under 24 h old) has not been opened |
| `Segment.pageId?` | the page a line was said on. The server fills it in from the page that was open at the words' own times |

### What the phone does with a set
The phone alone decides (`ShowRule` in `core/ReviewSets.kt`) and says so with `POST /api/reviews/<setId>/phone { how }` (needs the key).

| The phone | What happens | `how` |
|---|---|---|
| LivePad in front, pen idle for 3 s, mic off | opens at the first picture | `opened` |
| LivePad in front, drawing or talking | a chip; opens on a tap, or after 10 s without pen and mic | `waiting`, then `opened` |
| In use, another app in front | opens over it when "Appear on top" is allowed, else a notification that shows itself | `opened` or `notice` |
| Locked or screen off, 08:00 to 23:00 | the screen lights with the number of pictures and a button; they open once it is unlocked. Never shows a picture or a title on the lock screen | `locked`, then `opened` |
| Locked or screen off, 23:00 to 08:00 | silent notification | `quiet` |
| In a call, or Do not disturb (outside LivePad) | silent notification | `quiet` |

`none`: the phone did not answer. The set comes up when LivePad next connects.

Ways to the phone, in this order: its open socket; a push; `adb` when it is plugged in (only from the `bin` commands). The push goes to the address in `<configDir>/phone-push-url`, a webhook of Home Assistant, whose app on the phone hands `com.danielodea.livepad.SHOW` to `ShowReceiver` with `set`, `session`, `page` and `count`: ids and a number, no title and no picture. With no such file there is no push.

## Round 8: `SessionState.agentConnected?: boolean` (2026-12-24)

`true` while a Claude Code session is connected to this computer's LivePad (over `/mcp`, directly or through the stdio bridge, or listening on `/api/claude/events`), so Send has somebody to go to. `false` when none is. The server always sends it; absent means a server from before this field, and a client then behaves as it did. When it changes every client gets a fresh `state` for the design it already has: keep the view and the selection, only the field is new.

A session counts while one of its requests is open and for 20 s after the last one ended (`server/src/mcp/presence.ts`; the bridge pings every 15 s). A session that ends itself (`DELETE /mcp`) is gone at once, a killed one after 20 s at most. Fixture: `state-full.json`.

## Round 8: `SessionState.ownGpu?: boolean`

`true` when the pictures come from a GPU of the owner's own: it warms up, is paid by the hour and can have a second one beside it. `false` for the public model and with no picture keys. The server always sends it, and sends a fresh `state` when a key changes the provider. A client shows the settings `warmOnOpen` and `secondGpu` and any word about a GPU only when it is `true`; absent counts as `false`. `gpu` alone cannot say this: it is `"cold"` in both cases. Fixture: `state-full.json`.

## Round 8: user-supplied API keys (2026-12-24)

Users supply their own keys for `runpod` (pictures), `anthropic` (director, mood sliders, speech cleanup), and `deepgram` (optional speech-to-text on the computer). Keys are stored in `<configDir>/<name>.env` (mode 600, atomic temp-file rename, preserving other lines). No route, log line, error or WebSocket message ever returns or prints a whole key. All `/api/keys` responses carry `Cache-Control: no-store`.

### Guard
- **Setting, testing and removing keys** (`PUT /api/keys/<name>`, `POST /api/keys/<name>/test`, `DELETE /api/keys/<name>`): this computer only — loopback remote address, server token (`?token=` or `Authorization: Bearer`), loopback `Host` (`localhost`, `127.0.0.1`, `[::1]`, blocking DNS rebinding), and either no `Origin` or an `Origin` matching that exact `Host` (`Sec-Fetch-Site: cross-site` also refused). Anything else receives `403` (or `401` when only the token is missing/wrong on an otherwise allowed local request).
- **Reading status** (`GET /api/keys`): requires the server token. From this computer (passing the local guard), returns `{ local: true, keys: { runpod, anthropic, deepgram }, picturesAvailable, speechAvailable }` where each key has `{ set, last4, check, checkedAt }`. From a paired phone on the local network (same-origin checked), returns `{ local: false, keys: { runpod: { set }, anthropic: { set }, deepgram: { set } }, picturesAvailable, speechAvailable }` and nothing more.

### Routes
| Route | Body | Result |
|---|---|---|
| `GET /api/keys` | — | `200` `KeysStatusResponse` (`last4`, `check`, `checkedAt` on loopback only) |
| `PUT /api/keys/<name>` | `{ key }` | Tests against the provider first. `200 { saved: true, result, key, picturesAvailable, speechAvailable }` when `works`, `no_credit`, or `unreachable` (stored check becomes `"unchecked"` when unreachable). `422 { saved: false, result: "refused", key, picturesAvailable, speechAvailable }` when refused (not saved). `400` on invalid key input. |
| `POST /api/keys/<name>/test` | `{}` or `{ key }` | Tests the saved key (or candidate `key` without saving). `200 { result, checkedAt, key?, picturesAvailable?, speechAvailable? }`. `404 { error: "not_set" }` when testing a missing saved key. |
| `DELETE /api/keys/<name>` | — | Removes the key variable from `<name>.env` (preserving any other lines), clears check state, rebuilds providers. `200 { removed: true, key, picturesAvailable, speechAvailable }`. |

- **`result` values:** `"works"`, `"refused"`, `"no_credit"`, `"unreachable"`. Stored `check` values add `"unchecked"` (saved while unreachable or placed on disk outside the API).
- **Live reload:** saving or removing a key cancels any running generation round and closes any running mic run cleanly, rebuilds providers without restarting the server, and sends a fresh `state` message (updating `picturesAvailable` and `speechAvailable`) to every connected client.

## Round 8: a forgotten mic
`mic.off` can carry `why: "idle"`: for `MIC_IDLE_MS` (10 minutes) the design had no words (from any mic) and no message from any client in it other than `ping`, `presence` and `mic.state`. The server sends it to the client whose sound it gets, and again each minute while that goes on. The client turns its mic off and says why, unless a pen, mouse or finger did something in its own window within those 10 minutes, which the server cannot see. A phone gets it only while Deepgram makes the words, because then its sound is paid for; its own recogniser and the Apple one are free. Without `why` the message means what it did: another mic hears the same voice.

Fixtures: `s2c-mic.off-idle`, `s2c-token`.
