// LivePad wire protocol v1. Source of truth: docs/protocol.md.
// Kotlin mirror: android/app/src/main/java/.../protocol/.
// Fixtures: shared/fixtures/*.json (both sides parse every one in tests).

export const PROTOCOL_VERSION = 1 as const;
export const PAGE_WIDTH = 1000;

// ---- Core types ----

export type Tool = "pen" | "highlighter";

export interface Point {
  x: number;
  y: number;
  /** pressure 0..1 */
  p: number;
  /** session time, ms */
  t: number;
}

export interface Stroke {
  id: string;
  pageId: string;
  tool: Tool;
  color: string;
  width: number;
  points: Point[];
  /** round 5: the ink layer it is in, stamped by the server on stroke.add; absent = by time (layers.ts strokeLayerId) */
  layerId?: string;
}

/**
 * Round 5: ink drawn between two picks. The newest layer of a page has no t1. Ids are the same on every
 * side (`layerId(pageId, n)`), and a page with no entry in SessionState.layers has the one layer n = 1.
 */
export interface InkLayer {
  /** "ly_..." */
  id: string;
  pageId: string;
  /** counts from 1 on a page; numbers of merged and deleted layers are not used again */
  n: number;
  /** the picture this layer is drawn over was made from the ink up to here */
  t0: number;
  t1?: number;
  hidden?: boolean;
  /** the round whose picked option opened this layer; absent on the first */
  roundId?: string;
}

/** Round 5: a picture he put on the page: above the reference and the picked option, below the ink. */
export interface PlacedImage {
  /** "im_..." */
  id: string;
  pageId: string;
  /** session-relative path, from POST /api/sessions/<id>/images */
  image: string;
  /** centre, page units */
  x: number;
  y: number;
  w: number;
  h: number;
  /** degrees, clockwise */
  rot: number;
  /** order among the page's pictures, higher = on top */
  z: number;
  /** session time it was placed */
  t: number;
  hidden?: boolean;
}

/** Round 5: one mood slider. value: 0 = all the way to `low`, 100 = all the way to `high`. */
export interface Slider {
  /** "sl_..."; stays the same while the slider keeps its meaning */
  id: string;
  low: string;
  high: string;
  /** 0..100, integer */
  value: number;
  /** where the AI read the picture when it last looked, 0..100 */
  read: number;
  /** he moved it and has not reset it */
  touched: boolean;
  locked: boolean;
  /** he typed it */
  custom?: boolean;
}
export interface SteerMenuItem {
  id: string;
  low: string;
  high: string;
}
/** Round 5: a page's sliders. */
export interface Steer {
  pageId: string;
  /** how much to change, 0..100; auto = the AI's own latest value */
  change: { value: number; locked: boolean; auto: number };
  /** shown now, 0..STEER_MAX_SLIDERS, in order */
  sliders: Slider[];
  /** others for this picture, 0..STEER_MAX_MENU */
  menu: SteerMenuItem[];
  /** what the AI sees, at most 8 words */
  mood?: string;
  /** a reading is on its way */
  reading?: boolean;
}
export const STEER_MAX_SLIDERS = 5;
export const STEER_MAX_MENU = 8;

/** Examine lasso. */
export interface Selection {
  id: string;
  pageId: string;
  polygon: { x: number; y: number }[];
  t0: number;
  t1: number;
}

export interface Word {
  w: string;
  t0: number;
  t1: number;
  conf?: number;
}

export interface Segment {
  id: string;
  text: string;
  words: Word[];
  final: boolean;
  edited?: boolean;
  /** "typed" for note.add segments; absent or "stt" for recognised speech */
  src?: "stt" | "typed";
  /** round 7: the page that was open when it was said */
  pageId?: string;
  t0: number;
  t1: number;
}

export interface Page {
  id: string;
  aspect: number;
  title?: string;
  refImage?: string;
  underlay?: Underlay;
  /** round 7: this page is a picture put up for him to look at */
  review?: Review;
}

/** Round 7: his answer to one picture of a set. */
export type Verdict = "good" | "change";
export type ReviewAiState = "seen" | "working" | "done";

