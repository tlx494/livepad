// Sessions on disk: data/<id>/session.json + events.jsonl (append-only;
// state = replay). Loaded sessions are cached.
import { EventEmitter } from "node:events";
import { constants, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { IMPORT_SESSION_ID, newSessionState, type ImportedSession, type Page, type SessionSummary as WireSummary, type TrashItem } from "../../../shared/src/protocol.js";
import { parseServerMessage } from "../../../shared/src/validate.js";
import { newId } from "../ids.js";
import { Session, type SessionMeta } from "./session.js";

export interface SessionSummary {
  id: string;
  title: string;
  project?: string;
  updatedAt: number;
}

/** Deleted sessions wait here this long before the purge on start removes them. */
export const TRASH_MAX_AGE_MS = 30 * 24 * 3600 * 1000;
/** Round 5: how long the list of deleted ids remembers one, so a phone that was away long does not bring it back. */
export const GONE_MAX_AGE_MS = 365 * 24 * 3600 * 1000;
/** Round 5: folders of a session a copy does without: its sound, the packets sent to the AI, and pictures made again when asked. */
const NOT_COPIED = new Set(["audio", "packets", "thumbs", "undo.json", "synced.log", "summary.json", "trashed.json", "timings.jsonl"]);
/** Log lines that are about the original and not about what is in it. */
const NOT_COPIED_LINES = new Set(["budget", "claude"]);
/** Folders in dataDir that are never sessions. */
const NOT_SESSIONS = new Set([".trash", "projects", "thumbs", "feedback"]);

/** What the gallery needs of a session that is not loaded: summary.json, good while the files it came from have not changed. */
interface SavedSummary {
  log: string;
  contentRev: number;
  summary: WireSummary & { rev: number };
}

/** A page as an import may bring it: id, aspect and title only (pictures and underlays are files on the client). */
export function importedPage(p: Page): Page {
  const out: Page = { id: p.id, aspect: p.aspect };
  if (p.title) out.title = p.title;
  return out;
}

export class SessionStore extends EventEmitter {
  private cache = new Map<string, Session>();
  /** round 5: sessions deleted while this server ran, so a restore brings the same object back */
  private inTrash = new Map<string, Session>();

  constructor(readonly dataDir: string) {
    super();
    mkdirSync(dataDir, { recursive: true });
  }

  create(opts: { title?: string; project?: string; aspect?: number; id?: string; firstPage?: Page }): Session {
    const id = opts.id ?? newId("ses");
    const dir = join(this.dataDir, id);
    mkdirSync(dir, { recursive: true });
    const meta: SessionMeta = { id, title: opts.title ?? "Untitled", createdAt: Date.now() };
    if (opts.project) meta.project = opts.project;
    const page = opts.firstPage ?? { id: newId("pg"), aspect: opts.aspect ?? 0.75 };
    writeFileSync(join(dir, "session.json"), JSON.stringify({ ...meta, firstPage: page }, null, 2));
    writeFileSync(join(dir, "events.jsonl"), "");
    const s = new Session(meta, newSessionState(id, meta.title, page, meta.project), dir, Date.now());
    this.remember(s);
    this.emit("created", s);
    return s;
  }

  get(id: string): Session | undefined {
    const hit = this.cache.get(id);
    if (hit) return hit;
    if (!/^[a-z0-9_]+$/.test(id)) return undefined;
    const s = this.load(join(this.dataDir, id));
    if (s) this.remember(s);
    return s;
  }

  /** Read a session folder: session.json, then the log replayed. */
  private load(dir: string): Session | undefined {
    const metaPath = join(dir, "session.json");
    if (!existsSync(metaPath)) return undefined;
    const raw = JSON.parse(readFileSync(metaPath, "utf8")) as SessionMeta & { firstPage: { id: string; aspect: number } };
    const meta: SessionMeta = { id: raw.id, title: raw.title, createdAt: raw.createdAt };
    if (raw.project) meta.project = raw.project;
    const s = new Session(meta, newSessionState(meta.id, meta.title, raw.firstPage, meta.project), dir, this.mtime(dir));
    const logPath = join(dir, "events.jsonl");
    if (existsSync(logPath)) {
      for (const line of readFileSync(logPath, "utf8").split("\n")) {
        if (!line.trim()) continue;
        let json: unknown;
        try {
          json = JSON.parse(line);
        } catch {
          continue; // torn write at the end of the file
        }
        const r = parseServerMessage(json);
        if (r.ok) s.replay(r.value);
      }
    }
    s.loaded();
    return s;
  }

  /** Cache a session, tell "open" (round 7), and re-emit its "send" as store-level ("send", session, note). */
  private remember(s: Session): void {
    this.cache.set(s.id, s);
    this.emit("open", s);
    s.on("send", (note?: string) => this.emit("send", s, note));
  }

  private mtime(dir: string): number {
    let t = 0;
    for (const f of ["session.json", "events.jsonl"]) {
      const p = join(dir, f);
      if (existsSync(p)) t = Math.max(t, statSync(p).mtimeMs);
    }
    return t;
  }

  list(): SessionSummary[] {
    const out: SessionSummary[] = [];
    for (const id of readdirSync(this.dataDir)) {
      if (NOT_SESSIONS.has(id) || id.startsWith(".")) continue;
      const dir = join(this.dataDir, id);
      const metaPath = join(dir, "session.json");
      if (!existsSync(metaPath)) continue;
      const cached = this.cache.get(id);
      const meta = cached?.meta ?? (JSON.parse(readFileSync(metaPath, "utf8")) as SessionMeta);
      const sum: SessionSummary = { id, title: meta.title, updatedAt: cached ? Math.max(cached.updatedAt, this.mtime(dir)) : this.mtime(dir) };
      if (meta.project) sum.project = meta.project;
      out.push(sum);
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** The gallery list (protocol v1.1 SessionSummary), newest first. A session is replayed only when its summary.json is out of date. */
  summaries(): (WireSummary & { rev: number })[] {
    const out: (WireSummary & { rev: number })[] = [];
    for (const row of this.list()) {
      const saved = this.savedSummary(join(this.dataDir, row.id), row.updatedAt);
      if (saved) out.push(saved.summary);
    }
    return out;
  }

  /** Size and time of the files a summary is made from. */
  private stamp(dir: string): string {
    return ["session.json", "events.jsonl"]
      .map((f) => {
        const p = join(dir, f);
        if (!existsSync(p)) return "-";
        const st = statSync(p);
        return `${st.size}:${st.mtimeMs}`;
      })
      .join("|");
  }

  private savedSummary(dir: string, changedAt: number): SavedSummary | undefined {
    const file = join(dir, "summary.json");
    const log = this.stamp(dir);
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as SavedSummary;
      if (saved.log === log) return saved;
    } catch {
      // none yet, or half written
    }
    const s = dir.startsWith(this.trashDir) ? this.load(dir) : this.get(basename(dir));
    if (!s) return undefined;
    const saved: SavedSummary = { log, contentRev: s.contentRev, summary: this.summary(s, changedAt) };
    try {
      writeFileSync(file, JSON.stringify(saved));
    } catch {
      // the folder just went
    }
    return saved;
  }

  summary(s: Session, changedAt = s.updatedAt): WireSummary & { rev: number } {
    const page = s.state.currentPageId;
    const sum: WireSummary & { rev: number } = {
      id: s.id,
      title: s.meta.title,
      changedAt: Math.round(changedAt),
      createdAt: s.meta.createdAt,
      pageCount: s.state.pages.length,
      rev: s.state.rev,
    };
    if (s.meta.project) sum.project = s.meta.project;
    if (page) sum.thumb = `thumbs/${page}-${s.pageRev(page)}.jpg`;
    return sum;
  }

  get trashDir(): string {
    return join(this.dataDir, ".trash");
  }

  /** Move a session to dataDir/.trash/<id>. The caller checks nobody is joined. */
  trash(id: string, now = Date.now()): boolean {
    const s = this.get(id);
    if (!s) return false;
    mkdirSync(this.trashDir, { recursive: true });
    let dest = join(this.trashDir, id);
    if (existsSync(dest)) dest = `${dest}-${now}`;
    renameSync(s.dir, dest);
    // something may still write to it: the GPU meter of a session deleted while the worker is warm
    s.dir = dest;
    writeFileSync(join(dest, "trashed.json"), JSON.stringify({ at: now }));
    this.cache.delete(id);
    this.inTrash.set(id, s);
    this.emit("deleted", id);
    return true;
  }

  /** The folder in the trash that holds the session (the newest, when it was deleted more than once). */
  private trashFolder(id: string): { dir: string; t: number } | undefined {
    if (!/^[a-z0-9_]+$/.test(id)) return undefined;
    return this.trashFolders().find((x) => x.id === id);
  }

  private trashFolders(): { dir: string; id: string; t: number }[] {
    if (!existsSync(this.trashDir)) return [];
    const out: { dir: string; id: string; t: number }[] = [];
    for (const name of readdirSync(this.trashDir)) {
      const dir = join(this.trashDir, name);
      if (!existsSync(join(dir, "session.json"))) continue;
      out.push({ dir, id: name.replace(/-\d+$/, ""), t: this.trashedAt(dir) });
    }
    return out.sort((a, b) => b.t - a.t);
  }

  private trashedAt(dir: string): number {
    try {
      return (JSON.parse(readFileSync(join(dir, "trashed.json"), "utf8")) as { at: number }).at;
    } catch {
      return statSync(dir).mtimeMs; // no marker
    }
  }

  /** Round 5: what is in the trash, newest first. */
  trashed(): TrashItem[] {
    const out: TrashItem[] = [];
    for (const f of this.trashFolders()) {
      if (out.some((x) => x.id === f.id)) continue;
      const sum = this.savedSummary(f.dir, f.t)?.summary;
      if (!sum) continue;
      const item: TrashItem = { id: f.id, title: sum.title, pageCount: sum.pageCount, t: f.t, until: f.t + TRASH_MAX_AGE_MS };
      if (sum.project) item.project = sum.project;
      out.push(item);
    }
    return out;
  }

  /** Round 5: a session in the trash, to look at or to add late changes to; undefined when it is not there. */
  trashedSession(id: string): Session | undefined {
    const f = this.trashFolder(id);
    if (!f) return undefined;
    const kept = this.inTrash.get(id);
    return kept?.dir === f.dir ? kept : this.load(f.dir);
  }

  /** Round 5: out of the trash. Undefined when it is not there, or a session with that id is. */
  restore(id: string): Session | undefined {
    const f = this.trashFolder(id);
    const dir = join(this.dataDir, id);
    if (!f || existsSync(dir)) return undefined;
    // the same object when this server deleted it: the live loop still listens to it
    const s = this.trashedSession(id);
    if (!s) return undefined;
    renameSync(f.dir, dir);
    rmSync(join(dir, "trashed.json"), { force: true });
    s.dir = dir;
    this.inTrash.delete(id);
    if (s.listenerCount("send") === 0) this.remember(s);
    else this.cache.set(id, s);
    return s;
  }

  /** Round 5: delete for good. Every copy in the trash goes; the id is remembered as deleted. */
  forget(id: string): boolean {
    const all = this.trashFolders().filter((x) => x.id === id);
    if (all.length === 0) return false;
    this.noteGone([{ id, t: all[0]!.t }]);
    for (const f of all) rmSync(f.dir, { recursive: true, force: true });
    this.inTrash.delete(id);
    return true;
  }

  private get gonePath(): string {
    return join(this.trashDir, "gone.json");
  }

  private gone(): { id: string; t: number }[] {
    try {
      return JSON.parse(readFileSync(this.gonePath, "utf8")) as { id: string; t: number }[];
    } catch {
      return [];
    }
  }

  private noteGone(add: { id: string; t: number }[], now = Date.now()): void {
    const ids = new Set(add.map((x) => x.id));
    const list = [...this.gone().filter((x) => !ids.has(x.id) && now - x.t < GONE_MAX_AGE_MS), ...add];
    writeFileSync(`${this.gonePath}.tmp`, JSON.stringify(list));
    renameSync(`${this.gonePath}.tmp`, this.gonePath);
  }

  /** Round 5: every session deleted and not there now, with when: in the trash, or gone for good in the last year. */
  deleted(): { id: string; t: number }[] {
    const out = new Map<string, number>();
    for (const x of [...this.gone(), ...this.trashFolders()]) if (!existsSync(join(this.dataDir, x.id))) out.set(x.id, Math.max(x.t, out.get(x.id) ?? 0));
    return [...out].map(([id, t]) => ({ id, t: Math.round(t) }));
  }

  /** Round 5: a full copy with everything in it, named "<title> copy". Its spend and its talk with the AI start at nothing. */
  duplicate(id: string, title: (of: string) => string): Session | undefined {
    const from = this.get(id);
    if (!from) return undefined;
    const copyId = newId("ses");
    const dir = join(this.dataDir, copyId);
    const tmp = join(this.dataDir, `.copy-${copyId}`);
    // FICLONE: on the Mac's disk the pictures take no space twice
    cpSync(from.dir, tmp, { recursive: true, mode: constants.COPYFILE_FICLONE, filter: (src) => src === from.dir || !NOT_COPIED.has(basename(src)) });
    const raw = JSON.parse(readFileSync(join(tmp, "session.json"), "utf8")) as SessionMeta & { firstPage: Page };
    const name = title(from.state.title);
    writeFileSync(join(tmp, "session.json"), JSON.stringify({ ...raw, id: copyId, title: name, createdAt: Date.now() }, null, 2));
    const lines = readFileSync(join(tmp, "events.jsonl"), "utf8")
      .split("\n")
      .filter((l) => {
        const type = /^\{"v":1,"type":"([a-z.]+)"/.exec(l)?.[1];
        return l.trim() !== "" && !(type && NOT_COPIED_LINES.has(type));
      });
    // the log may rename it along the way: the last word is the copy's own name
    lines.push(JSON.stringify({ v: 1, type: "op", op: { v: 1, type: "session.update", title: name }, rev: 0, by: "server" }));
    writeFileSync(join(tmp, "events.jsonl"), lines.join("\n") + "\n");
    const now = new Date();
    utimesSync(join(tmp, "events.jsonl"), now, now);
    renameSync(tmp, dir);
    const s = this.get(copyId);
    if (s) this.emit("created", s);
    return s;
  }

  /** Remove trashed sessions older than maxAgeMs. Returns the folder names removed. */
  purgeTrash(now = Date.now(), maxAgeMs = TRASH_MAX_AGE_MS): string[] {
    if (!existsSync(this.trashDir)) return [];
    const gone: string[] = [];
    for (const name of readdirSync(this.trashDir)) {
      const dir = join(this.trashDir, name);
      if (!statSync(dir).isDirectory()) continue; // gone.json
      const at = this.trashedAt(dir);
      if (now - at > maxAgeMs) {
        this.noteGone([{ id: name.replace(/-\d+$/, ""), t: at }], now);
        rmSync(dir, { recursive: true, force: true });
        gone.push(name);
      }
    }
    return gone;
  }

  /**
   * Round 2 (P): the session a `session.import` goes into: the one with that id, or a new one made with the
   * client's id, title, project and first page. The caller then applies the content (Session.importContent).
   */
  importTarget(imp: ImportedSession): Session {
    if (!IMPORT_SESSION_ID.test(imp.id)) throw new Error(`bad import id ${imp.id}`);
    const known = this.get(imp.id);
    if (known) return known;
    if (existsSync(join(this.dataDir, imp.id))) throw new Error(`folder ${imp.id} exists without a session`);
    const opts: Parameters<SessionStore["create"]>[0] = { id: imp.id, firstPage: importedPage(imp.pages[0]!) };
    const title = imp.title?.trim();
    if (title) opts.title = title;
    if (imp.project?.trim()) opts.project = imp.project.trim();
    return this.create(opts);
  }

  /** Most recently changed session, or a new one. */
  latestOrNew(): Session {
    const first = this.list()[0];
    return (first && this.get(first.id)) ?? this.create({});
  }
}
