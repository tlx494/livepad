// Plain JSON out of a model reply.

/** The first complete JSON object in the reply (the model may wrap it in a code fence or add a line after it). */
export function readJson(text: string): unknown {
  const a = text.indexOf("{");
  if (a < 0) return undefined;
  let depth = 0;
  let inStr = false;
  for (let i = a; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      try {
        return JSON.parse(text.slice(a, i + 1));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}
