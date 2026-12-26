// Round 8 (W): is a Claude Code session connected right now (SessionState.agentConnected)?
//
// An MCP session over HTTP has no end of its own: a session that is killed never says goodbye, and its server
// object stays. What does tell is its requests. A living session holds one open (the event stream, or a
// livepad_wait) or pings every 15 s (mcp/stdio.ts). So a session counts while a request of it is open, and for
// `graceMs` after the last one ended. One that says goodbye (DELETE) is gone at once.

/** Longer than the bridge's 15 s between pings. */
export const AGENT_GRACE_MS = 20_000;

interface Seen {
  open: number;
  timer?: ReturnType<typeof setTimeout>;
}

export class AgentPresence {
  private seen = new Map<string, Seen>();
  private was = false;
  onChange: (connected: boolean) => void = () => {};

  constructor(private graceMs = AGENT_GRACE_MS) {}

  get connected(): boolean {
    return this.seen.size > 0;
  }

  /** A request of session [id] began; call the result when its socket closes, however that happened. */
  enter(id: string): () => void {
    const s = this.seen.get(id) ?? { open: 0 };
    clearTimeout(s.timer);
    s.open++;
    this.seen.set(id, s);
    this.tell();
    let left = false;
    return () => {
      if (left || this.seen.get(id) !== s) return;
      left = true;
      if (--s.open > 0) return;
      s.timer = setTimeout(() => this.end(id), this.graceMs);
      s.timer.unref?.();
    };
  }

  /** The session said goodbye. */
  end(id: string): void {
    clearTimeout(this.seen.get(id)?.timer);
    this.seen.delete(id);
    this.tell();
  }

  close(): void {
    this.onChange = () => {};
    for (const id of [...this.seen.keys()]) this.end(id);
  }

  private tell(): void {
    if (this.was === this.connected) return;
    this.was = this.connected;
    this.onChange(this.was);
  }
}
