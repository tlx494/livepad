import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../../src/config.js";
import { namesFor } from "../../src/names/store.js";
import { SessionStore } from "../../src/session/store.js";
import { buildKeyterms, packetTerms, speakable, speechContext } from "../../src/speech/keyterms.js";
import { tempDir } from "../tmp.js";

describe("speakable", () => {
  it("turns a file name into the words he would say", () => {
    expect(speakable("InkCanvasView.kt")).toBe("Ink Canvas View");
    expect(speakable("stroke-handoff.test.ts")).toBe("stroke handoff test");
    expect(speakable("names_store.ts")).toBe("names store");
    expect(speakable("HTTPServer.ts")).toBe("HTTP Server");
  });
});

describe("packetTerms", () => {
  it("finds the files a packet names and leaves out LivePad's own pictures and ids", () => {
    const md = [
      "# LivePad packet 3",
      "Note with Send: match InkCanvasView.kt and web/src/hero-banner.tsx",
      "Reference image (what he drew over): /x/data/ses_1/refs/ref_ab12cd.png",
      '- 10:00:01 (4 s before Send): "like trainYard.png, and danielodea.com"',
      "- slot 0 opt_99zz ready live: a flour barrow -> /x/data/ses_1/gens/opt_99zz.jpg",
      "- /x/data/ses_1/packets/3/markup.png: blank paper",
      "- /x/data/ses_1/packets/3/packet.md: this text.",
    ].join("\n");
    expect(packetTerms(md)).toEqual(["Ink Canvas View", "hero banner", "train Yard"]);
  });
});

describe("buildKeyterms", () => {
  it("puts names first, then the glossary, the project and the packet's files, without repeats", () => {
    expect(buildKeyterms({ names: ["Reedmen", "Meg Berry"], glossary: ["meg berry", "cake stand"], project: "market-day", files: ["Ink Canvas View", "Cake Stand"] })).toEqual([
      "Reedmen",
      "Meg Berry",
      "cake stand",
      "market day",
      "Ink Canvas View",
    ]);
  });
});

describe("speechContext", () => {
  it("reads the session's project now, so a name added or a packet sent shows on the next call", () => {
    const dir = tempDir("livepad-kt-");
    const cfg = defaultConfig({ LIVEPAD_DATA_DIR: dir, LIVEPAD_CONFIG_DIR: dir });
    const s = new SessionStore(dir).create({ title: "t", project: "market-day" });
    const before = speechContext(cfg, s);
    expect(before.hints).toContain("Reedmen");
    expect(before.keyterms).toContain("flour barrow");
    expect(before.keyterms).not.toContain("Lamplighter");
    namesFor(cfg).set("market-day", "Lamplighter");
    mkdirSync(join(s.dir, "packets", "1"), { recursive: true });
    writeFileSync(join(s.dir, "packets", "1", "packet.md"), "Note with Send: see TrainYard.cs\n");
    writeFileSync(join(s.dir, "packets", "1", "meta.json"), "{}");
    const after = speechContext(cfg, s);
    expect(after.hints).toContain("Lamplighter");
    expect(after.keyterms).toContain("Lamplighter");
    expect(after.keyterms).toContain("Train Yard");
    // file names help recognition only: the near-miss correction keeps to names
    expect(after.hints).not.toContain("Train Yard");
  });
  it("is empty without a project", () => {
    const dir = tempDir("livepad-kt-");
    const s = new SessionStore(dir).create({ title: "t" });
    expect(speechContext(defaultConfig({ LIVEPAD_DATA_DIR: dir, LIVEPAD_CONFIG_DIR: dir }), s)).toEqual({ hints: [], keyterms: [] });
  });
});
