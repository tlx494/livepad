// What speech recognition should expect to hear in a session: the project's names, its
// glossary, its own name and the files the latest packet talks about. Read again every few
// seconds while the mic is on (deepgram.ts), so a new name works without a new mic run.
import type { Config } from "../config.js";
import { lastPacket } from "../mcp/packet.js";
import { namesFor } from "../names/store.js";
import { loadGlossary } from "../providers/stt-glossary.js";
import type { SttContext } from "../providers/types.js";
import type { Session } from "../session/session.js";

/** "InkCanvasView.kt" is said "ink canvas view". */
export function speakable(file: string): string {
  return file
    .replace(/(\.[a-z0-9]{1,8})$/i, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[-_.]+/g, " ")
    .trim();
}

const FILE = /[\w./\\-]*[\w-]\.(?:[cm]?[jt]sx?|kts?|java|cs|swift|py|rb|go|rs|c|h|cpp|hpp|m|mm|html?|s?css|json|ya?ml|toml|xml|md|txt|sh|sql|shader|unity|prefab|png|jpe?g|webp|svg|gif|fbx|blend|scad|stl|3mf)\b/g;
/** files LivePad writes itself: packet parts, and pictures named by id (ref_x.png, opt_x.jpg) */
const OWN = /^(?:(?:markup|clean|page|target)\.png|packet\.md|meta\.json|(?:ref|opt|pg|ses|mic|rd|gen)_\w+\.\w+)$/i;

/** Files named in a packet's text, as spoken. */
export function packetTerms(packetMd: string): string[] {
  const out: string[] = [];
  for (const m of packetMd.match(FILE) ?? []) {
    const name = m.split(/[\\/]/).pop()!;
    if (OWN.test(name)) continue;
    const t = speakable(name);
    if (t.length > 2 && !out.includes(t)) out.push(t);
  }
  return out;
}

/** In order of how much each matters when the engine's limit cuts the list. */
export function buildKeyterms(o: { names: string[]; glossary: string[]; project?: string | undefined; files: string[] }): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of [...o.names, ...o.glossary, ...(o.project ? [speakable(o.project)] : []), ...o.files]) {
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

export function speechContext(cfg: Config, s: Session): SttContext {
  const project = s.state.project;
  const hints = namesFor(cfg).hints(project);
  const packet = lastPacket(s);
  return {
    hints,
    keyterms: buildKeyterms({ names: hints, glossary: loadGlossary(cfg.stt.glossaryDir, project), project, files: packet ? packetTerms(packet.text) : [] }),
  };
}