/** Round 7: one picture of a set the AI put up. "of" is the number of pages with the same setId. */
export interface Review {
  setId: string;
  /** place in the set, from 1; never changes */
  n: number;
  /** what he tapped; verdictOf (review.ts) says what counts */
  verdict?: Verdict;
  /** session time of that tap */
  verdictT?: number;
  /** the newest feedback packet the server wrote for this page */
  saved?: { version: number; t: number };
  /** something here is newer than the packet and goes out when he pauses */
  pending?: boolean;
  /** what the AI did about it */
  ai?: { text: string; state: ReviewAiState; t: number };
}

export interface Underlay {
  optionId: string;
  opacity: number;
  /** path of the picked option's image (same form as Option.image); filled in by the server on option.pick */
  image?: string;
  /** round 5: the picked picture is switched off in Layers */
  hidden?: boolean;
}

export type OptionStatus = "pending" | "ready" | "failed";

export interface Option {
  id: string;
  roundId: string;
  /** position in the strip, 0-based, stable across rounds on a page */
  slot: number;
  status: OptionStatus;
  image?: string;
  prompt?: string;
  source: "gen" | "claude";
  /** round 5: the sliders it was made with */
  steer?: OptionSteer;
}

export interface OptionSteer {
  change: number;
  sliders: { low: string; high: string; value: number }[];
}

export type RoundMode = "live" | "refine" | "inpaint";

export interface Round {
  id: string;
  pageId: string;
  mode: RoundMode;
  t: number;
  options: Option[];
}

export type IntentKind = "speech+pen" | "pen-only" | "speech-only";

export interface Intent {
  id: string;
  kind: IntentKind;
  strokeIds: string[];
  selectionId?: string;
  segmentIds: string[];
  /** [x0, y0, x1, y1] in page units */
  bbox?: [number, number, number, number];
  summary?: string;
}

export interface Budget {
  sessionAud: number;
  capSessionAud: number;
  dayAud: number;
  capDayAud: number;
  paused: boolean;
}

export type GpuState = "cold" | "warming" | "ready";
export type ClaudeState = "sent" | "received" | "done";

export interface ClaudeStatus {
  state: ClaudeState;
  /** Claude's last line */
  text?: string;
  t: number;
}

export interface SessionState {
  id: string;
  title: string;
  /** round 6: the title follows what the design shows. Left out: it does while it is only a date (titleFollows). */
  autoTitle?: boolean;
  project?: string;
  rev: number;
  pages: Page[];
  currentPageId: string;
  /** live (not erased) strokes, all pages */
  strokes: Stroke[];
  selections: Selection[];
  segments: Segment[];
  /** newest last; last 3 per page plus any round holding a picked option */
  rounds: Round[];
  intents: Intent[];
  /** live generation on/off */
  live: boolean;
  budget: Budget;
  gpu: GpuState;
  /** last Send and Claude's last line */
  claude?: ClaudeStatus;
  /** v1.1: while gpu is "warming", the server's estimate of the ms left */
  gpuEtaMs?: number;
  /** v1.1: server-wide settings */
  settings?: ServerSettings;
  /** round 2 (P): false when this computer has no speech-to-text; absent means it has */
  speechAvailable?: boolean;
  /** round 5: one per page that has one */
  steers?: Steer[];
  /** round 5: pictures placed on pages */
  images?: PlacedImage[];
  /** round 5: ink layers; a page with no entry has one (layers.ts pageLayers) */
  layers?: InkLayer[];
  /** round 5: false = this server has no image generator set up; absent = it has */
  picturesAvailable?: boolean;
  /** round 8: a Claude Code session is connected, so a Send has somebody to go to; absent = a server from before this field */
  agentConnected?: boolean;
  /** round 8: the pictures come from a GPU of the owner's own, which warms up and is paid by the hour; absent or false = no GPU words or settings */
  ownGpu?: boolean;
}

/** v1.1: global server settings (one person, one Mac). GET/PUT /api/settings, `settings` message. */
export interface ServerSettings {
  /** live options per round */
  options: 2 | 3 | 4;
  /** warm the GPU when the phone app comes to the front with live on */
  warmOnOpen: boolean;
  capSessionAud: number;
  /** at most SETTINGS_LIMITS.capDayAudMax */
  capDayAud: number;
  /** SETTINGS_LIMITS.penIdleMs range */
  penIdleMs: number;
  /** allow a second worker (about A$4 an hour while both are warm) */
  secondGpu: boolean;
  /** round 3 (C): clean each final transcript line with Claude Haiku (fillers, self-corrections, names); absent = on */
  speechCleanup?: boolean;
}

