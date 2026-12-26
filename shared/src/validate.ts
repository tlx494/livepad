// Runtime validation of untrusted JSON against protocol.ts. No dependencies so
// server and web can import this file as source.
import type {
  ClientMessage,
  Intent,
  Option,
  Page,
  Point,
  Round,
  Segment,
  Selection,
  ServerMessage,
  SessionState,
  Stroke,
  Word,
  Budget,
  ClaudeStatus,
  OpMessage,
  ServerSettings,
  SessionSummary,
  NameEntry,
  ImportedSession,
  InkLayer,
  OptionSteer,
  PageContent,
  PlacedImage,
  Review,
  Slider,
  Steer,
  SyncPush,
} from "./protocol.js";
import { IMPORT_SESSION_ID, STROKE_PROGRESS_MAX_POINTS } from "./protocol.js";

type Obj = Record<string, unknown>;

class Invalid extends Error {}

function fail(path: string, what: string): never {
  throw new Invalid(`${path}: ${what}`);
}

function obj(v: unknown, path: string): Obj {
  if (typeof v !== "object" || v === null || Array.isArray(v)) fail(path, "expected object");
  return v as Obj;
}
function str(v: unknown, path: string): string {
  if (typeof v !== "string") fail(path, "expected string");
  return v;
}
function num(v: unknown, path: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) fail(path, "expected number");
  return v;
}
function bool(v: unknown, path: string): boolean {
  if (typeof v !== "boolean") fail(path, "expected boolean");
  return v;
}
function arr<T>(v: unknown, path: string, item: (x: unknown, p: string) => T): T[] {
  if (!Array.isArray(v)) fail(path, "expected array");
  return v.map((x, i) => item(x, `${path}[${i}]`));
}
function oneOf<T extends string>(v: unknown, path: string, allowed: readonly T[]): T {
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) fail(path, `expected one of ${allowed.join("|")}`);
  return v as T;
}
function opt<T>(o: Obj, key: string, path: string, f: (x: unknown, p: string) => T): T | undefined {
  return o[key] === undefined ? undefined : f(o[key], `${path}.${key}`);
}

const COLOR = /^#[0-9A-Fa-f]{6}$/;

export function point(v: unknown, path = "point"): Point {
  const o = obj(v, path);
  return { x: num(o.x, `${path}.x`), y: num(o.y, `${path}.y`), p: num(o.p, `${path}.p`), t: num(o.t, `${path}.t`) };
}

export function stroke(v: unknown, path = "stroke"): Stroke {
  const o = obj(v, path);
  const color = str(o.color, `${path}.color`);
  if (!COLOR.test(color)) fail(`${path}.color`, "expected #RRGGBB");
  return {
    id: str(o.id, `${path}.id`),
    pageId: str(o.pageId, `${path}.pageId`),
    tool: oneOf(o.tool, `${path}.tool`, ["pen", "highlighter"] as const),
    color,
    width: num(o.width, `${path}.width`),
    points: arr(o.points, `${path}.points`, point),
    ...(o.layerId === undefined ? {} : { layerId: str(o.layerId, `${path}.layerId`) }),
  };
}

function above0(v: unknown, path: string): number {
  const n = num(v, path);
  if (n <= 0) fail(path, "must be > 0");
  return n;
}
function percent(v: unknown, path: string): number {
  const n = num(v, path);
  if (!Number.isInteger(n) || n < 0 || n > 100) fail(path, "expected an integer 0..100");
  return n;
}
/** A path inside the session folder. */
function relPath(v: unknown, path: string): string {
  const s = str(v, path);
  if (s === "" || s.startsWith("/") || s.includes("\\") || s.split("/").includes("..")) fail(path, "expected a path inside the session");
  return s;
}

export function inkLayer(v: unknown, path = "layer"): InkLayer {
  const o = obj(v, path);
  const l: InkLayer = { id: str(o.id, `${path}.id`), pageId: str(o.pageId, `${path}.pageId`), n: above0(o.n, `${path}.n`), t0: num(o.t0, `${path}.t0`) };
  const t1 = opt(o, "t1", path, num);
  if (t1 !== undefined) l.t1 = t1;
  const hidden = opt(o, "hidden", path, bool);
  if (hidden !== undefined) l.hidden = hidden;
  const roundId = opt(o, "roundId", path, str);
  if (roundId !== undefined) l.roundId = roundId;
  return l;
}

