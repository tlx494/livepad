// Per-project names (docs/architecture.md, Names): the image model has never heard of
// Project-specific names, so each name can carry a one-line look and a reference picture.
//
// - data/projects/<project>/names.json holds NameEntry[]; pictures sit beside it in names/.
// - The first read of a project seeds the list from server/glossary/<project>.txt, whose
//   lines read "Name" or "Name: what it looks like".
// - Speech-to-text gets the bare names as hints; the director gets "Name = looks"; a name
//   with a picture that is mentioned in a round adds the picture as a reference image.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeImage } from "../live/actions.js";
import { correctText, MAX_TERMS } from "../providers/stt-glossary.js";

export interface NameEntry {
  name: string;
  /** one line on what it looks like */
  looks?: string;
  /** the reference picture, relative to the project's folder (names/<slug>.png) */
  image?: string;
}

export const MAX_NAME = 60;
export const MAX_LOOKS = 300;

const PROJECT = /^[a-z0-9][a-z0-9-]{0,63}$/i;
export const validProject = (p: string | undefined): p is string => !!p && PROJECT.test(p);

/** "Name" or "Name: what it looks like" per line; # comments and blanks skipped; first spelling wins. */
export function parseNameLines(text: string): NameEntry[] {
  const out: NameEntry[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const t = raw.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf(":");
    const name = (i > 0 ? t.slice(0, i) : t).trim();
    const looks = i > 0 ? t.slice(i + 1).trim() : "";
    const k = name.toLowerCase();
    if (!name || seen.has(k)) continue;
    seen.add(k);
    out.push(looks ? { name, looks } : { name });
    if (out.length >= MAX_TERMS) break;
  }
  return out;
}

/** Clean a list from a client: trimmed, capped, unique by name (case-insensitive), pictures kept only as names/ paths. */
export function cleanNames(list: unknown): NameEntry[] {
  if (!Array.isArray(list)) throw new Error("names must be a list");
  const out: NameEntry[] = [];
  const seen = new Set<string>();
  for (const x of list) {
    if (!x || typeof x !== "object") throw new Error("each name must be an object");
    const e = x as Record<string, unknown>;
    const name = typeof e.name === "string" ? e.name.trim().replace(/\s+/g, " ") : "";
    if (!name || name.length > MAX_NAME || name.includes(":")) throw new Error(`bad name: ${String(e.name).slice(0, 80)}`);
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const entry: NameEntry = { name };
    const looks = typeof e.looks === "string" ? e.looks.trim().replace(/\s+/g, " ").slice(0, MAX_LOOKS) : "";
    if (looks) entry.looks = looks;
    if (typeof e.image === "string" && /^names\/[a-z0-9-]+\.png$/.test(e.image)) entry.image = e.image;
    out.push(entry);
    if (out.length >= MAX_TERMS) break;
  }
  return out;
}

export function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || "name"
  );
}