export const SETTINGS_LIMITS = {
  options: [2, 4] as const,
  capSessionAud: [0, 20] as const,
  capDayAud: [0, 20] as const,
  penIdleMs: [600, 2500] as const,
};

export const DEFAULT_SETTINGS: ServerSettings = {
  options: 3,
  warmOnOpen: true,
  capSessionAud: 3,
  capDayAud: 8,
  penIdleMs: 1000,
  secondGpu: false,
  speechCleanup: true,
};

/** v1.1: one row of GET /api/sessions, newest first. */
export interface SessionSummary {
  id: string;
  title: string;
  project?: string;
  changedAt: number;
  createdAt: number;
  pageCount: number;
  /** image path (fetch like any image path), e.g. /api/sessions/<id>/pages/<pageId>/thumb.jpg */
  thumb?: string;
  /** round 5: SessionState.rev */
  rev?: number;
}

/** v1.1: a project name the image model should draw a certain way. */
export interface NameEntry {
  name: string;
  /** one line on what it looks like */
  looks?: string;
  image?: string;
}

/** v1.1: most points one stroke.progress message may carry. */
export const STROKE_PROGRESS_MAX_POINTS = 2000;
/** v1.1: most stroke.progress messages per second the server relays per client. */
export const STROKE_PROGRESS_MAX_RATE = 20;

// ---- Client to server ----

interface Msg<T extends string> {
  v: typeof PROTOCOL_VERSION;
  type: T;
}

export type Role = "phone" | "web";

export interface HelloMsg extends Msg<"hello"> {
  role: Role;
  clientId: string;
  sessionId?: string;
  clientMono: number;
}
export interface PingMsg extends Msg<"ping"> {
  clientMono: number;
}
export interface StrokeAddMsg extends Msg<"stroke.add"> {
  stroke: Stroke;
}
export interface StrokeEraseMsg extends Msg<"stroke.erase"> {
  ids: string[];
  /** round 5: placed pictures that go with them ("Clear page"), in the same undo step */
  images?: string[];
}
export interface UndoMsg extends Msg<"undo"> {
  clientId: string;
}
export interface RedoMsg extends Msg<"redo"> {
  clientId: string;
}
export interface PageAddMsg extends Msg<"page.add"> {
  page: Page;
}
export interface PageSelectMsg extends Msg<"page.select"> {
  pageId: string;
}
export interface SelectionAddMsg extends Msg<"selection.add"> {
  selection: Selection;
}
export interface TranscriptEditMsg extends Msg<"transcript.edit"> {
  segmentId: string;
  text: string;
}
export interface OptionPickMsg extends Msg<"option.pick"> {
  /** null clears the underlay */
  optionId: string | null;
  /** absent = 1 (round 5; it was 0.5), or the current one when the same option is picked again */
  opacity?: number;
  /** v1.1: set by the server in the broadcast op (the option's image path); ignored when a client sends it */
  image?: string;
  /** round 5: the page it is for; absent = the current page */
  pageId?: string;
  /** round 5: the ink layer this pick opened, set by the server in the broadcast op; ignored when a client sends it */
  layer?: InkLayer;
}
export interface NoteAddMsg extends Msg<"note.add"> {
  id: string;
  text: string;
  /** when he started typing (session time) */
  t: number;
}
/**
 * Round 4 (U): a finished transcript line the client made itself (its own speech-to-text, while the computer
 * was away or has none). `segment.final` is true. An id the session has is ignored.
 */
export interface TranscriptAddMsg extends Msg<"transcript.add"> {
  segment: Segment;
}
export interface BudgetExtendMsg extends Msg<"budget.extend"> {
  aud: number;
}
export interface OptionRefineMsg extends Msg<"option.refine"> {
  optionId: string;
}
/** "One more": another option in the newest round of the open page. */
export type OptionMoreMsg = Msg<"option.more">;
export interface SendMsg extends Msg<"send"> {
  note?: string;
}
export interface LiveSetMsg extends Msg<"live.set"> {
  on: boolean;
}
export interface MicStateMsg extends Msg<"mic.state"> {
  on: boolean;
  level?: number;
}