export function placedImage(v: unknown, path = "image"): PlacedImage {
  const o = obj(v, path);
  const im: PlacedImage = {
    id: str(o.id, `${path}.id`),
    pageId: str(o.pageId, `${path}.pageId`),
    image: relPath(o.image, `${path}.image`),
    x: num(o.x, `${path}.x`),
    y: num(o.y, `${path}.y`),
    w: above0(o.w, `${path}.w`),
    h: above0(o.h, `${path}.h`),
    rot: num(o.rot, `${path}.rot`),
    z: num(o.z, `${path}.z`),
    t: num(o.t, `${path}.t`),
  };
  const hidden = opt(o, "hidden", path, bool);
  if (hidden !== undefined) im.hidden = hidden;
  return im;
}

function slider(v: unknown, path: string): Slider {
  const o = obj(v, path);
  const s: Slider = {
    id: str(o.id, `${path}.id`),
    low: str(o.low, `${path}.low`),
    high: str(o.high, `${path}.high`),
    value: percent(o.value, `${path}.value`),
    read: percent(o.read, `${path}.read`),
    touched: bool(o.touched, `${path}.touched`),
    locked: bool(o.locked, `${path}.locked`),
  };
  const custom = opt(o, "custom", path, bool);
  if (custom !== undefined) s.custom = custom;
  return s;
}

export function steer(v: unknown, path = "steer"): Steer {
  const o = obj(v, path);
  const c = obj(o.change, `${path}.change`);
  const s: Steer = {
    pageId: str(o.pageId, `${path}.pageId`),
    change: { value: percent(c.value, `${path}.change.value`), locked: bool(c.locked, `${path}.change.locked`), auto: percent(c.auto, `${path}.change.auto`) },
    sliders: arr(o.sliders, `${path}.sliders`, slider),
    menu: arr(o.menu, `${path}.menu`, (x, p) => {
      const m = obj(x, p);
      return { id: str(m.id, `${p}.id`), low: str(m.low, `${p}.low`), high: str(m.high, `${p}.high`) };
    }),
  };
  const mood = opt(o, "mood", path, str);
  if (mood !== undefined) s.mood = mood;
  const reading = opt(o, "reading", path, bool);
  if (reading !== undefined) s.reading = reading;
  return s;
}

function optionSteer(v: unknown, path: string): OptionSteer {
  const o = obj(v, path);
  return {
    change: percent(o.change, `${path}.change`),
    sliders: arr(o.sliders, `${path}.sliders`, (x, p) => {
      const m = obj(x, p);
      return { low: str(m.low, `${p}.low`), high: str(m.high, `${p}.high`), value: percent(m.value, `${p}.value`) };
    }),
  };
}

export function selection(v: unknown, path = "selection"): Selection {
  const o = obj(v, path);
  return {
    id: str(o.id, `${path}.id`),
    pageId: str(o.pageId, `${path}.pageId`),
    polygon: arr(o.polygon, `${path}.polygon`, (p, pp) => {
      const q = obj(p, pp);
      return { x: num(q.x, `${pp}.x`), y: num(q.y, `${pp}.y`) };
    }),
    t0: num(o.t0, `${path}.t0`),
    t1: num(o.t1, `${path}.t1`),
  };
}

export function word(v: unknown, path = "word"): Word {
  const o = obj(v, path);
  const w: Word = { w: str(o.w, `${path}.w`), t0: num(o.t0, `${path}.t0`), t1: num(o.t1, `${path}.t1`) };
  const conf = opt(o, "conf", path, num);
  if (conf !== undefined) w.conf = conf;
  return w;
}

export function segment(v: unknown, path = "segment"): Segment {
  const o = obj(v, path);
  const s: Segment = {
    id: str(o.id, `${path}.id`),
    text: str(o.text, `${path}.text`),
    words: arr(o.words, `${path}.words`, word),
    final: bool(o.final, `${path}.final`),
    t0: num(o.t0, `${path}.t0`),
    t1: num(o.t1, `${path}.t1`),
  };
  const edited = opt(o, "edited", path, bool);
  if (edited !== undefined) s.edited = edited;
  const src = opt(o, "src", path, (x, pp) => oneOf(x, pp, ["stt", "typed"] as const));
  if (src !== undefined) s.src = src;
  const pageId = opt(o, "pageId", path, str);
  if (pageId !== undefined) s.pageId = pageId;
  return s;
}

/** A finished line: what a client may bring in (round 4 U). */
function finalSegment(v: unknown, path: string): Segment {
  const s = segment(v, path);
  if (!s.final) fail(`${path}.final`, "expected true");
  return s;
}

const VERDICTS = ["good", "change"] as const;

function reviewSaved(v: unknown, path: string): NonNullable<Review["saved"]> {
  const o = obj(v, path);
  return { version: num(o.version, `${path}.version`), t: num(o.t, `${path}.t`) };
}

