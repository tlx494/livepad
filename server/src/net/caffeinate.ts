// Keeps the Mac awake (`caffeinate -i`) while at least one client is connected.
import { spawn, type ChildProcess } from "node:child_process";

export class Caffeinate {
  private child: ChildProcess | undefined;

  constructor(
    private enabled: boolean,
    private log: (m: string) => void = () => {},
    private cmd: [string, ...string[]] = ["/usr/bin/caffeinate", "-i"],
  ) {}

  get running(): boolean {
    return this.child !== undefined;
  }

  clients(n: number): void {
    if (!this.enabled) return;
    if (n > 0 && !this.child) {
      const [bin, ...args] = this.cmd;
      const child = spawn(bin, args, { stdio: "ignore" });
      child.on("error", (e) => this.log(`caffeinate: ${e.message}`));
      child.on("exit", () => {
        if (this.child === child) this.child = undefined;
      });
      this.child = child;
    } else if (n === 0 && this.child) {
      this.child.kill();
      this.child = undefined;
    }
  }
}
