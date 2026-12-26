// Which providers a server runs with. Real ones whenever their key files are in the config folder,
// whatever started the server (the LaunchAgent, the Mac app's own copy, a terminal). Stubs only when
// asked for by name: LIVEPAD_IMAGEGEN=stub, LIVEPAD_DIRECTOR=stub. With a key missing the server
// makes no pictures and says so (SessionState.picturesAvailable); it never shows a placeholder.
import type { Config } from "../config.js";
import { HaikuCleanup, loadCleanupSettings, type CleanupModel } from "./cleanup-haiku.js";
import { HaikuDirector, loadHaikuSettings } from "./director-haiku.js";
import { HaikuMood } from "./mood-haiku.js";
import { loadRunpodSettings, readGpuConfig } from "./runpod.js";
import { RunpodImageGen } from "./runpod-imagegen.js";
import { loadPublicRunpodSettings, PublicRunpodImageGen } from "./runpod-public.js";
import { makeStt } from "./stt-select.js";
import { StubDirector, StubImageGen, StubStt } from "./stub.js";
import type { Director, GenImage, ImageGen, MoodReader, Stt } from "./types.js";

export interface Providers {
  director: Director;
  imageGen: ImageGen;
  stt: Stt;
  /** speech cleanup on each final (round 3 C); none = raw finals */
  cleanup?: CleanupModel;
  /** reads the mood and the sliders (round 5 G); none = no mood sliders */
  mood?: MoodReader;
}

const missing = () => Promise.reject(new Error("no image generator is set up on this computer"));

/** No key for the pictures: never asked, because the runner makes no rounds (RoundRunner.available). */
export class NoImageGen implements ImageGen {
  readonly name = "none";
  generate(): Promise<GenImage>[] {
    return [];
  }
  refine(): Promise<GenImage> {
    return missing();
  }
  inpaint(): Promise<GenImage> {
    return missing();
  }
}

export class NoDirector implements Director {
  readonly name = "none";
  direct(): ReturnType<Director["direct"]> {
    return Promise.reject(new Error("no director is set up on this computer"));
  }
}

/** Pictures need both: the image model and the AI that writes its prompts. */
export function picturesAvailable(p: Pick<Providers, "director" | "imageGen">): boolean {
  return p.imageGen.name !== "none" && p.director.name !== "none";
}

/** The pictures come from a GPU of the owner's own: it has to warm up. A public model has nothing to warm. */
export function ownGpu(p: Pick<Providers, "imageGen">): boolean {
  return p.imageGen.warm !== undefined;
}

export function stubProviders(cfg: Config): Providers {
  const img = cfg.prices.imageGen.stub ?? { live: 0, refine: 0, inpaint: 0 };
  return {
    director: new StubDirector(cfg.prices.director.stub ?? 0),
    imageGen: new StubImageGen(cfg.stubDelayMs, img),
    stt: new StubStt(),
  };
}

export function makeProviders(cfg: Config, log: (m: string) => void = console.log): Providers {
  const want = cfg.providers;
  const stubs = stubProviders(cfg);
  /** the real thing, or undefined with one line in the log when its key is missing */
  const real = <T>(what: string, make: () => T): T | undefined => {
    try {
      return make();
    } catch (e) {
      log(`${what} off: ${(e as Error).message}`);
      return undefined;
    }
  };
  const { model, effort, maxTokens, timeoutMs } = cfg.director;
  const stubDirector = want.director === "stub";
  const imageGen: ImageGen =
    want.imageGen === "stub"
      ? stubs.imageGen
      : (real("pictures", () =>
          readGpuConfig(cfg.configDir)
            ? new RunpodImageGen(loadRunpodSettings(cfg.configDir))
            : new PublicRunpodImageGen(loadPublicRunpodSettings(cfg.configDir)),
        ) ?? new NoImageGen());
  const p: Providers = {
    stt: makeStt(cfg, log),
    imageGen,
    director: stubDirector ? stubs.director : (real("director", () => new HaikuDirector(loadHaikuSettings(cfg.configDir, { model, effort, maxTokens, timeoutMs }))) ?? new NoDirector()),
  };
  const mood = stubDirector ? undefined : real("mood sliders", () => new HaikuMood(loadHaikuSettings(cfg.configDir, { model })));
  if (mood) p.mood = mood;
  const cleanup = want.cleanup === "haiku" ? real("speech cleanup", () => new HaikuCleanup(loadCleanupSettings(cfg.configDir))) : undefined;
  if (cleanup) p.cleanup = cleanup;
  return p;
}
