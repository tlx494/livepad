// Names editor model: a project's names, each with a one-line look and an
// optional picture. Pure; the UI saves the list with one PUT.
import type { NameEntry } from "../net/api.js";

export function cleanName(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Adds a name; refuses an empty one or one already there (case ignored). */
export function addName(list: NameEntry[], name: string): NameEntry[] | null {
  const n = cleanName(name);
  if (!n || list.some((x) => x.name.toLowerCase() === n.toLowerCase())) return null;
  return [...list, { name: n }];
}

export function setLooks(list: NameEntry[], name: string, looks: string): NameEntry[] {
  const l = cleanName(looks);
  return list.map((x) => {
    if (x.name !== name) return x;
    const { looks: _old, ...rest } = x;
    void _old;
    return l ? { ...rest, looks: l } : rest;
  });
}

export function renameEntry(list: NameEntry[], from: string, to: string): NameEntry[] | null {
  const n = cleanName(to);
  if (!n) return null;
  if (n.toLowerCase() !== from.toLowerCase() && list.some((x) => x.name.toLowerCase() === n.toLowerCase())) return null;
  return list.map((x) => (x.name === from ? { ...x, name: n } : x));
}

export function removeName(list: NameEntry[], name: string): NameEntry[] {
  return list.filter((x) => x.name !== name);
}

export function setPicture(list: NameEntry[], name: string, image: string | undefined): NameEntry[] {
  return list.map((x) => {
    if (x.name !== name) return x;
    const { image: _old, ...rest } = x;
    void _old;
    return image ? { ...rest, image } : rest;
  });
}