// v1.1
export interface PageRenameMsg extends Msg<"page.rename"> {
  pageId: string;
  /** empty clears the title */
  title: string;
}
export interface PageDeleteMsg extends Msg<"page.delete"> {
  pageId: string;
}
export interface SessionUpdateMsg extends Msg<"session.update"> {
  title?: string;
  /** round 6: true hands the title back to the AI. A title without it is his own and stays. */
  autoTitle?: boolean;
  /** empty clears the project */
  project?: string;
}
export interface SelectionRemoveMsg extends Msg<"selection.remove"> {
  id: string;
}
/** Points added to an unfinished stroke since the last stroke.progress for that id. Not logged. */
export interface StrokeProgressMsg extends Msg<"stroke.progress"> {
  id: string;
  pageId: string;
  tool: Tool;
  color: string;
  width: number;
  points: Point[];
}
/** The client came to the front (true) or went to the background (false). Not logged, not relayed. */
export interface PresenceMsg extends Msg<"presence"> {
  active: boolean;
}

// Round 5: sliders. Exactly one of change / slider.
export interface SteerSetMsg extends Msg<"steer.set"> {
  pageId: string;
  change?: number;
  slider?: { id: string; value: number };
}
export interface SteerLockMsg extends Msg<"steer.lock"> {
  pageId: string;
  /** a slider id, or "change" */
  id: string;
  locked: boolean;
}
export interface SteerResetMsg extends Msg<"steer.reset"> {
  pageId: string;
  /** a slider id, or "change" */
  id: string;
}
export interface SteerUseMsg extends Msg<"steer.use"> {
  pageId: string;
  menuId: string;
  /** the slider it takes the place of; without it the slider is added at the end */
  replace?: string;
}
export interface SteerRemoveMsg extends Msg<"steer.remove"> {
  pageId: string;
  id: string;
}
export interface SteerCustomMsg extends Msg<"steer.custom"> {
  pageId: string;
  /** made by the client, "sl_..." */
  id: string;
  text: string;
}

// Round 5: placed pictures.
export interface ImageAddMsg extends Msg<"image.add"> {
  image: PlacedImage;
}
export interface ImageUpdateMsg extends Msg<"image.update"> {
  id: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  rot?: number;
  z?: number;
}
export interface ImageRemoveMsg extends Msg<"image.remove"> {
  id: string;
}

// Round 5: ink layers.
export interface LayerShowMsg extends Msg<"layer.show"> {
  pageId: string;
  /** layer ids, placed picture ids, or "picture" for the picked picture */
  ids: string[];
  on: boolean;
}
/** An old ink layer joins the newest one. */
export interface LayerMergeMsg extends Msg<"layer.merge"> {
  pageId: string;
  id: string;
}
/** Erases the layer's strokes; an old layer goes with them, the newest stays, empty. */
export interface LayerDeleteMsg extends Msg<"layer.delete"> {
  pageId: string;
  id: string;
}
/**
 * Made by the server only (undo of layer.merge and layer.delete): the layer is back, and the strokes in
 * `ids` that are still there are in it. Ignored when a client sends it.
 */
export interface LayerRestoreMsg extends Msg<"layer.restore"> {
  layer: InkLayer;
  ids: string[];
}

// Round 5: pages.
/** A whole page: what comes back with page.restore and what page.duplicate makes. */
export interface PageContent {
  page: Page;
  /** its place among the pages, 0-based */
  index: number;
  strokes: Stroke[];
  layers?: InkLayer[];
  images?: PlacedImage[];
  steer?: Steer;
}
export interface PageRestoreMsg extends Msg<"page.restore"> {
  pageId: string;
  /** set by the server in the broadcast op; without it a reducer waits */
  content?: PageContent;
}
export interface PageMoveMsg extends Msg<"page.move"> {
  pageId: string;
  /** its new place, 0-based, counted with the page taken out */
  index: number;
}
export interface PageDuplicateMsg extends Msg<"page.duplicate"> {
  pageId: string;
  /** made by the client, "pg_..." */
  newId: string;
  /** set by the server in the broadcast op; without it a reducer waits */
  content?: PageContent;
}