function reviewAi(v: unknown, path: string): NonNullable<Review["ai"]> {
  const o = obj(v, path);
  return { text: str(o.text, `${path}.text`), state: oneOf(o.state, `${path}.state`, ["seen", "working", "done"] as const), t: num(o.t, `${path}.t`) };
}

/** Round 7: the parts of a review the server changes on its own. */
function reviewNews(o: Obj, path: string): Pick<Review, "saved" | "pending" | "ai"> {
  const out: Pick<Review, "saved" | "pending" | "ai"> = {};
  const saved = opt(o, "saved", path, reviewSaved);
  if (saved !== undefined) out.saved = saved;
  const pending = opt(o, "pending", path, bool);
  if (pending !== undefined) out.pending = pending;
  const ai = opt(o, "ai", path, reviewAi);
  if (ai !== undefined) out.ai = ai;
  return out;
}

function review(v: unknown, path: string): Review {
  const o = obj(v, path);
  const r: Review = { setId: str(o.setId, `${path}.setId`), n: num(o.n, `${path}.n`), ...reviewNews(o, path) };
  const verdict = opt(o, "verdict", path, (x, p) => oneOf(x, p, VERDICTS));
  if (verdict !== undefined) r.verdict = verdict;
  const verdictT = opt(o, "verdictT", path, num);
  if (verdictT !== undefined) r.verdictT = verdictT;
  return r;
}

export function page(v: unknown, path = "page"): Page {
  const o = obj(v, path);
  const aspect = num(o.aspect, `${path}.aspect`);
  if (aspect <= 0) fail(`${path}.aspect`, "must be > 0");
  const p: Page = { id: str(o.id, `${path}.id`), aspect };
  const title = opt(o, "title", path, str);
  if (title !== undefined) p.title = title;
  const ref = opt(o, "refImage", path, str);
  if (ref !== undefined) p.refImage = ref;
  if (o.underlay !== undefined) {
    const u = obj(o.underlay, `${path}.underlay`);
    p.underlay = { optionId: str(u.optionId, `${path}.underlay.optionId`), opacity: num(u.opacity, `${path}.underlay.opacity`) };
    const image = opt(u, "image", `${path}.underlay`, str);
    if (image !== undefined) p.underlay.image = image;
    const hidden = opt(u, "hidden", `${path}.underlay`, bool);
    if (hidden !== undefined) p.underlay.hidden = hidden;
  }
  const rv = opt(o, "review", path, review);
  if (rv !== undefined) p.review = rv;
  return p;
}

export function option(v: unknown, path = "option"): Option {
  const o = obj(v, path);
  const out: Option = {
    id: str(o.id, `${path}.id`),
    roundId: str(o.roundId, `${path}.roundId`),
    slot: num(o.slot, `${path}.slot`),
    status: oneOf(o.status, `${path}.status`, ["pending", "ready", "failed"] as const),
    source: oneOf(o.source, `${path}.source`, ["gen", "claude"] as const),
  };
  const image = opt(o, "image", path, str);
  if (image !== undefined) out.image = image;
  const prompt = opt(o, "prompt", path, str);
  if (prompt !== undefined) out.prompt = prompt;
  const st = opt(o, "steer", path, optionSteer);
  if (st !== undefined) out.steer = st;
  return out;
}

export function round(v: unknown, path = "round"): Round {
  const o = obj(v, path);
  return {
    id: str(o.id, `${path}.id`),
    pageId: str(o.pageId, `${path}.pageId`),
    mode: oneOf(o.mode, `${path}.mode`, ["live", "refine", "inpaint"] as const),
    t: num(o.t, `${path}.t`),
    options: arr(o.options, `${path}.options`, option),
  };
}

export function intent(v: unknown, path = "intent"): Intent {
  const o = obj(v, path);
  const out: Intent = {
    id: str(o.id, `${path}.id`),
    kind: oneOf(o.kind, `${path}.kind`, ["speech+pen", "pen-only", "speech-only"] as const),
    strokeIds: arr(o.strokeIds, `${path}.strokeIds`, str),
    segmentIds: arr(o.segmentIds, `${path}.segmentIds`, str),
  };
  const sel = opt(o, "selectionId", path, str);
  if (sel !== undefined) out.selectionId = sel;
  if (o.bbox !== undefined) {
    const b = arr(o.bbox, `${path}.bbox`, num);
    if (b.length !== 4) fail(`${path}.bbox`, "expected 4 numbers");
    out.bbox = [b[0]!, b[1]!, b[2]!, b[3]!];
  }
  const summary = opt(o, "summary", path, str);
  if (summary !== undefined) out.summary = summary;
  return out;
}