/** Names mentioned in text, near misses included ("reed men" -> Reedmen), in list order. */
export function mentioned(text: string, names: NameEntry[]): NameEntry[] {
  if (!text.trim() || names.length === 0) return [];
  const fixed = ` ${correctText(text, names.map((n) => n.name)).toLowerCase().replace(/[^a-z0-9' ]+/g, " ")} `;
  return names.filter((n) => {
    const k = n.name.toLowerCase().replace(/[^a-z0-9' ]+/g, " ").trim();
    if (!k) return false;
    // "Reedmen" is said as "a Reedman" too
    const forms = [k, `${k}s`, `${k}'s`, ...(k.endsWith("men") ? [`${k.slice(0, -3)}man`, `${k.slice(0, -3)}man's`] : [])];
    return forms.some((f) => fixed.includes(` ${f} `));
  });
}

export class NamesStore {
  constructor(
    private dataDir: string,
    private glossaryDir: string,
  ) {}

  dir(project: string): string {
    return join(this.dataDir, "projects", project);
  }

  private file(project: string): string {
    return join(this.dir(project), "names.json");
  }

  /** The project's names; the first read seeds them from the glossary file. Unknown project: []. */
  list(project: string | undefined): NameEntry[] {
    if (!validProject(project)) return [];
    const f = this.file(project);
    if (existsSync(f)) {
      try {
        return cleanNames(JSON.parse(readFileSync(f, "utf8")));
      } catch {
        return [];
      }
    }
    const g = join(this.glossaryDir, `${project}.txt`);
    return existsSync(g) ? parseNameLines(readFileSync(g, "utf8")) : [];
  }

  /** Replace the whole list (the PUT route). Pictures of names that are kept stay. */
  put(project: string, list: unknown): NameEntry[] {
    if (!validProject(project)) throw new Error("bad project");
    const names = cleanNames(list);
    const before = new Map(this.list(project).map((n) => [n.name.toLowerCase(), n]));
    for (const n of names) {
      const old = before.get(n.name.toLowerCase());
      if (!n.image && old?.image) n.image = old.image;
      if (n.image && !existsSync(join(this.dir(project), n.image))) delete n.image;
    }
    this.write(project, names);
    return names;
  }

  /** Add or update one name (MCP livepad_set_name). looks "" clears the look. */
  set(project: string, name: string, looks?: string): NameEntry {
    if (!validProject(project)) throw new Error("bad project");
    const names = this.list(project);
    const k = name.trim().toLowerCase();
    let e = names.find((n) => n.name.toLowerCase() === k);
    if (!e) {
      [e] = cleanNames([{ name }]);
      names.push(e!);
    }
    if (looks !== undefined) {
      const l = looks.trim().replace(/\s+/g, " ").slice(0, MAX_LOOKS);
      if (l) e!.looks = l;
      else delete e!.looks;
    }
    this.write(project, names);
    return e!;
  }

  /** Store a picture for a name (any PNG/JPEG/WebP, long side cut to 1024); creates the name if new. */
  async setImage(project: string, name: string, bytes: Buffer): Promise<NameEntry> {
    if (!validProject(project)) throw new Error("bad project");
    const { png } = await normalizeImage(bytes, 1024);
    const e0 = this.set(project, name);
    const rel = `names/${slug(e0.name)}.png`;
    mkdirSync(join(this.dir(project), "names"), { recursive: true });
    writeFileSync(join(this.dir(project), rel), png);
    const names = this.list(project);
    const e = names.find((n) => n.name.toLowerCase() === e0.name.toLowerCase())!;
    e.image = rel;
    this.write(project, names);
    return e;
  }

  /** Remove a name's picture (the file and the entry's link); the name and its look stay. Undefined when the name is unknown. */
  clearImage(project: string, name: string): NameEntry | undefined {
    if (!validProject(project)) throw new Error("bad project");
    const names = this.list(project);
    const e = names.find((n) => n.name.toLowerCase() === name.trim().toLowerCase());
    if (!e) return undefined;
    if (e.image) {
      rmSync(join(this.dir(project), e.image), { force: true });
      delete e.image;
      this.write(project, names);
    }
    return e;
  }

  /** Absolute path of a name's picture, if it has one. */
  imagePath(project: string | undefined, name: string): string | undefined {
    const e = this.list(project).find((n) => n.name.toLowerCase() === name.trim().toLowerCase());
    const p = e?.image && join(this.dir(project!), e.image);
    return p && existsSync(p) ? p : undefined;
  }

  /** Bare names for the recogniser. */
  hints(project: string | undefined): string[] {
    return this.list(project).map((n) => n.name);
  }

  private write(project: string, names: NameEntry[]): void {
    mkdirSync(this.dir(project), { recursive: true });
    const f = this.file(project);
    writeFileSync(`${f}.tmp`, JSON.stringify(names, null, 2) + "\n");
    renameSync(`${f}.tmp`, f);
  }
}

const stores = new Map<string, NamesStore>();
/** One store per data folder, shared by the live loop, the MCP tools and the HTTP routes. */
export function namesFor(cfg: { dataDir: string; stt: { glossaryDir: string } }): NamesStore {
  const k = `${cfg.dataDir}\n${cfg.stt.glossaryDir}`;
  let s = stores.get(k);
  if (!s) stores.set(k, (s = new NamesStore(cfg.dataDir, cfg.stt.glossaryDir)));
  return s;
}
