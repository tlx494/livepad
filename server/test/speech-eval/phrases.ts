// Eval phrases for speech cleanup (round 3 C). `say` reads `text`; `want` is what the
// transcript should show after cleanup. kind "plain" must come through unchanged.
export interface Phrase {
  id: string;
  kind: "correction" | "filler" | "name" | "plain";
  project: "market-day" | "website";
  text: string;
  want: string;
}

export const PHRASES: Phrase[] = [
  { id: "c1", kind: "correction", project: "website", text: "Ableton Live, sorry, Ableton Link.", want: "Ableton Link" },
  { id: "c2", kind: "correction", project: "website", text: "Make it red, no, blue.", want: "Make it blue" },
  { id: "c3", kind: "correction", project: "market-day", text: "Draw a cat, scratch that, a dog.", want: "Draw a dog" },
  { id: "c4", kind: "correction", project: "market-day", text: "Put the Gardener, no wait, the Juggling Woman on the bench.", want: "Put the Juggling Woman on the bench" },
  { id: "c5", kind: "correction", project: "website", text: "Make the sky orange, I mean purple.", want: "Make the sky purple" },
  { id: "c6", kind: "correction", project: "website", text: "Move the navbar to the left, sorry, to the right.", want: "Move the navbar to the right" },
  { id: "c7", kind: "correction", project: "market-day", text: "Three windows, actually, four windows on the shop front.", want: "Four windows on the shop front" },
  { id: "c8", kind: "correction", project: "website", text: "The hero image should be wide, sorry, tall.", want: "The hero image should be tall" },
  { id: "f1", kind: "filler", project: "market-day", text: "Um, make the arm much longer.", want: "Make the arm much longer" },
  { id: "f2", kind: "filler", project: "market-day", text: "Uh, the the apron needs a narrow front pocket.", want: "The apron needs a narrow front pocket" },
  { id: "f3", kind: "filler", project: "market-day", text: "Make the, the lamp glow brighter.", want: "Make the lamp glow brighter" },
  { id: "f4", kind: "filler", project: "website", text: "Er, can you add, um, more stars.", want: "Can you add more stars" },
  { id: "f5", kind: "filler", project: "market-day", text: "Give it a, you know, crusty look.", want: "Give it a crusty look" },
  { id: "f6", kind: "filler", project: "website", text: "The footer is, uh, too tall.", want: "The footer is too tall" },
  { id: "n1", kind: "name", project: "market-day", text: "Meg Berry should ride next to the Reedmen.", want: "Meg Berry should ride next to the Reedmen" },
  { id: "n2", kind: "name", project: "market-day", text: "Make the flour barrow smaller.", want: "Make the flour barrow smaller" },
  { id: "n3", kind: "name", project: "website", text: "Add Marblefall to the homepage.", want: "Add Marblefall to the homepage" },
  // as the engine writes a name it has never heard: ordinary words (the cleaner's rule is the term's own spelling, so also for one of them)
  { id: "n4", kind: "name", project: "market-day", text: "Make the reed men taller and thinner.", want: "Make the Reedmen taller and thinner" },
  { id: "n5", kind: "name", project: "market-day", text: "Um, put a reed man behind the, the bakery.", want: "Put a Reedmen behind the bakery" },
  { id: "p1", kind: "plain", project: "market-day", text: "This should be much longer.", want: "This should be much longer" },
  { id: "p2", kind: "plain", project: "market-day", text: "A big toothy grin.", want: "A big toothy grin" },
  { id: "p3", kind: "plain", project: "market-day", text: "No shadows on the table.", want: "No shadows on the table" },
  { id: "p4", kind: "plain", project: "website", text: "Actually it looks fine, leave it.", want: "Actually it looks fine, leave it" },
  { id: "p5", kind: "plain", project: "market-day", text: "Make the whole thing darker and moodier.", want: "Make the whole thing darker and moodier" },
  { id: "p6", kind: "plain", project: "website", text: "Sorry, can you make it bigger?", want: "Sorry, can you make it bigger" },
  { id: "p7", kind: "plain", project: "market-day", text: "The van should be much longer than the stall.", want: "The van should be much longer than the stall" },
];

const NUMBERS: Record<string, string> = { "1": "one", "2": "two", "3": "three", "4": "four", "5": "five", "6": "six", "7": "seven", "8": "eight", "9": "nine", "10": "ten" };

/** Compare text without case, punctuation or the digits-versus-words choice of the engine. */
export const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' ]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => NUMBERS[w] ?? w)
    .join(" ");

/**
 * What the Apple engine heard from Karen's voice (stt-finals.json, 2026-12-11) and what a right
 * cleanup of exactly that gives (any of the list). This scores the cleanup step on real engine
 * output, engine mistakes and all; `want` above scores the whole chain.
 */
export const HEARD: Record<string, { raw: string; want: string[] }> = {
  c1: { raw: "Ablage and Liv, sorry, Abge and Ling.", want: ["Abge and Ling"] },
  c2: { raw: "Make a red, no blue.", want: ["Make a blue"] },
  c3: { raw: "Draw a cat, scratch that, a dog.", want: ["Draw a dog"] },
  c4: { raw: "Could the Gardener, no wait? The Juggling Woman on the bench.", want: ["Could the Juggling Woman on the bench"] },
  c5: { raw: "Make the sky orange. I mean purple.", want: ["Make the sky purple"] },
  c6: { raw: "Move the Neva to the left, sorry, to the right.", want: ["Move the Neva to the right", "Move the navbar to the right"] },
  c7: { raw: "3 windows, actually, 4 windows on the shop front.", want: ["4 windows on the shop front"] },
  c8: { raw: "The hero image should be wide, sorry, tall.", want: ["The hero image should be tall"] },
  f1: { raw: "make the arm much longer.", want: ["make the arm much longer"] },
  f2: { raw: "Yeah, the apron needs a narrow front packet.", want: ["Yeah, the apron needs a narrow front packet", "the apron needs a narrow front packet"] },
  f3: { raw: "Make the lamp glow brighter.", want: ["Make the lamp glow brighter"] },
  f4: { raw: "Yeah, can you add more stars?", want: ["Yeah, can you add more stars", "can you add more stars"] },
  f5: { raw: "Give away, you know, crusty look.", want: ["Give away crusty look"] },
  f6: { raw: "The footer is uh, too tall.", want: ["The footer is too tall"] },
  n1: { raw: "Meg Berry should ride next to the Reedmen.", want: ["Meg Berry should ride next to the Reedmen"] },
  n2: { raw: "Make the flour barrow smaller.", want: ["Make the flour barrow smaller"] },
  n3: { raw: "Add Marblefall to the homepage.", want: ["Add Marblefall to the homepage"] },
  p1: { raw: "This should be much longer.", want: ["This should be much longer"] },
  p2: { raw: "A big toothy green.", want: ["A big toothy green"] },
  p3: { raw: "No shadows on the table.", want: ["No shadows on the table"] },
  p4: { raw: "Actually, it looks fine. Leave it.", want: ["Actually, it looks fine. Leave it"] },
  p5: { raw: "Make the whole thing darker and moodier.", want: ["Make the whole thing darker and moodier"] },
  p6: { raw: "Sorry, can you make it bigger?", want: ["Sorry, can you make it bigger"] },
  p7: { raw: "The van should be much longer than the stall.", want: ["The van should be much longer than the stall"] },
};
