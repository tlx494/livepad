// Keyboard map for the web client. Pure: the UI passes a key event's fields
// and whether a text field has focus.
export type ShortcutAction =
  | { kind: "undo" }
  | { kind: "redo" }
  | { kind: "tool"; tool: "pen" | "highlighter" | "eraser" | "examine" }
  | { kind: "width"; delta: -1 | 1 }
  | { kind: "page"; delta: -1 | 1 }
  | { kind: "send" }
  | { kind: "help" }
  | { kind: "close" };

export interface KeyLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** One row per shortcut for the "?" list: keys as shown, and the action's string key. */
export const SHORTCUT_LIST: { keys: string[]; label: string }[] = [
  { keys: ["⌘Z"], label: "undo" },
  { keys: ["⇧⌘Z"], label: "redo" },
  { keys: ["P"], label: "pen" },
  { keys: ["H"], label: "highlighter" },
  { keys: ["E"], label: "eraser" },
  { keys: ["X"], label: "examine" },
  { keys: ["[", "]"], label: "width" },
  { keys: ["←", "→"], label: "page" },
  { keys: ["⌘↵"], label: "send" },
  { keys: ["?"], label: "help" },
];

/** True for an element that takes typed text (inputs, textareas, contenteditable). */
export function isTextTarget(el: { tagName?: string; isContentEditable?: boolean; type?: string } | null | undefined): boolean {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? "").toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") return !["button", "checkbox", "radio", "range", "submit", "reset", "file", "color"].includes((el.type ?? "text").toLowerCase());
  return false;
}

/** The action for a key press, or null. Nothing fires while a text field has focus. */
export function shortcutFor(e: KeyLike, textFocused: boolean): ShortcutAction | null {
  if (textFocused) return null;
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (mod && !e.altKey) {
    if (k === "z") return e.shiftKey ? { kind: "redo" } : { kind: "undo" };
    if (k === "y" && e.ctrlKey) return { kind: "redo" };
    if (k === "Enter") return { kind: "send" };
    return null;
  }
  if (e.altKey) return null;
  switch (k) {
    case "p":
      return { kind: "tool", tool: "pen" };
    case "h":
      return { kind: "tool", tool: "highlighter" };
    case "e":
      return { kind: "tool", tool: "eraser" };
    case "x":
      return { kind: "tool", tool: "examine" };
    case "[":
      return { kind: "width", delta: -1 };
    case "]":
      return { kind: "width", delta: 1 };
    case "ArrowLeft":
      return { kind: "page", delta: -1 };
    case "ArrowRight":
      return { kind: "page", delta: 1 };
    case "?":
      return { kind: "help" };
    case "Escape":
      return { kind: "close" };
  }
  return null;
}

/** The page id `delta` steps from the current one, clamped to the ends. */
export function stepPage(pageIds: string[], current: string, delta: number): string | undefined {
  const i = pageIds.indexOf(current);
  if (i < 0) return pageIds[0];
  const j = Math.min(pageIds.length - 1, Math.max(0, i + delta));
  return j === i ? undefined : pageIds[j];
}
