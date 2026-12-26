/** Session clock offset from ping round trips; keeps the lowest-RTT sample. */
export class ClockSync {
  offset = 0;
  rtt = Infinity;

  /** sentMono/recvMono: performance.now() at send and receive; serverT: the pong's server time. */
  sample(sentMono: number, recvMono: number, serverT: number): void {
    const rtt = recvMono - sentMono;
    if (rtt < 0 || rtt >= this.rtt) return;
    this.rtt = rtt;
    this.offset = serverT - (sentMono + recvMono) / 2;
  }

  /** Rough offset from a one-way `clock` message, used until a ping comes back. */
  rough(recvMono: number, serverT: number): void {
    if (this.rtt === Infinity) this.offset = serverT - recvMono;
  }

  toSession(mono: number): number {
    return mono + this.offset;
  }

  now(): number {
    return Math.round(this.toSession(performance.now()));
  }
}
