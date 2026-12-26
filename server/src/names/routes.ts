// The four names routes (docs/protocol.md, v1.1 HTTP), token-gated like every /api route:
//   GET  /api/projects/<project>/names                 -> { names: NameEntry[] }
//   PUT  /api/projects/<project>/names { names }       -> { names: NameEntry[] } (the list after the change)
//   POST /api/projects/<project>/names/<name>/image    (image bytes) -> { name: NameEntry }
//   GET  /api/projects/<project>/names/<name>/image    -> image/png
//   DELETE /api/projects/<project>/names/<name>/image  -> { name: NameEntry } (picture removed, name kept; 404 unknown name)
// app.ts calls namesRoutes() once in route(); it answers true when it handled the request.
import { createReadStream } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { strings } from "../strings.js";
import { namesFor, validProject } from "./store.js";

const ROUTE = /^\/api\/projects\/([^/]+)\/names(?:\/([^/]+)\/image)?$/;

function send(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "content-type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    let n = 0;
    req.on("data", (c: Buffer) => {
      n += c.length;
      if (n > limit) {
        fail(new Error("body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => ok(Buffer.concat(chunks)));
    req.on("error", fail);
  });
}

export async function namesRoutes(
  cfg: { dataDir: string; stt: { glossaryDir: string } },
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  authed: boolean,
): Promise<boolean> {
  const m = ROUTE.exec(url.pathname);
  if (!m) return false;
  if (!authed) return send(res, 401, strings.forbidden), true;
  let project: string;
  let name: string | undefined;
  try {
    project = decodeURIComponent(m[1]!);
    name = m[2] === undefined ? undefined : decodeURIComponent(m[2]);
  } catch {
    return send(res, 400, strings.namesBad), true;
  }
  if (!validProject(project)) return send(res, 400, strings.namesBad), true;
  const store = namesFor(cfg);
  try {
    if (name === undefined) {
      if (req.method === "GET") return send(res, 200, { names: store.list(project) }), true;
      if (req.method === "PUT") {
        const b = JSON.parse((await readBody(req, 256 * 1024)).toString("utf8") || "{}") as { names?: unknown };
        return send(res, 200, { names: store.put(project, b.names) }), true;
      }
    } else {
      if (req.method === "GET" || req.method === "HEAD") {
        const p = store.imagePath(project, name);
        if (!p) return send(res, 404, strings.notFound), true;
        res.writeHead(200, { "content-type": "image/png", "cache-control": "no-cache" });
        if (req.method === "HEAD") res.end();
        else createReadStream(p).on("error", () => res.destroy()).pipe(res);
        return true;
      }
      if (req.method === "DELETE") {
        const e = store.clearImage(project, name);
        return e ? send(res, 200, { name: e }) : send(res, 404, strings.notFound), true;
      }
      if (req.method === "POST" || req.method === "PUT") {
        const bytes = await readBody(req, 32 * 1024 * 1024);
        if (bytes.length === 0) return send(res, 400, strings.namesBad), true;
        return send(res, 200, { name: await store.setImage(project, name, bytes) }), true;
      }
    }
  } catch (e) {
    return send(res, 400, `${strings.namesBad}: ${(e as Error).message}`), true;
  }
  return send(res, 405, strings.notFound), true;
}