export function budget(v: unknown, path = "budget"): Budget {
  const o = obj(v, path);
  return {
    sessionAud: num(o.sessionAud, `${path}.sessionAud`),
    capSessionAud: num(o.capSessionAud, `${path}.capSessionAud`),
    dayAud: num(o.dayAud, `${path}.dayAud`),
    capDayAud: num(o.capDayAud, `${path}.capDayAud`),
    paused: bool(o.paused, `${path}.paused`),
  };
}

const GPU = ["cold", "warming", "ready"] as const;
const CLAUDE = ["sent", "received", "done"] as const;

export function claudeStatus(v: unknown, path = "claude"): ClaudeStatus {
  const o = obj(v, path);
  const c: ClaudeStatus = { state: oneOf(o.state, `${path}.state`, CLAUDE), t: num(o.t, `${path}.t`) };
  const text = opt(o, "text", path, str);
  if (text !== undefined) c.text = text;
  return c;
}

export function sessionState(v: unknown, path = "state"): SessionState {
  const o = obj(v, path);
  const s: SessionState = {
    id: str(o.id, `${path}.id`),
    title: str(o.title, `${path}.title`),
    rev: num(o.rev, `${path}.rev`),
    pages: arr(o.pages, `${path}.pages`, page),
    currentPageId: str(o.currentPageId, `${path}.currentPageId`),
    strokes: arr(o.strokes, `${path}.strokes`, stroke),
    selections: arr(o.selections, `${path}.selections`, selection),
    segments: arr(o.segments, `${path}.segments`, segment),
    rounds: arr(o.rounds, `${path}.rounds`, round),
    intents: arr(o.intents, `${path}.intents`, intent),
    live: bool(o.live, `${path}.live`),
    budget: budget(o.budget, `${path}.budget`),
    gpu: oneOf(o.gpu, `${path}.gpu`, GPU),
  };
  const project = opt(o, "project", path, str);
  if (project !== undefined) s.project = project;
  if (o.claude !== undefined) s.claude = claudeStatus(o.claude, `${path}.claude`);
  const eta = opt(o, "gpuEtaMs", path, num);
  if (eta !== undefined) s.gpuEtaMs = eta;
  if (o.settings !== undefined) s.settings = serverSettings(o.settings, `${path}.settings`);
  const speech = opt(o, "speechAvailable", path, bool);
  if (speech !== undefined) s.speechAvailable = speech;
  const steers = opt(o, "steers", path, (x, p) => arr(x, p, steer));
  if (steers !== undefined) s.steers = steers;
  const images = opt(o, "images", path, (x, p) => arr(x, p, placedImage));
  if (images !== undefined) s.images = images;
  const layers = opt(o, "layers", path, (x, p) => arr(x, p, inkLayer));
  if (layers !== undefined) s.layers = layers;
  const pictures = opt(o, "picturesAvailable", path, bool);
  if (pictures !== undefined) s.picturesAvailable = pictures;
  const agent = opt(o, "agentConnected", path, bool);
  if (agent !== undefined) s.agentConnected = agent;
  const gpu = opt(o, "ownGpu", path, bool);
  if (gpu !== undefined) s.ownGpu = gpu;
  return s;
}

/** Round 2 (P): the session a client carries to the computer in `session.import`. */
export function importedSession(v: unknown, path = "session"): ImportedSession {
  const o = obj(v, path);
  const id = str(o.id, `${path}.id`);
  if (!IMPORT_SESSION_ID.test(id)) fail(`${path}.id`, "expected ses_ and 6 to 32 lowercase letters or digits");
  const pages = arr(o.pages, `${path}.pages`, page);
  if (pages.length === 0) fail(`${path}.pages`, "expected at least one page");
  const ids = new Set(pages.map((x) => x.id));
  const currentPageId = str(o.currentPageId, `${path}.currentPageId`);
  if (!ids.has(currentPageId)) fail(`${path}.currentPageId`, "not one of the pages");
  const strokes = arr(o.strokes, `${path}.strokes`, stroke);
  strokes.forEach((st, i) => {
    if (!ids.has(st.pageId)) fail(`${path}.strokes[${i}].pageId`, "not one of the pages");
  });
  const s: ImportedSession = { id, pages, currentPageId, strokes };
  const title = opt(o, "title", path, str);
  if (title !== undefined) s.title = title;
  const project = opt(o, "project", path, str);
  if (project !== undefined) s.project = project;
  const segments = opt(o, "segments", path, (x, pp) => arr(x, pp, finalSegment));
  if (segments !== undefined) s.segments = segments;
  return s;
}

