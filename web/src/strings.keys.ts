// The words of the Keys screen, of what goes wrong with a key, and of About. Worded to docs/voice.md, with one
// exception: this table names the three companies whose keys LivePad uses (and the program that Send talks to),
// because nobody can fetch a key from "the AI". No other table may (web/test/wording.test.ts).
import type { KeyName } from "../../shared/src/protocol.js";

/**
 * What a key is for and costs. Prices read 24 December 2026, US$1 = A$1.52.
 * RunPod: p-image-2, speed mode, US$0.006 a picture, three a round
 *   (runpod.io/blog/getting-started-with-pruna-p-image2-on-runpod).
 * Anthropic: Haiku 5.5, US$0.10 in and US$0.50 out a million tokens (platform.claude.com, Pricing);
 *   LivePad's rounds measured at about A$0.001 each (docs/reports/round2-b.md). Credit is bought from US$5.
 * Deepgram: Nova-3 US$0.0048 and key terms US$0.0013 a minute, US$200 free for a new account (deepgram.com/pricing).
 */
export const keyInfo: Record<KeyName, { name: string; use: string; cost: string; how: string; page: string; billing: string }> = {
  runpod: {
    name: "RunPod",
    use: "Makes the pictures.",
    cost: "About A$0.03 for three options.",
    how: "Under API Keys, create one with Read and Write.",
    page: "https://console.runpod.io/user/credentials",
    billing: "https://console.runpod.io/user/billing",
  },
  anthropic: {
    name: "Anthropic",
    use: "Reads the page and your words, then writes what each picture shows.",
    cost: "About A$0.10 for 100 rounds of options.",
    how: "The account needs credit first, US$5 at least (about A$7.60).",
    page: "https://platform.claude.com/settings/keys",
    billing: "https://platform.claude.com/spending/billing",
  },
  deepgram: {
    name: "Deepgram",
    use: "Turns speech into words, from this computer and from a connected phone. Without this key the phone does its own.",
    cost: "About A$0.56 an hour of talk.",
    how: "A new account has US$200 of credit, about A$303.",
    page: "https://console.deepgram.com/",
    billing: "https://console.deepgram.com/",
  },
};

const name = (k: KeyName) => keyInfo[k].name;

export const ks = {
  title: "Keys",
  open: "Keys",
  add: "Add keys",
  intro: "Pictures and speech run on your own accounts, with keys you make there.",
  on: "Pictures are on.",
  needTwo: "Pictures need two keys, RunPod and Anthropic.",
  needOne: (k: KeyName) => `Pictures need one more key, ${name(k)}.`,
  needNew: (k: KeyName) => `Pictures need a new ${name(k)} key.`,
  needCredit: (k: KeyName) => `Pictures need credit on the ${name(k)} account.`,
  optional: "Optional",
  field: (k: KeyName) => `${name(k)} key`,
  get: (k: KeyName) => `Make a key at ${new URL(keyInfo[k].page).host}`,
  save: "Save",
  checking: "Checking",
  ends: (last4: string) => `Ends in ${last4}`,
  test: "Test again",
  remove: "Remove",
  keep: "Keep",
  removes: { runpod: "Pictures stop without it.", anthropic: "Pictures stop without it.", deepgram: "Speech on this computer may stop without it." } as Record<KeyName, string>,
  works: "Works",
  refusedState: "Refused",
  noCreditState: "No credit",
  refused: (k: KeyName) => `Not saved. ${name(k)} refused this key. Copy the whole key and paste it again.`,
  refusedNow: (k: KeyName) => `${name(k)} refuses this key now. Paste a new one.`,
  noCredit: (k: KeyName) => `Saved. The ${name(k)} account has no credit.`,
  noCreditNow: (k: KeyName) => `The ${name(k)} account has no credit.`,
  addCredit: "Add credit",
  unchecked: (k: KeyName) => `Saved, but not checked. ${name(k)} did not answer.`,
  uncheckedNow: (k: KeyName) => `Not checked. ${name(k)} did not answer.`,
  neverChecked: "Not checked yet",
  notAKey: "That is not a key. Paste it without spaces or line breaks.",
  away: "Not saved. The computer is not answering.",
  awayTest: "The computer is not answering.",
  gone: "Key removed",
  elsewhere: "Keys are set on the computer.",
  elsewhereHow: "Open LivePad there, then Settings and Keys.",
  loading: "Asking the computer",
  whereTitle: "What goes where",
  where: [
    "The keys stay in a file on this computer. The phone never gets them.",
    "For each round, Anthropic gets the page and the words you said. RunPod gets the page and a description of the picture to make.",
    "With a Deepgram key, Deepgram gets the sound while the mic is on.",
  ],

  // the first start, and everywhere pictures or speech are off
  hide: "Hide this",
  picturesOff: "Pictures are off without both keys.",
  picturesOffElsewhere: "Pictures are off. Keys are set on the computer.",
  noSpeech: "The mic here needs a Deepgram key.",
  noSpeechPhone: "The mic on a paired phone works without one.",

  // while he draws
  /** what is wrong, then the way out; where a button is beside it, the button is the way out */
  refusedNews: (k: KeyName) => `${name(k)} refused its key.`,
  refusedWay: "Set a new one in Settings, Keys.",
  creditNews: (k: KeyName) => `The ${name(k)} account is out of credit.`,
  creditWay: (k: KeyName) => `Add some at ${new URL(keyInfo[k].page).host}.`,
  downNews: (k: KeyName) => `${name(k)} is not answering.`,
  downWay: "Each new stroke tries again.",
  offlineNews: "The computer has no internet.",
  offlineWay: "Check its connection.",
  troubleElsewhere: "Options are missing. LivePad on the computer shows why.",
  speechOff: "Speech is off.",
  speechOwn: "Speech runs on the computer's own recogniser.",
};

export const about = {
  title: "About",
  open: "About LivePad",
  version: "Version",
  look: "Check for a newer version",
  looking: "Checking",
  newest: "No newer version",
  available: (v: string) => `${v} is available`,
  noAnswer: "danielodea.com did not answer.",
  site: "danielodea.com/livepad",
  asks: "Settings asks danielodea.com for the newest version number once a day. Nothing about you or your drawings goes with it.",
  licences: "Open source licences",
  licencesOf: (n: number) => `${n} open source parts are inside LivePad.`,
  licencesFailed: "The list did not load. Close this and open it again.",
  noText: "The licence text is on the part's own page.",
  groups: { app: "The page", server: "The server" } as Record<string, string>,
  desktopMore: "The desktop app has a few more parts. Its menu lists them all under Open source licences."
};

/** The line in Settings that connects Claude Code. Its command names the program, so its words are in this table. */
export const agent = {
  title: "Claude Code",
  how: "Run this once in a terminal on this computer. Send is in LivePad while Claude Code is connected.",
  copy: "Copy",
  copied: "Copied",
};
