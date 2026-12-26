// HTTP side of the protocol (protocol.md "HTTP", v1.1): sessions, rounds,
// exports, references, settings and names. Token as a Bearer header; image
// URLs carry it as a query parameter because <img> cannot send headers.
import type { KeyCheckResult, KeyName, KeysStatusResponse, KeyStatusLocal, NameEntry, Round, ServerSettings, SessionSummary, TrashItem } from "../../../shared/src/protocol.js";
import { renewToken, tokenNow } from "../logic/token.js";
import { parseServerSettings, parseSessionSummaries } from "../../../shared/src/validate.js";

export type { NameEntry, ServerSettings, SessionSummary };

export type ExportLayers = "all" | "ink" | "image";

export interface SpeechUsage {
  since: string | null;
  monthHours: number;
  monthAud: number;
  hoursPerDay: number;
  creditLeftAud: number;
  daysLeft: number | null;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
  ) {
    super(`HTTP ${status} ${path}`);
  }
}

/** What became of a key that was sent to be saved; "bad" is text that cannot be a key. */
export type KeySaved = { result: KeyCheckResult; key: KeyStatusLocal } | { result: "bad" };

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class Api {
  constructor(
    private baseUrl: string,
    private token: string,
    private fetcher: FetchLike = (u, i) => fetch(u, i),
  ) {}

  private async req(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${tokenNow(this.token)}`);
    const r = await this.fetcher(this.baseUrl + path, { ...init, headers });
    if (!r.ok) throw new HttpError(r.status, path);
    return r;
  }

  private async json<T>(path: string, init: RequestInit = {}): Promise<T> {
    return (await (await this.req(path, init)).json()) as T;
  }

  private send(method: string, body: unknown): RequestInit {
    return { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } };
  }

  /** URL for an <img>, with the token in the query. */
  url(path: string): string {
    return `${this.baseUrl}${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(tokenNow(this.token))}`;
  }

  /** An image path from the protocol: relative to the session dir, or an absolute route. */
  imageUrl(sessionId: string, rel: string): string {
    if (rel.startsWith("/")) return this.url(rel);
    return this.url(`/img/${sessionId}/${rel.split("/").map(encodeURIComponent).join("/")}`);
  }

  async sessions(): Promise<SessionSummary[]> {
    const r = parseSessionSummaries(await this.json<unknown>("/api/sessions"));
    if (!r.ok) throw new Error(r.error);
    return r.value;
  }

  createSession(title: string, project?: string): Promise<{ id: string }> {
    return this.json("/api/sessions", this.send("POST", project ? { title, project } : { title }));
  }

  async updateSession(id: string, patch: { title?: string; project?: string }): Promise<void> {
    await this.req(`/api/sessions/${id}`, this.send("PATCH", patch));
  }

  async deleteSession(id: string): Promise<void> {
    await this.req(`/api/sessions/${id}`, { method: "DELETE" });
  }

  async computerName(): Promise<string> {
    return (await this.json<{ computerName?: string }>("/healthz")).computerName ?? "";
  }

  /** Round 5: a full copy named "<title> copy". */
  duplicateSession(id: string): Promise<SessionSummary> {
    return this.json(`/api/sessions/${id}/duplicate`, { method: "POST" });
  }

  async restoreSession(id: string): Promise<void> {
    await this.req(`/api/sessions/${id}/restore`, { method: "POST" });
  }

  trash(): Promise<TrashItem[]> {
    return this.json("/api/trash");
  }

  /** Out of the trash, for good. */
  async forgetSession(id: string): Promise<void> {
    await this.req(`/api/trash/${id}`, { method: "DELETE" });
  }

  /** Round 5: a picture for a page; its path goes into image.add. */
  addImage(sessionId: string, body: Blob): Promise<{ image: string; width: number; height: number }> {
    return this.json(`/api/sessions/${sessionId}/images`, { method: "POST", body, headers: { "content-type": body.type || "application/octet-stream" } });
  }

  async rounds(sessionId: string, pageId: string, opts: { limit?: number; before?: number } = {}): Promise<Round[]> {
    const q = new URLSearchParams({ pageId });
    if (opts.limit) q.set("limit", String(opts.limit));
    if (opts.before !== undefined) q.set("before", String(opts.before));
    return (await this.json<{ rounds: Round[] }>(`/api/sessions/${sessionId}/rounds?${q}`)).rounds;
  }

  pageThumbUrl(sessionId: string, pageId: string, bust = ""): string {
    return this.url(`/api/sessions/${sessionId}/pages/${pageId}/thumb.jpg${bust ? `?v=${encodeURIComponent(bust)}` : ""}`);
  }

  exportUrl(sessionId: string, pageId: string, layers: ExportLayers, long = 2048): string {
    return this.url(`/api/sessions/${sessionId}/pages/${pageId}/export.png?layers=${layers}&long=${long}`);
  }

  async exportBlob(sessionId: string, pageId: string, layers: ExportLayers, long = 2048): Promise<Blob> {
    return (await this.req(`/api/sessions/${sessionId}/pages/${pageId}/export.png?layers=${layers}&long=${long}`)).blob();
  }

  /** Hours and AUD of Deepgram speech so far, and how long the credit lasts. */
  async speechUsage(): Promise<SpeechUsage> {
    return this.json<SpeechUsage>("/api/usage/speech");
  }

  // ---- keys (round 8, protocol.md "user-supplied API keys"): a key goes out in one request body and never comes back ----

  keys(): Promise<KeysStatusResponse> {
    return this.json("/api/keys", { cache: "no-store" });
  }

  async putKey(name: KeyName, key: string): Promise<KeySaved> {
    const path = `/api/keys/${name}`;
    const r = await this.fetcher(this.baseUrl + path, { ...this.send("PUT", { key }), headers: { "content-type": "application/json", authorization: `Bearer ${tokenNow(this.token)}` } });
    if (r.status === 400) return { result: "bad" };
    // 422: refused by the provider, so not saved
    if (!r.ok && r.status !== 422) throw new HttpError(r.status, path);
    return (await r.json()) as KeySaved;
  }

  testKey(name: KeyName): Promise<{ result: KeyCheckResult; key: KeyStatusLocal }> {
    return this.json(`/api/keys/${name}/test`, this.send("POST", {}));
  }

  removeKey(name: KeyName): Promise<{ key: KeyStatusLocal }> {
    return this.json(`/api/keys/${name}`, { method: "DELETE" });
  }

  /** Every other device has to pair again; this browser goes on with the new key. */
  async unpairAll(): Promise<void> {
    renewToken((await this.json<{ token: string }>("/api/unpair", { method: "POST" })).token);
  }

  async settings(): Promise<ServerSettings> {
    const r = parseServerSettings(await this.json<unknown>("/api/settings"));
    if (!r.ok) throw new Error(r.error);
    return r.value;
  }

  async putSettings(patch: Partial<ServerSettings>): Promise<ServerSettings> {
    const r = parseServerSettings(await this.json<unknown>("/api/settings", this.send("PUT", patch)));
    if (!r.ok) throw new Error(r.error);
    return r.value;
  }

  async names(project: string): Promise<NameEntry[]> {
    const r = await this.json<{ names: NameEntry[] } | NameEntry[]>(`/api/projects/${encodeURIComponent(project)}/names`);
    return Array.isArray(r) ? r : r.names;
  }

  async putNames(project: string, names: NameEntry[]): Promise<NameEntry[]> {
    const r = await this.json<{ names: NameEntry[] } | NameEntry[] | null>(`/api/projects/${encodeURIComponent(project)}/names`, this.send("PUT", { names }));
    return Array.isArray(r) ? r : (r?.names ?? names);
  }

  async putNameImage(project: string, name: string, body: Blob): Promise<void> {
    await this.req(this.nameImagePath(project, name), { method: "POST", body, headers: { "content-type": body.type || "application/octet-stream" } });
  }

  /** Not in protocol v1.1 yet (requested from builder B); throws HttpError 404/405 until it exists. */
  async deleteNameImage(project: string, name: string): Promise<void> {
    await this.req(this.nameImagePath(project, name), { method: "DELETE" });
  }

  nameImagePath(project: string, name: string): string {
    return `/api/projects/${encodeURIComponent(project)}/names/${encodeURIComponent(name)}/image`;
  }

  nameImageUrl(project: string, name: string, bust = ""): string {
    return this.url(this.nameImagePath(project, name) + (bust ? `?v=${encodeURIComponent(bust)}` : ""));
  }
}
