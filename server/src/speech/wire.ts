// Builds the transcript cleaner from the server's parts (round 3 C): the project's
// names store for terms and looks, the budget guard for spend, the settings switch.
import type { ServerSettings } from "../../../shared/src/protocol.js";
import type { Config } from "../config.js";
import type { BudgetGuard } from "../live/budget.js";
import { namesFor } from "../names/store.js";
import type { CleanupModel } from "../providers/cleanup-haiku.js";
import type { Session } from "../session/session.js";
import { CLEANER_DEFAULTS, TranscriptCleaner } from "./cleaner.js";

/** The speechCleanup setting, on unless set to false. */
export function cleanupOn(settings: ServerSettings): boolean {
  return settings.speechCleanup !== false;
}

export function makeCleaner(cfg: Config, model: CleanupModel, enabled: () => boolean, budget: BudgetGuard, log: (m: string) => void): TranscriptCleaner {
  const names = namesFor(cfg);
  return new TranscriptCleaner(model, {
    ...CLEANER_DEFAULTS,
    enabled,
    context: (project) => ({
      terms: names.hints(project),
      names: names.list(project).map((n) => (n.looks ? { name: n.name, looks: n.looks } : { name: n.name })),
    }),
    charge: (s, aud) => budget.charge(s as Session, aud),
    log,
  });
}
