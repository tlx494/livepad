import { describe, expect, it } from "vitest";
import { Caffeinate } from "../../src/net/caffeinate.js";

describe("Caffeinate", () => {
  it("runs one child while clients are connected and stops it when the last leaves", async () => {
    const c = new Caffeinate(true, () => {}, ["/bin/sleep", "30"]);
    c.clients(1);
    expect(c.running).toBe(true);
    c.clients(2);
    expect(c.running).toBe(true);
    c.clients(0);
    expect(c.running).toBe(false);
  });
  it("does nothing when disabled", () => {
    const c = new Caffeinate(false);
    c.clients(3);
    expect(c.running).toBe(false);
  });
});
