// "How much to change", 0 to 100, as the image model feels it (round 5 G). Measured on klein
// (docs/reports/round5-g.md): what the prompt says moves the picture most; the size of the sketch it
// gets as a reference decides how much of the drawn layout survives; the closing sentence the least.
// So an amount sets three things: what the director is asked to write (director-haiku.ts), the
// references here, and the closing sentence.

export type Band = "same" | "finish" | "free" | "new";

export function band(amount: number): Band {
  return amount < 30 ? "same" : amount < 60 ? "finish" : amount < 85 ? "free" : "new";
}

const NO_MARKUP = "no sketch lines, boxes, labels or markup";
/** The first is the sentence every prompt ended with up to round 4. */
const CLOSINGS = {
  sketch: {
    same: `Keep the sketch's layout and composition; render a clean finished image with ${NO_MARKUP}.`,
    finish: `Keep the sketch's main shapes and where they sit; a rich finished picture with ${NO_MARKUP}.`,
    free: `The sketch is the idea, not the layout: a full finished picture with ${NO_MARKUP}.`,
    new: `A full finished picture, composed afresh, with ${NO_MARKUP}.`,
  },
  picture: {
    same: "Keep everything else in this picture exactly as it is: the same framing, colours and light, with no sketch lines or markup.",
    finish: "Keep this picture's subject and framing; a finished picture with no sketch lines or markup.",
    free: "Show clearly what is described here, also where it differs from this picture: a full finished picture with no sketch lines or markup.",
    new: "A full finished picture, composed afresh, with no sketch lines or markup.",
  },
} satisfies Record<string, Record<Band, string>>;
/** The same picture with its mood moved by a slider: "the same colours and light" would undo it. */
const SAME_MOVED = "Keep the same subject, pose and framing as this picture; its light, colours and weather follow the new mood, with no sketch lines or markup.";

/** onPicture: a picked option or a pushed reference is under the ink. moved: he asked for another mood. */
export function closing(amount: number, onPicture = false, moved = false): string {
  if (onPicture && moved && band(amount) === "same") return SAME_MOVED;
  return CLOSINGS[onPicture ? "picture" : "sketch"][band(amount)];
}

/** what `same` said up to round 5: it held the pose he had asked to change; designs made then still carry it */
const SAME_BEFORE = "Keep everything else in this picture exactly as it is: the same subject, pose, framing, colours and light, with no sketch lines or markup.";

/** up to round 5 `free` sent the subject away even when he had only asked it to do something else */
const FREE_BEFORE = "Take this picture's subject somewhere new: a full finished picture with no sketch lines or markup.";

const ALL = [SAME_BEFORE, FREE_BEFORE, ...Object.values(CLOSINGS.sketch), ...Object.values(CLOSINGS.picture), SAME_MOVED];

/** A prompt without its closing sentence. */
export function body(prompt: string): string {
  const p = prompt.trim();
  const c = ALL.find((x) => p.endsWith(x));
  return c ? p.slice(0, -c.length).trim() : p;
}

/** The prompt with the closing sentence of this amount (replacing any it had). */
export function close(prompt: string, amount: number, onPicture = false, moved = false): string {
  return `${body(prompt).replace(/[\s.]*$/, "")}. ${closing(amount, onPicture, moved)}`;
}

const OTHER_LIGHT = ["in low evening light, as a gouache painting", "early on a clear morning, as a photograph", "at night with one warm lamp, as a film still"];
const OTHER_PLACE = ["seen from far away in a wide landscape, as an oil painting", "as a small thing somebody made by hand, on a workbench, photographed close up", "a hundred years ago, as a linocut in three colours"];
/** A prompt for a slot the director left out: option 0's, taken another way, so no two options are the same picture. */
export function variation(prompt: string, slot: number, amount: number, onPicture = false, moved = false): string {
  const b = band(amount);
  if (b === "same") return close(prompt, amount, onPicture, moved);
  const list = b === "finish" ? OTHER_LIGHT : OTHER_PLACE;
  return close(`${body(prompt).replace(/[\s.]*$/, "")}; this time ${list[slot % list.length]}`, amount, onPicture, moved);
}

export interface RefPlan {
  /** long side the page (sketch, over the picked picture if there is one) is sent at; 0 = not sent */
  page: number;
  /** send the picked or pushed picture without the ink as a second reference */
  picture: boolean;
}

/** What the image model gets to look at. A smaller page keeps the idea and loses the layout. */
export function refPlan(amount: number, slot: number, onPicture = false): RefPlan {
  const b = band(amount);
  if (b === "same") return { page: 512, picture: onPicture };
  if (b === "finish") return { page: 512, picture: false };
  if (b === "free") return { page: onPicture ? 256 : 160, picture: false };
  // the first option keeps a trace of the drawing, so one of them always recalls it
  return { page: slot === 0 || onPicture ? 128 : 0, picture: false };
}