export function serverSettings(v: unknown, path = "settings"): ServerSettings {
  const o = obj(v, path);
  const options = num(o.options, `${path}.options`);
  if (options !== 2 && options !== 3 && options !== 4) fail(`${path}.options`, "expected 2|3|4");
  const s: ServerSettings = {
    options,
    warmOnOpen: bool(o.warmOnOpen, `${path}.warmOnOpen`),
    capSessionAud: num(o.capSessionAud, `${path}.capSessionAud`),
    capDayAud: num(o.capDayAud, `${path}.capDayAud`),
    penIdleMs: num(o.penIdleMs, `${path}.penIdleMs`),
    secondGpu: bool(o.secondGpu, `${path}.secondGpu`),
  };
  const speechCleanup = opt(o, "speechCleanup", path, bool);
  if (speechCleanup !== undefined) s.speechCleanup = speechCleanup;
  return s;
}

export function sessionSummary(v: unknown, path = "summary"): SessionSummary {
  const o = obj(v, path);
  const s: SessionSummary = {
    id: str(o.id, `${path}.id`),
    title: str(o.title, `${path}.title`),
    changedAt: num(o.changedAt, `${path}.changedAt`),
    createdAt: num(o.createdAt, `${path}.createdAt`),
    pageCount: num(o.pageCount, `${path}.pageCount`),
  };
  const project = opt(o, "project", path, str);
  if (project !== undefined) s.project = project;
  const thumb = opt(o, "thumb", path, str);
  if (thumb !== undefined) s.thumb = thumb;
  const rev = opt(o, "rev", path, num);
  if (rev !== undefined) s.rev = rev;
  return s;
}

export function nameEntry(v: unknown, path = "name"): NameEntry {
  const o = obj(v, path);
  const n: NameEntry = { name: str(o.name, `${path}.name`) };
  const looks = opt(o, "looks", path, str);
  if (looks !== undefined) n.looks = looks;
  const image = opt(o, "image", path, str);
  if (image !== undefined) n.image = image;
  return n;
}

function pageContent(v: unknown, path: string): PageContent {
  const o = obj(v, path);
  const c: PageContent = { page: page(o.page, `${path}.page`), index: num(o.index, `${path}.index`), strokes: arr(o.strokes, `${path}.strokes`, stroke) };
  const layers = opt(o, "layers", path, (x, p) => arr(x, p, inkLayer));
  if (layers !== undefined) c.layers = layers;
  const images = opt(o, "images", path, (x, p) => arr(x, p, placedImage));
  if (images !== undefined) c.images = images;
  const st = opt(o, "steer", path, steer);
  if (st !== undefined) c.steer = st;
  return c;
}

function strokeProgressFields(o: Obj, p: string) {
  const color = str(o.color, `${p}.color`);
  if (!COLOR.test(color)) fail(`${p}.color`, "expected #RRGGBB");
  if (Array.isArray(o.points) && o.points.length > STROKE_PROGRESS_MAX_POINTS) fail(`${p}.points`, `more than ${STROKE_PROGRESS_MAX_POINTS} points`);
  return {
    id: str(o.id, `${p}.id`),
    pageId: str(o.pageId, `${p}.pageId`),
    tool: oneOf(o.tool, `${p}.tool`, ["pen", "highlighter"] as const),
    color,
    width: num(o.width, `${p}.width`),
    points: arr(o.points, `${p}.points`, point),
  };
}

function version(o: Obj, path: string): 1 {
  if (o.v !== 1) fail(`${path}.v`, "expected 1");
  return 1;
}

