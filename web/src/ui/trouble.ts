// What went wrong with a key or the way to a provider, as words and the one thing to do. The shell shows it in
// the lane with a button; the pop out says it in its line.
import type { KeyName } from "../../../shared/src/protocol.js";
import { PICTURE_KEYS, type Cause, type SpeechTrouble } from "../logic/trouble.js";
import type { Api } from "../net/api.js";
import { causeOf } from "../logic/trouble.js";
import { keyInfo, ks } from "../strings.keys.js";

export interface TroubleWords {
  news: string;
  /** the way out in words, for a place with no button */
  way: string;
  /** the button that is the way out: the Keys screen, or the page where credit is added */
  act?: { keys: true } | { billing: string };
}

export function troubleWords(c: Cause): TroubleWords | null {
  switch (c.what) {
    case "refused":
      return { news: ks.refusedNews(c.key), way: ks.refusedWay, act: { keys: true } };
    case "no_credit":
      return { news: ks.creditNews(c.key), way: ks.creditWay(c.key), act: { billing: keyInfo[c.key].billing } };
    case "down":
      return { news: ks.downNews(c.key), way: ks.downWay };
    case "offline":
      return { news: ks.offlineNews, way: ks.offlineWay };
    case "unknown":
      return null;
  }
}

export function speechWords(t: SpeechTrouble): TroubleWords {
  const then = t.goesOn ? ks.speechOwn : ks.speechOff;
  if (t.what === "no_credit") return { news: `${ks.creditNews(t.key)} ${then}`, way: ks.creditWay(t.key), act: { billing: keyInfo[t.key].billing } };
  return { news: t.what === "missing" ? `${ks.speechOff} ${ks.noSpeech}` : `${ks.refusedNews(t.key)} ${then}`, way: ks.refusedWay, act: { keys: true } };
}

/** Tests the two picture keys on the computer; what it does not answer stays unknown. */
export async function lookAtKeys(api: Pick<Api, "testKey">): Promise<Cause> {
  const one = async (k: KeyName) => {
    try {
      return [k, (await api.testKey(k)).result] as const;
    } catch {
      return null;
    }
  };
  return causeOf(Object.fromEntries((await Promise.all(PICTURE_KEYS.map(one))).filter((x) => x !== null)));
}
