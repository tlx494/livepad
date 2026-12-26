// Web local mode (round 3 F): the Connection the app uses when this browser has no token. Nothing goes
// over the network; drawing, pages and undo are applied to a LocalSession kept in localStorage, and the
// rest (options, speech, Send, Live) calls onNeedsComputer.
import type { ClientMessage, ServerMessage } from "../../../shared/src/protocol.js";
import { LocalSession } from "../logic/local.js";
import { Connection } from "./connection.js";

export class LocalConnection extends Connection {
  /** [m] was dropped: the control that sent it says what it needs. */
  onNeedsComputer: (m: ClientMessage) => void = () => {};

  constructor(
    readonly session: LocalSession,
    private clientId: string,
  ) {
    super({ url: "", token: "", clientId, role: "web" });
    this.state = session.state;
  }

  override start(): void {
    // "connected" to the page itself, so nothing shows an offline line
    this.connected = true;
    const msg: ServerMessage = { v: 1, type: "state", state: this.session.state };
    this.onState(this.session.state, msg);
    this.onConnection(true);
    for (const f of this.listeners) f(true);
  }

  override stop(): void {}

  override reconnectNow(): void {}

  override join(): void {}

  override sendBinary(): void {}

  override get canUndo(): { undo: boolean; redo: boolean } {
    return { undo: this.session.undo.canUndo, redo: this.session.undo.canRedo };
  }

  override send(m: ClientMessage): boolean {
    if (this.session.needsComputer(m)) {
      this.onNeedsComputer(m);
      return false;
    }
    for (const op of this.session.apply(m)) {
      const msg: ServerMessage = { v: 1, type: "op", op, by: this.clientId, rev: this.session.state.rev };
      this.onState(this.session.state, msg);
    }
    return true;
  }
}