function clientMsg(v: unknown, path: string): ClientMessage {
  const o = obj(v, path);
  const vv = version(o, path);
  const type = str(o.type, `${path}.type`);
  const p = path;
  switch (type) {
    case "hello": {
      const m: ClientMessage = {
        v: vv,
        type,
        role: oneOf(o.role, `${p}.role`, ["phone", "web"] as const),
        clientId: str(o.clientId, `${p}.clientId`),
        clientMono: num(o.clientMono, `${p}.clientMono`),
      };
      const sid = opt(o, "sessionId", p, str);
      if (sid !== undefined) m.sessionId = sid;
      return m;
    }
    case "session.import":
      return {
        v: vv,
        type,
        role: oneOf(o.role, `${p}.role`, ["phone", "web"] as const),
        clientId: str(o.clientId, `${p}.clientId`),
        clientMono: num(o.clientMono, `${p}.clientMono`),
        session: importedSession(o.session, `${p}.session`),
      };
    case "ping":
      return { v: vv, type, clientMono: num(o.clientMono, `${p}.clientMono`) };
    case "stroke.add":
      return { v: vv, type, stroke: stroke(o.stroke, `${p}.stroke`) };
    case "stroke.erase": {
      const m: ClientMessage = { v: vv, type, ids: arr(o.ids, `${p}.ids`, str) };
      const images = opt(o, "images", p, (v, q) => arr(v, q, str));
      if (images !== undefined) m.images = images;
      return m;
    }
    case "undo":
    case "redo":
      return { v: vv, type, clientId: str(o.clientId, `${p}.clientId`) };
    case "page.add":
      return { v: vv, type, page: page(o.page, `${p}.page`) };
    case "page.select":
      return { v: vv, type, pageId: str(o.pageId, `${p}.pageId`) };
    case "selection.add":
      return { v: vv, type, selection: selection(o.selection, `${p}.selection`) };
    case "transcript.edit":
      return { v: vv, type, segmentId: str(o.segmentId, `${p}.segmentId`), text: str(o.text, `${p}.text`) };
    case "transcript.add":
      return { v: vv, type, segment: finalSegment(o.segment, `${p}.segment`) };
    case "option.pick": {
      const id = o.optionId === null ? null : str(o.optionId, `${p}.optionId`);
      const m: ClientMessage = { v: vv, type, optionId: id };
      const op = opt(o, "opacity", p, num);
      if (op !== undefined) m.opacity = op;
      const image = opt(o, "image", p, str);
      if (image !== undefined) m.image = image;
      const pageId = opt(o, "pageId", p, str);
      if (pageId !== undefined) m.pageId = pageId;
      const layer = opt(o, "layer", p, inkLayer);
      if (layer !== undefined) m.layer = layer;
      return m;
    }
    case "option.refine":
      return { v: vv, type, optionId: str(o.optionId, `${p}.optionId`) };
    case "option.more":
      return { v: vv, type };
    case "note.add":
      return { v: vv, type, id: str(o.id, `${p}.id`), text: str(o.text, `${p}.text`), t: num(o.t, `${p}.t`) };
    case "budget.extend": {
      const aud = num(o.aud, `${p}.aud`);
      if (aud <= 0) fail(`${p}.aud`, "must be > 0");
      return { v: vv, type, aud };
    }
    case "send": {
      const m: ClientMessage = { v: vv, type };
      const note = opt(o, "note", p, str);
      if (note !== undefined) m.note = note;
      return m;
    }
    case "live.set":
      return { v: vv, type, on: bool(o.on, `${p}.on`) };
    case "mic.state": {
      const m: ClientMessage = { v: vv, type, on: bool(o.on, `${p}.on`) };
      const level = opt(o, "level", p, num);
      if (level !== undefined) m.level = level;
      return m;
    }
    case "page.rename":
      return { v: vv, type, pageId: str(o.pageId, `${p}.pageId`), title: str(o.title, `${p}.title`) };
    case "page.delete":
      return { v: vv, type, pageId: str(o.pageId, `${p}.pageId`) };
    case "session.update": {
      const m: ClientMessage = { v: vv, type };
      const title = opt(o, "title", p, str);
      if (title !== undefined) m.title = title;
      const project = opt(o, "project", p, str);
      if (project !== undefined) m.project = project;
      const autoTitle = opt(o, "autoTitle", p, bool);
      if (autoTitle !== undefined) m.autoTitle = autoTitle;
      return m;
    }
    case "selection.remove":
      return { v: vv, type, id: str(o.id, `${p}.id`) };
    case "stroke.progress":
      return { v: vv, type, ...strokeProgressFields(o, p) };
    case "presence":
      return { v: vv, type, active: bool(o.active, `${p}.active`) };
    case "steer.set": {
      const m: ClientMessage = { v: vv, type, pageId: str(o.pageId, `${p}.pageId`) };
      if ((o.change === undefined) === (o.slider === undefined)) fail(p, "expected one of change, slider");
      if (o.change !== undefined) m.change = percent(o.change, `${p}.change`);
      else {
        const s = obj(o.slider, `${p}.slider`);
        m.slider = { id: str(s.id, `${p}.slider.id`), value: percent(s.value, `${p}.slider.value`) };
      }
      return m;
    }
    case "steer.lock":
      return { v: vv, type, pageId: str(o.pageId, `${p}.pageId`), id: str(o.id, `${p}.id`), locked: bool(o.locked, `${p}.locked`) };
    case "steer.reset":
    case "steer.remove":
    case "layer.merge":
    case "layer.delete":
      return { v: vv, type, pageId: str(o.pageId, `${p}.pageId`), id: str(o.id, `${p}.id`) };
    case "steer.use": {
      const m: ClientMessage = { v: vv, type, pageId: str(o.pageId, `${p}.pageId`), menuId: str(o.menuId, `${p}.menuId`) };
      const replace = opt(o, "replace", p, str);
      if (replace !== undefined) m.replace = replace;
      return m;
    }
    case "steer.custom":
      return { v: vv, type, pageId: str(o.pageId, `${p}.pageId`), id: str(o.id, `${p}.id`), text: str(o.text, `${p}.text`) };
    case "image.add":
      return { v: vv, type, image: placedImage(o.image, `${p}.image`) };
    case "image.update": {
      const m: ClientMessage = { v: vv, type, id: str(o.id, `${p}.id`) };
      for (const k of ["x", "y", "w", "h", "rot", "z"] as const) {
        const n = opt(o, k, p, k === "w" || k === "h" ? above0 : num);
        if (n !== undefined) m[k] = n;
      }
      return m;
    }
    case "image.remove":
      return { v: vv, type, id: str(o.id, `${p}.id`) };
    case "page.restore": {
      const m: ClientMessage = { v: vv, type, pageId: str(o.pageId, `${p}.pageId`) };
      const content = opt(o, "content", p, pageContent);
      if (content !== undefined) m.content = content;
      return m;
    }
    case "page.duplicate": {
      const newId = str(o.newId, `${p}.newId`);
      if (!/^pg_[a-z0-9_]{1,40}$/.test(newId)) fail(`${p}.newId`, "expected pg_ and lowercase letters or digits");
      const m: ClientMessage = { v: vv, type, pageId: str(o.pageId, `${p}.pageId`), newId };
      const content = opt(o, "content", p, pageContent);
      if (content !== undefined) m.content = content;
      return m;
    }
    case "page.move": {
      const index = num(o.index, `${p}.index`);
      if (!Number.isInteger(index) || index < 0) fail(`${p}.index`, "expected a place, 0 or more");
      return { v: vv, type, pageId: str(o.pageId, `${p}.pageId`), index };
    }
    case "layer.show":
      return { v: vv, type, pageId: str(o.pageId, `${p}.pageId`), ids: arr(o.ids, `${p}.ids`, str), on: bool(o.on, `${p}.on`) };
    case "review.verdict":
      return { v: vv, type, pageId: str(o.pageId, `${p}.pageId`), verdict: o.verdict === null ? null : oneOf(o.verdict, `${p}.verdict`, VERDICTS), t: num(o.t, `${p}.t`) };
    case "layer.restore":
      return { v: vv, type, layer: inkLayer(o.layer, `${p}.layer`), ids: arr(o.ids, `${p}.ids`, str) };
    default:
      fail(`${p}.type`, `unknown type ${type}`);
  }
}

