import { describe, expect, it } from "vitest";
import { agentCommand, onComputer, ownGpu, sendShown } from "../src/logic/host-side.js";

describe("what this page can do", () => {
  it("knows the computer itself from another device", () => {
    expect(["localhost", "127.0.0.1", "[::1]", "192.168.1.20", "mac.local"].map((x) => onComputer(x))).toEqual([true, true, true, false, false]);
  });
  it("the command for Claude Code has the port this LivePad really has, and is for the computer itself", () => {
    expect(agentCommand("http://localhost:7777")).toBe("claude mcp add --transport http livepad http://127.0.0.1:7777/mcp");
    expect(agentCommand("http://127.0.0.1:7781/")).toBe("claude mcp add --transport http livepad http://127.0.0.1:7781/mcp");
    // from another device it would be refused, and it is no use there
    expect(agentCommand("http://192.168.1.20:7777")).toBeNull();
    expect(agentCommand("nonsense")).toBeNull();
  });
  it("Send needs a session to send to; an older server keeps it", () => {
    expect(sendShown(null)).toBe(false);
    expect(sendShown({})).toBe(true);
    expect(sendShown({ agentConnected: true })).toBe(true);
    expect(sendShown({ agentConnected: false })).toBe(false);
  });
  it("GPU words and settings are only for a computer that says it has a GPU of its own", () => {
    expect(ownGpu({ ownGpu: true })).toBe(true);
    expect(ownGpu({ ownGpu: false })).toBe(false);
    expect(ownGpu({})).toBe(false);
    expect(ownGpu(null)).toBe(false);
  });
});
