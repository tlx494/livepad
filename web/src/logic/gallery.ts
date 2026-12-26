// Gallery: designs grouped by project, searched and sorted, and what an untitled one is called.
export interface GallerySession {
  id: string;
  title: string;
  project?: string;
  changedAt: number;
  createdAt?: number;
  pageCount?: number;
  thumb?: string;
}

export interface GalleryGroup<S extends GallerySession = GallerySession> {
  project: string | null;
  sessions: (S & { current: boolean })[];
}

export const SORTS = ["changed", "created", "name"] as const;
export type GallerySort = (typeof SORTS)[number];

const by: Record<GallerySort, (a: GallerySession, b: GallerySession) => number> = {
  changed: (a, b) => b.changedAt - a.changedAt,
  created: (a, b) => (b.createdAt ?? b.changedAt) - (a.createdAt ?? a.changedAt),
  name: (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" }),
};

/** Every word of the search is somewhere in the title or the project. */
export function matches(s: GallerySession, search: string): boolean {
  const text = `${s.title} ${s.project ?? ""}`.toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((w) => text.includes(w));
}

/** Projects in the order of their first design; by name, the projects by name too and those with none last. */
export function galleryGroups<S extends GallerySession>(list: S[], currentId: string | undefined, sort: GallerySort = "changed", search = ""): GalleryGroup<S>[] {
  const groups = new Map<string | null, GalleryGroup<S>>();
  for (const s of list.filter((x) => matches(x, search)).sort(by[sort])) {
    const k = s.project || null;
    if (!groups.has(k)) groups.set(k, { project: k, sessions: [] });
    groups.get(k)!.sessions.push({ ...s, current: s.id === currentId });
  }
  const out = [...groups.values()];
  if (sort === "name") out.sort((a, b) => (a.project === null ? 1 : b.project === null ? -1 : a.project.localeCompare(b.project)));
  return out;
}

/** Every project name in use, sorted, for "Move to project". */
export function projectNames(list: GallerySession[]): string[] {
  return [...new Set(list.map((s) => s.project).filter((p): p is string => !!p))].sort((a, b) => a.localeCompare(b));
}

/** The name of a new design until he gives it one: when it was made, never "Untitled". */
export function dateTitle(at: Date, locale?: string): string {
  return at.toLocaleString(locale, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

/** Whole days until a deleted design goes for good, at least 0. */
export function daysLeft(until: number, now: number): number {
  return Math.max(0, Math.ceil((until - now) / 86_400_000));
}

/** Deleting several: the open one goes last, or the app would open the next one only to lose it too. */
export function deleteOrder(ids: string[], openId: string | undefined): string[] {
  return [...ids.filter((i) => i !== openId), ...ids.filter((i) => i === openId)];
}