const OP_TYPES = new Set([
  "stroke.add",
  "stroke.erase",
  "page.add",
  "page.select",
  "selection.add",
  "transcript.edit",
  "option.pick",
  "live.set",
  "mic.state",
  "page.rename",
  "page.delete",
  "session.update",
  "selection.remove",
  "steer.set",
  "steer.lock",
  "steer.reset",
  "steer.use",
  "steer.remove",
  "steer.custom",
  "image.add",
  "image.update",
  "image.remove",
  "layer.show",
  "layer.merge",
  "layer.delete",
  "layer.restore",
  "page.restore",
  "page.move",
  "page.duplicate",
  "review.verdict",
]);

function serverMsg(v: unknown, path: string): ServerMessage {
  const o = obj(v, path);
  const vv = version(o, path);
  const type = str(o.type, `${path}.type`);
  const p = path;
  switch (type) {
    case "state": {
      const m: ServerMessage = { v: vv, type, state: sessionState(o.state, `${p}.state`) };
      const computerId = opt(o, "computerId", p, str);
      if (computerId !== undefined) m.computerId = computerId;
      const computerName = opt(o, "computerName", p, str);
      if (computerName !== undefined) m.computerName = computerName;
      return m;
    }
    case "clock":
      return { v: vv, type, serverT: num(o.serverT, `${p}.serverT`) };
    case "pong":
      return { v: vv, type, clientMono: num(o.clientMono, `${p}.clientMono`), serverT: num(o.serverT, `${p}.serverT`) };
    case "op": {
      const inner = clientMsg(o.op, `${p}.op`);
      if (!OP_TYPES.has(inner.type)) fail(`${p}.op.type`, `not an op type: ${inner.type}`);
      const m: ServerMessage = { v: vv, type, op: inner as OpMessage, rev: num(o.rev, `${p}.rev`), by: str(o.by, `${p}.by`) };
      const t = opt(o, "t", p, num);
      if (t !== undefined) m.t = t;
      return m;
    }
    case "transcript.partial":
    case "transcript.final":
      return { v: vv, type, segment: segment(o.segment, `${p}.segment`) };
    case "round.started":
      return { v: vv, type, round: round(o.round, `${p}.round`) };
    case "option.ready":
      return { v: vv, type, roundId: str(o.roundId, `${p}.roundId`), option: option(o.option, `${p}.option`) };
    case "option.failed":
      return {
        v: vv,
        type,
        roundId: str(o.roundId, `${p}.roundId`),
        optionId: str(o.optionId, `${p}.optionId`),
        reason: str(o.reason, `${p}.reason`),
      };
    case "intents":
      return { v: vv, type, intents: arr(o.intents, `${p}.intents`, intent) };
    case "budget":
      return { v: vv, type, budget: budget(o.budget, `${p}.budget`) };
    case "notice":
      return { v: vv, type, level: oneOf(o.level, `${p}.level`, ["info", "warn"] as const), text: str(o.text, `${p}.text`) };
    case "ref.pushed":
      return { v: vv, type, page: page(o.page, `${p}.page`) };
    case "gpu": {
      const m: ServerMessage = { v: vv, type, state: oneOf(o.state, `${p}.state`, GPU) };
      const eta = opt(o, "etaMs", p, num);
      if (eta !== undefined) m.etaMs = eta;
      return m;
    }
    case "stroke.progress":
      return { v: vv, type, ...strokeProgressFields(o, p), by: str(o.by, `${p}.by`) };
    case "settings":
      return { v: vv, type, settings: serverSettings(o.settings, `${p}.settings`) };
    case "mic.off":
      return { v: vv, type, ...(o.why === "idle" ? { why: o.why } : {}) };
    case "token":
      return { v: vv, type, token: str(o.token, `${p}.token`) };
    case "session.follow":
      return { v: vv, type, sessionId: str(o.sessionId, `${p}.sessionId`) };
    case "session.closed":
      return { v: vv, type, sessionId: str(o.sessionId, `${p}.sessionId`), nextId: str(o.nextId, `${p}.nextId`) };
    case "review":
      return {
        v: vv,
        type,
        pageId: str(o.pageId, `${p}.pageId`),
        ...(o.setId !== undefined ? { setId: str(o.setId, `${p}.setId`), n: num(o.n, `${p}.n`) } : {}),
        ...reviewNews(o, p),
      };
    case "review.open":
      return {
        v: vv,
        type,
        sessionId: str(o.sessionId, `${p}.sessionId`),
        pageId: str(o.pageId, `${p}.pageId`),
        setId: str(o.setId, `${p}.setId`),
        title: str(o.title, `${p}.title`),
        count: num(o.count, `${p}.count`),
      };
    case "steer":
      return { v: vv, type, steer: steer(o.steer, `${p}.steer`) };
    case "claude": {
      const c = claudeStatus(o, p);
      return { v: vv, type, ...c };
    }
    default:
      fail(`${p}.type`, `unknown type ${type}`);
  }
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function wrap<T>(f: () => T): Parsed<T> {
  try {
    return { ok: true, value: f() };
  } catch (e) {
    if (e instanceof Invalid) return { ok: false, error: e.message };
    throw e;
  }
}

/** Validate an already-decoded JSON value as a client message. */
export function parseClientMessage(v: unknown): Parsed<ClientMessage> {
  return wrap(() => clientMsg(v, "msg"));
}

/** Validate an already-decoded JSON value as a server message. */
export function parseServerMessage(v: unknown): Parsed<ServerMessage> {
  return wrap(() => serverMsg(v, "msg"));
}

export function parseSessionState(v: unknown): Parsed<SessionState> {
  return wrap(() => sessionState(v, "state"));
}

/** Round 5: the body of POST /api/sync/sessions/<id>. */
export function parseSyncPush(v: unknown): Parsed<SyncPush> {
  return wrap(() => {
    const o = obj(v, "push");
    const push: SyncPush = {
      clientId: str(o.clientId, "push.clientId"),
      computerId: str(o.computerId, "push.computerId"),
      baseRev: num(o.baseRev, "push.baseRev"),
      ops: arr(o.ops, "push.ops", (x, p) => {
        const q = obj(x, p);
        return { id: str(q.id, `${p}.id`), t: num(q.t, `${p}.t`), op: clientMsg(q.op, `${p}.op`) };
      }),
    };
    if (o.create !== undefined) push.create = importedSession(o.create, "push.create");
    return push;
  });
}

export function parseServerSettings(v: unknown): Parsed<ServerSettings> {
  return wrap(() => serverSettings(v, "settings"));
}

export function parseSessionSummaries(v: unknown): Parsed<SessionSummary[]> {
  return wrap(() => arr(v, "sessions", sessionSummary));
}

export function parseNameEntries(v: unknown): Parsed<NameEntry[]> {
  return wrap(() => arr(v, "names", nameEntry));
}

export function isOpType(type: string): type is OpMessage["type"] {
  return OP_TYPES.has(type);
}