/** Round 2 (P): a session drawn on a client before it was paired, carried to the computer. */
export interface ImportedSession {
  /** made by the client, IMPORT_SESSION_ID; the computer's session gets this id */
  id: string;
  title?: string;
  project?: string;
  /** at least one; refImage and underlay are dropped (the files are on the client) */
  pages: Page[];
  /** one of pages */
  currentPageId: string;
  /** live strokes, each on one of pages */
  strokes: Stroke[];
  /** round 4 (U): finished transcript lines made on the client (`final: true`); absent when there are none */
  segments?: Segment[];
}
/**
 * Round 2 (P): sent instead of `hello`. Creates the session from `session` if the id is new, else adds the
 * pages and strokes it has not seen (by id; never erases). Then joins it like a hello: `state` + `clock`.
 */
export interface SessionImportMsg extends Msg<"session.import"> {
  role: Role;
  clientId: string;
  clientMono: number;
  session: ImportedSession;
}

/** Round 2 (P): ids a client may give a session it made itself. */
export const IMPORT_SESSION_ID = /^ses_[a-z0-9]{6,32}$/;

/** Round 7: "Good as is" or "Change this" on a picture; null takes the answer back. */
export interface ReviewVerdictMsg extends Msg<"review.verdict"> {
  pageId: string;
  verdict: Verdict | null;
  /** session time of the tap */
  t: number;
}

export type ClientMessage =
  | HelloMsg
  | SessionImportMsg
  | PingMsg
  | StrokeAddMsg
  | StrokeEraseMsg
  | UndoMsg
  | RedoMsg
  | PageAddMsg
  | PageSelectMsg
  | SelectionAddMsg
  | TranscriptEditMsg
  | TranscriptAddMsg
  | NoteAddMsg
  | OptionPickMsg
  | OptionRefineMsg
  | OptionMoreMsg
  | SendMsg
  | BudgetExtendMsg
  | LiveSetMsg
  | MicStateMsg
  | PageRenameMsg
  | PageDeleteMsg
  | SessionUpdateMsg
  | SelectionRemoveMsg
  | StrokeProgressMsg
  | PresenceMsg
  | Round5Op;

/** Round 5: every new client message is an op (logged, given a rev, broadcast). */
export type Round5Op =
  | SteerSetMsg
  | SteerLockMsg
  | SteerResetMsg
  | SteerUseMsg
  | SteerRemoveMsg
  | SteerCustomMsg
  | ImageAddMsg
  | ImageUpdateMsg
  | ImageRemoveMsg
  | LayerShowMsg
  | LayerMergeMsg
  | LayerDeleteMsg
  | LayerRestoreMsg
  | PageRestoreMsg
  | PageMoveMsg
  | PageDuplicateMsg
  | ReviewVerdictMsg;

export type ClientMessageType = ClientMessage["type"];

/**
 * Client messages the server broadcasts inside `op` after applying them.
 * undo/redo are never broadcast as-is: the server broadcasts the resulting
 * stroke.add / stroke.erase ops instead.
 */
export type OpMessage =
  | StrokeAddMsg
  | StrokeEraseMsg
  | PageAddMsg
  | PageSelectMsg
  | SelectionAddMsg
  | TranscriptEditMsg
  | OptionPickMsg
  | LiveSetMsg
  | MicStateMsg
  | PageRenameMsg
  | PageDeleteMsg
  | SessionUpdateMsg
  | SelectionRemoveMsg
  | Round5Op;

// ---- Server to clients ----

export interface StateMsg extends Msg<"state"> {
  state: SessionState;
  /** round 5: the computer this comes from: a random id it made once, and its host name */
  computerId?: string;
  computerName?: string;
}
export interface ClockMsg extends Msg<"clock"> {
  serverT: number;
}
export interface PongMsg extends Msg<"pong"> {
  clientMono: number;
  serverT: number;
}
export interface OpBroadcastMsg extends Msg<"op"> {
  op: OpMessage;
  rev: number;
  by: string;
  /** round 5: session time the change was made, on ops where the newest change wins (layers.ts opTargets) */
  t?: number;
}
export interface TranscriptPartialMsg extends Msg<"transcript.partial"> {
  segment: Segment;
}
export interface TranscriptFinalMsg extends Msg<"transcript.final"> {
  segment: Segment;
}
export interface RoundStartedMsg extends Msg<"round.started"> {
  round: Round;
}
export interface OptionReadyMsg extends Msg<"option.ready"> {
  roundId: string;
  option: Option;
}
export interface OptionFailedMsg extends Msg<"option.failed"> {
  roundId: string;
  optionId: string;
  reason: string;
}
export interface IntentsMsg extends Msg<"intents"> {
  intents: Intent[];
}
export interface BudgetMsg extends Msg<"budget"> {
  budget: Budget;
}
export interface NoticeMsg extends Msg<"notice"> {
  level: "info" | "warn";
  text: string;
}
export interface RefPushedMsg extends Msg<"ref.pushed"> {
  page: Page;
}
export interface GpuMsg extends Msg<"gpu"> {
  state: GpuState;
  /** v1.1: while warming, estimated ms left */
  etaMs?: number;
}
/** v1.1: a stroke.progress relayed to the session's other clients. */
export interface StrokeProgressBroadcastMsg extends StrokeProgressMsg {
  by: string;
}
/** v1.1: sent to every client when a server setting changes. */
export interface SettingsMsg extends Msg<"settings"> {
  settings: ServerSettings;
}
/** Round 5: a page's whole set of sliders, after any change. */
export interface SteerMsg extends Msg<"steer"> {
  steer: Steer;
}
/** Round 5: the design this client has open was deleted. Send a `hello` for nextId. */
export interface SessionClosedMsg extends Msg<"session.closed"> {
  sessionId: string;
  /** the newest design left, or a new blank one */
  nextId: string;
}
/**
 * Round 6: another mic hears the same voice, so this client turns its own off. Round 8: or, with `why`, nobody said,
 * drew or touched anything for MIC_IDLE_MS. The client leaves it on when a hand moved there that the server did not see.
 */
export interface MicOffMsg extends Msg<"mic.off"> {
  why?: "idle";
}
/** Round 8: a mic goes off by itself after this long with no words and no pen or pointer. */
export const MIC_IDLE_MS = 10 * 60_000;
/** Round 8: all devices were unpaired. Goes only to pages open on the computer itself, which go on with this key. */
export interface TokenMsg extends Msg<"token"> {
  token: string;
}
/** Round 6: another screen of his opened this design; show it here too. The client answers with a hello. */
export interface SessionFollowMsg extends Msg<"session.follow"> {
  sessionId: string;
}
/** Round 7: what changed about a picture's feedback. Only the fields that changed. */
export interface ReviewMsg extends Msg<"review"> {
  pageId: string;
  /** with n: the page joins this set (one he added himself); a page already in a set stays where it is */
  setId?: string;
  n?: number;
  saved?: { version: number; t: number };
  pending?: boolean;
  ai?: { text: string; state: ReviewAiState; t: number };
}
/** Round 7: a set of pictures was put up. The phone decides whether to open it now (docs/protocol.md "Round 7"). */
export interface ReviewOpenMsg extends Msg<"review.open"> {
  sessionId: string;
  pageId: string;
  setId: string;
  title: string;
  count: number;
}
export interface ClaudeMsg extends Msg<"claude"> {
  state: ClaudeState;
  text?: string;
  t: number;
}

export type ServerMessage =
  | StateMsg
  | ClockMsg
  | PongMsg
  | OpBroadcastMsg
  | TranscriptPartialMsg
  | TranscriptFinalMsg
  | RoundStartedMsg
  | OptionReadyMsg
  | OptionFailedMsg
  | IntentsMsg
  | BudgetMsg
  | NoticeMsg
  | RefPushedMsg
  | GpuMsg
  | ClaudeMsg
  | StrokeProgressBroadcastMsg
  | SettingsMsg
  | SteerMsg
  | SessionClosedMsg
  | SessionFollowMsg
  | MicOffMsg
  | TokenMsg
  | ReviewMsg
  | ReviewOpenMsg;

export type ServerMessageType = ServerMessage["type"];

/**
 * Rounds sent to clients: the last 3 per page plus any round holding a picked option
 * (protocol.md, SessionState.rounds). Order is kept.
 */
export function trimRounds(state: SessionState, perPage = 3): Round[] {
  const pages = new Set(state.pages.map((p) => p.id));
  const picked = new Set(state.pages.map((p) => p.underlay?.optionId).filter((x): x is string => !!x));
  const keep = new Set<Round>();
  const seen = new Map<string, number>();
  for (let i = state.rounds.length - 1; i >= 0; i--) {
    const r = state.rounds[i]!;
    const n = seen.get(r.pageId) ?? 0;
    if (n < perPage || r.options.some((o) => picked.has(o.id))) keep.add(r);
    seen.set(r.pageId, n + 1);
  }
  // rounds of a deleted page stay in the server's history but are not sent
  return state.rounds.filter((r) => keep.has(r) && pages.has(r.pageId));
}

/** Round 5: one row of GET /api/trash. Its picture: GET /api/trash/<id>/thumb.jpg. */
export interface TrashItem {
  id: string;
  title: string;
  project?: string;
  pageCount: number;
  /** when it was deleted */
  t: number;
  /** when it goes for good */
  until: number;
}

// ---- User-supplied API keys (round 8, HTTP only; docs/protocol.md "Round 8") ----

export type KeyName = "runpod" | "anthropic" | "deepgram";
export const KEY_NAMES: readonly KeyName[] = ["runpod", "anthropic", "deepgram"];
export type KeyCheckResult = "works" | "refused" | "no_credit" | "unreachable";
export type KeyCheckStatus = KeyCheckResult | "unchecked";

/** Per-key status returned on this computer (loopback). Never carries a whole key. */
export interface KeyStatusLocal {
  set: boolean;
  last4: string | null;
  check: KeyCheckStatus | null;
  checkedAt: number | null;
}

/** Per-key status returned to a paired remote device: only whether set. */
export interface KeyStatusRemote {
  set: boolean;
}

export interface KeysStatusResponse {
  local: boolean;
  keys: Record<KeyName, KeyStatusLocal | KeyStatusRemote>;
  picturesAvailable: boolean;
  speechAvailable: boolean;
}

// ---- Sync (round 5, HTTP only; docs/protocol.md "Sync") ----

/** GET /api/sync/sessions */
export interface SyncList {
  computerId: string;
  computerName?: string;
  sessions: (SessionSummary & { rev: number })[];
  deleted: { id: string; t: number }[];
}
/** GET /api/sync/sessions/<id> */
export interface SyncSession {
  state: SessionState;
  files: { path: string; bytes: number }[];
}
/** One change made while apart. `id` is made by the client and never used twice; `t` is session time. */
export interface SyncOp {
  id: string;
  t: number;
  op: ClientMessage;
}
/** POST /api/sync/sessions/<id> */
export interface SyncPush {
  clientId: string;
  /** the design's home: another computer answers 409 and changes nothing */
  computerId: string;
  /** SessionState.rev the client last had from this computer, 0 for none */
  baseRev: number;
  create?: ImportedSession;
  ops: SyncOp[];
}
export interface SyncPushResult {
  rev: number;
  state: SessionState;
}

// ---- Audio (binary frames) ----

export const AUDIO_MAGIC = "LPA1";
export const AUDIO_HEADER_BYTES = 16;
export const AUDIO_SAMPLE_RATE = 16000;
/** ~100 ms of 16-bit mono PCM at 16 kHz */
export const AUDIO_FRAME_BYTES = 3200;

export interface AudioFrame {
  /** session time of the first sample, ms */
  t: number;
  seq: number;
  pcm: Int16Array;
}

// ---- Helpers ----

export function emptyBudget(): Budget {
  return { sessionAud: 0, capSessionAud: 0, dayAud: 0, capDayAud: 0, paused: false };
}

export function newSessionState(id: string, title: string, firstPage: Page, project?: string): SessionState {
  const s: SessionState = {
    id,
    title,
    rev: 0,
    pages: [firstPage],
    currentPageId: firstPage.id,
    strokes: [],
    selections: [],
    segments: [],
    rounds: [],
    intents: [],
    live: true,
    budget: emptyBudget(),
    gpu: "cold",
  };
  if (project !== undefined) s.project = project;
  return s;
}
