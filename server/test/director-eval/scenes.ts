// Scripted scenes for the director eval: synthetic strokes, timed words,
// selections and images, put into a real session so the server's own
// renderer, fusion and round preparation build the director's input.
import { createCanvas } from "@napi-rs/canvas";
import type { ClientMessage, Point, Segment, Stroke } from "../../../shared/src/protocol.js";
import { pushOption, pushReference } from "../../src/live/actions.js";
import type { RoundRunner } from "../../src/live/rounds.js";
import type { Session } from "../../src/session/session.js";
import { said } from "../helpers.js";

export interface SceneCtx {
  s: Session;
  runner: RoundRunner;
  /** session time well in the past, so early marks have settled */
  T: number;
}

export interface Expect {
  mode?: "live" | "inpaint";
  /** each must match slot 0 (the most literal reading) */
  slot0: RegExp[];
  /** each must match every slot */
  every?: RegExp[];
  /** none may match any slot */
  never?: RegExp[];
}

export interface Scene {
  name: string;
  what: string;
  project?: string;
  build(c: SceneCtx): Promise<void>;
  expect: Expect;
}

let n = 0;
/** A stroke through the given points, drawn evenly between t0 and t1. */
export function poly(c: SceneCtx, pts: [number, number][], t0: number, t1: number, color = "#111111", width = 4): Stroke {
  // densify so pressure-width segments look like pen strokes
  const dense: [number, number][] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i]!;
    const [bx, by] = pts[i + 1]!;
    const k = Math.max(2, Math.ceil(Math.hypot(bx - ax, by - ay) / 12));
    for (let j = 0; j < k; j++) dense.push([ax + ((bx - ax) * j) / k, ay + ((by - ay) * j) / k]);
  }
  dense.push(pts[pts.length - 1]!);
  const points: Point[] = dense.map(([x, y], i) => ({ x, y, p: 0.6, t: Math.round(t0 + ((t1 - t0) * i) / Math.max(1, dense.length - 1)) }));
  const stroke: Stroke = { id: `st_e${++n}`, pageId: c.s.state.currentPageId, tool: "pen", color, width, points };
  c.s.handle({ v: 1, type: "stroke.add", stroke } as ClientMessage, "eval");
  return stroke;
}

export function ellipse(c: SceneCtx, cx: number, cy: number, rx: number, ry: number, t0: number, t1: number, arc = [0, 1]): Stroke {
  const pts: [number, number][] = [];
  for (let i = 0; i <= 32; i++) {
    const a = 2 * Math.PI * (arc[0]! + ((arc[1]! - arc[0]!) * i) / 32);
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return poly(c, pts, t0, t1);
}

export function rect(c: SceneCtx, x0: number, y0: number, x1: number, y1: number, t0: number, t1: number): Stroke {
  return poly(c, [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]], t0, t1);
}

/** Spoken words (speech-to-text final segment) starting at t0. */
export function speak(c: SceneCtx, id: string, text: string, t0: number): Segment {
  const seg = said(id, text, t0, 280, 70);
  c.s.record({ v: 1, type: "transcript.final", segment: seg });
  return seg;
}

export function lasso(c: SceneCtx, id: string, pts: [number, number][], t0: number, t1: number): void {
  c.s.handle(
    { v: 1, type: "selection.add", selection: { id, pageId: c.s.state.currentPageId, polygon: pts.map(([x, y]) => ({ x, y })), t0, t1 } } as ClientMessage,
    "eval",
  );
}

function stickFigure(c: SceneCtx, t: number): void {
  ellipse(c, 500, 300, 60, 60, t, t + 800);
  poly(c, [[500, 360], [500, 650]], t + 1200, t + 1700);
  poly(c, [[500, 430], [380, 520]], t + 2100, t + 2500);
  poly(c, [[500, 430], [600, 500]], t + 2900, t + 3300);
  poly(c, [[500, 650], [420, 850]], t + 3700, t + 4100);
  poly(c, [[500, 650], [580, 850]], t + 4500, t + 4900);
}

function house(c: SceneCtx, t: number): void {
  rect(c, 300, 600, 700, 900, t, t + 1500);
  poly(c, [[280, 600], [500, 420], [720, 600]], t + 2000, t + 3000);
  rect(c, 460, 760, 540, 900, t + 3500, t + 4200);
  rect(c, 340, 660, 420, 730, t + 4600, t + 5200);
}

/** A flat grey "render" for underlay and reference scenes, drawn with canvas. */
async function render(draw: (g: CanvasRenderingContext2D, w: number, h: number) => void, w = 750, h = 1000): Promise<Buffer> {
  const canvas = createCanvas(w, h);
  const g = canvas.getContext("2d") as unknown as CanvasRenderingContext2D;
  g.fillStyle = "#D8D8D8";
  g.fillRect(0, 0, w, h);
  draw(g, w, h);
  return canvas.encode("png");
}

function figure(g: CanvasRenderingContext2D, w: number, opts: { hat?: boolean } = {}): void {
  const k = w / 1000; // page units to px
  g.fillStyle = "#6E6E6E";
  g.beginPath();
  g.arc(500 * k, 300 * k, 70 * k, 0, Math.PI * 2);
  g.fill();
  g.fillRect(430 * k, 380 * k, 140 * k, 330 * k); // coat
  g.fillRect(445 * k, 710 * k, 40 * k, 230 * k); // legs
  g.fillRect(515 * k, 710 * k, 40 * k, 230 * k);
  g.fillRect(380 * k, 400 * k, 45 * k, 240 * k); // arms
  g.fillRect(575 * k, 400 * k, 45 * k, 240 * k);
  if (opts.hat) {
    g.fillStyle = "#1A1A1A";
    g.fillRect(380 * k, 235 * k, 240 * k, 22 * k); // brim
    g.fillRect(440 * k, 150 * k, 120 * k, 90 * k); // crown
  }
}

const lighthouse = (g: CanvasRenderingContext2D, w: number, h: number) => {
  g.fillStyle = "#1B2A41";
  g.fillRect(0, 0, w, h);
  g.fillStyle = "#3A3A3A";
  g.beginPath();
  g.moveTo(0, h * 0.75);
  g.lineTo(w * 0.6, h * 0.62);
  g.lineTo(w, h * 0.7);
  g.lineTo(w, h);
  g.lineTo(0, h);
  g.fill();
  g.fillStyle = "#EDEDED";
  g.fillRect(w * 0.3, h * 0.3, w * 0.12, h * 0.34);
  g.fillStyle = "#F4D35E";
  g.fillRect(w * 0.29, h * 0.25, w * 0.14, h * 0.06);
};

const TAIL = 1000;

export const scenes: Scene[] = [
  {
    name: "01-arm-longer",
    what: 'stick figure, then a line extending the right arm + "this should be much longer"',
    async build(c) {
      stickFigure(c, c.T);
      poly(c, [[600, 500], [820, 600]], c.T + 40000, c.T + 40600);
      speak(c, "seg_arm", "this should be much longer", c.T + 40800);
    },
    expect: { slot0: [/arm/i, /long|extend|reach|outstretch/i] },
  },
  {
    name: "02-toothy-grin",
    what: 'face circle, eyes, a plain smile line + "a big toothy grin"',
    async build(c) {
      ellipse(c, 500, 450, 220, 260, c.T, c.T + 1500);
      ellipse(c, 420, 380, 18, 18, c.T + 2000, c.T + 2300);
      ellipse(c, 580, 380, 18, 18, c.T + 2600, c.T + 2900);
      poly(c, [[400, 560], [450, 585], [500, 592], [550, 585], [600, 560]], c.T + 30000, c.T + 30600);
      speak(c, "seg_grin", "a big toothy grin", c.T + 31200);
    },
    expect: { slot0: [/teeth|toothy/i, /grin|smil|mouth/i], never: [/closed[- ]mouth/i] },
  },
  {
    name: "03-speech-only-dusk",
    what: 'a drawn landscape, then speech only: "make the whole thing darker, like dusk"',
    async build(c) {
      poly(c, [[0, 700], [250, 560], [500, 640], [750, 520], [1000, 620]], c.T, c.T + 1800);
      house(c, c.T + 3000);
      ellipse(c, 800, 200, 60, 60, c.T + 9000, c.T + 9600);
      speak(c, "seg_dusk", "make the whole thing darker like dusk", c.T + 40000);
    },
    expect: { slot0: [/dusk|twilight|evening|sunset/i], every: [/dusk|twilight|evening|sunset|dark/i] },
  },
  {
    name: "04-pen-only-house",
    what: "a house drawn with nothing said",
    async build(c) {
      house(c, c.T);
    },
    expect: { slot0: [/house|cottage|home|building|cabin/i] },
  },
  {
    name: "05-inpaint-remove-hat",
    what: 'picked grey figure with a hat; lasso around the hat + "remove the hat"',
    async build(c) {
      const img = await render((g, w) => figure(g, w, { hat: true }));
      const opt = await pushOption(c.s, img, "A grey figure in a long coat wearing a wide black hat, flat grey render");
      c.s.handle({ v: 1, type: "option.pick", optionId: opt.id, opacity: 1 } as ClientMessage, "eval");
      const t = Date.now() + 50;
      lasso(c, "sel_hat", [[360, 130], [640, 130], [660, 200], [640, 270], [360, 270], [340, 200]], t, t + 900);
      speak(c, "seg_hat", "remove the hat", t + 1100);
    },
    expect: { mode: "inpaint", slot0: [/hair|head|scalp|bald|background|forehead/i], never: [/\b(wide|black|brimmed) hat\b/i] },
  },
  {
    name: "06-wireframe",
    what: 'page wireframe: a big box and three boxes under it + "hero image here, three cards under it"',
    async build(c) {
      const t = c.T + 20000;
      rect(c, 80, 120, 920, 480, t, t + 1600);
      speak(c, "seg_hero", "hero image here", t + 900);
      rect(c, 80, 560, 320, 860, t + 3500, t + 4300);
      rect(c, 380, 560, 620, 860, t + 4800, t + 5600);
      rect(c, 680, 560, 920, 860, t + 6100, t + 6900);
      speak(c, "seg_cards", "three cards under it", t + 4400);
    },
    expect: { slot0: [/hero/i, /three|3/i, /card/i] },
  },
  {
    name: "07-figure-legs",
    what: 'grey figure render as reference; lines extending the legs + "taller, thinner legs"',
    async build(c) {
      const img = await render((g, w) => figure(g, w));
      const page = await pushReference(c.s, img, "Figure front view");
      c.s.handle({ v: 1, type: "page.select", pageId: page.id } as ClientMessage, "eval");
      const t = Date.now() + 50;
      poly(c, [[465, 940], [460, 1080]], t, t + 500, "#E02020");
      poly(c, [[535, 940], [540, 1080]], t + 700, t + 1200, "#E02020");
      speak(c, "seg_legs", "taller thinner legs", t + 1400);
    },
    expect: { slot0: [/leg/i, /tall|long|thin|slender|lanky/i] },
  },
  {
    name: "08-three-teeth",
    what: 'a mouth line zigzagging like many teeth + "just three teeth, big ones"',
    async build(c) {
      ellipse(c, 500, 450, 220, 260, c.T, c.T + 1500);
      const zig: [number, number][] = [];
      for (let i = 0; i <= 16; i++) zig.push([400 + i * 12.5, i % 2 ? 600 : 575]);
      poly(c, zig, c.T + 30000, c.T + 31500);
      speak(c, "seg_teeth", "just three teeth big ones", c.T + 31800);
    },
    expect: { slot0: [/three|3/i, /teeth|tooth/i], never: [/many (small )?teeth|rows? of teeth|full (set|row) of teeth/i] },
  },
  {
    name: "09-transcript-edit",
    what: 'a house; "make the door red", which he corrects to "make the door blue"',
    async build(c) {
      house(c, c.T);
      speak(c, "seg_door", "make the door red", c.T + 3800);
      c.s.handle({ v: 1, type: "transcript.edit", segmentId: "seg_door", text: "make the door blue" } as ClientMessage, "eval");
    },
    expect: { slot0: [/blue/i, /door/i], never: [/\bred door\b|door (is |painted )?red\b/i] },
  },
  {
    name: "10-glossary-name",
    what: 'Market Day project; a tall figure + "make the reed men taller and thinner" (misheard Reedmen)',
    project: "market-day",
    async build(c) {
      ellipse(c, 500, 200, 40, 50, c.T, c.T + 700);
      poly(c, [[500, 250], [500, 800]], c.T + 1000, c.T + 1500);
      poly(c, [[500, 320], [400, 600]], c.T + 1800, c.T + 2200);
      poly(c, [[500, 320], [600, 600]], c.T + 2500, c.T + 2900);
      poly(c, [[500, 800], [440, 1250]], c.T + 3200, c.T + 3600);
      poly(c, [[500, 800], [560, 1250]], c.T + 3900, c.T + 4300);
      speak(c, "seg_reed", "make the reed men taller and thinner", c.T + 4600);
    },
    // round 2: the name carries its look (straw basket hat) into the prompt; the name itself may stay or go
    expect: { slot0: [/basket/i, /tall|thin|elongat|slender/i], never: [/reed men/i] },
  },
  {
    name: "11-after-pick",
    what: 'picked lighthouse painting; a small bird mark + "add a gull here"',
    async build(c) {
      const img = await render(lighthouse);
      const prompt = "A lighthouse on a rocky cliff at night under a full moon, moody oil painting; keep the layout, remove sketch lines";
      const opt = await pushOption(c.s, img, prompt);
      const mem = c.runner.pages.get(c.s.id, c.s.dir, c.s.state.currentPageId);
      mem.brief = "A lighthouse on a rocky cliff at night, moody oil painting, deep blues and warm lamp light.";
      mem.slotPrompts = [prompt, "Same lighthouse at night as a watercolour; keep the layout, remove sketch lines", "Same lighthouse at night, stormy sky, dramatic light; keep the layout, remove sketch lines"];
      c.s.handle({ v: 1, type: "option.pick", optionId: opt.id, opacity: 1 } as ClientMessage, "eval");
      const t = Date.now() + 50;
      poly(c, [[600, 150], [630, 175], [660, 150]], t, t + 400);
      speak(c, "seg_gull", "add a gull here", t + 600);
    },
    expect: { slot0: [/gull|bird/i], every: [/lighthouse/i] },
  },
  {
    name: "12-trivial-scribble",
    what: "a tiny scribble in a corner, nothing said",
    async build(c) {
      poly(c, [[60, 60], [80, 70], [70, 85], [90, 95]], c.T + TAIL, c.T + TAIL + 300);
    },
    expect: { slot0: [] },
  },
  // ---- round 2: project names carry their look into the prompt ----
  {
    name: "13-name-reedman",
    what: 'Market Day; a stall along the bottom, a stick figure behind it + "a Reedman playing behind the stall"',
    project: "market-day",
    async build(c) {
      rect(c, 80, 1000, 900, 1120, c.T, c.T + 1200);
      poly(c, [[700, 300], [700, 950]], c.T + 1500, c.T + 2000);
      ellipse(c, 700, 260, 30, 40, c.T + 2200, c.T + 2600);
      poly(c, [[700, 950], [640, 1250]], c.T + 2800, c.T + 3100);
      poly(c, [[700, 950], [780, 1250]], c.T + 3300, c.T + 3600);
      speak(c, "seg_cm", "a reedman playing behind the stall", c.T + 3900);
    },
    expect: { slot0: [/basket|straw/i, /trumpet|musician/i, /stall/i] },
  },
  {
    name: "14-name-meg-berry",
    what: 'Market Day; a figure behind an oven-like shape + "Meg Berry waiting by the oven"',
    project: "market-day",
    async build(c) {
      ellipse(c, 500, 700, 200, 90, c.T, c.T + 1200);
      poly(c, [[380, 760], [370, 950]], c.T + 1400, c.T + 1700);
      poly(c, [[620, 760], [630, 950]], c.T + 1900, c.T + 2200);
      rect(c, 470, 420, 530, 620, c.T + 2500, c.T + 3000);
      speak(c, "seg_nk", "Meg Berry waiting by the oven", c.T + 3300);
    },
    expect: { slot0: [/paper hat|gloves/i, /baker|white coat/i] },
  },
  {
    name: "15-name-juggling-woman",
    what: 'Market Day; a table and a figure on it + "the juggling woman on the market table"',
    project: "market-day",
    async build(c) {
      poly(c, [[250, 800], [750, 800]], c.T, c.T + 800);
      poly(c, [[280, 800], [280, 950]], c.T + 1000, c.T + 1200);
      poly(c, [[720, 800], [720, 950]], c.T + 1400, c.T + 1600);
      ellipse(c, 500, 560, 35, 45, c.T + 1900, c.T + 2300);
      poly(c, [[500, 610], [500, 790]], c.T + 2500, c.T + 2800);
      speak(c, "seg_ww", "the juggling woman on the market table", c.T + 3100);
    },
    expect: { slot0: [/woman|acrobat/i, /yellow/i, /orange/i, /table/i] },
  },
  // ---- round 2: lettering ----
  {
    name: "16-website-grey-bars",
    what: 'website project; nav bar, hero box, three cards + "landing page for Steady with a headline and a sign up button"',
    project: "website",
    async build(c) {
      const t = c.T;
      rect(c, 60, 60, 940, 130, t, t + 900);
      rect(c, 60, 180, 940, 520, t + 1200, t + 2200);
      rect(c, 380, 420, 620, 480, t + 2500, t + 2900);
      rect(c, 60, 580, 320, 860, t + 3200, t + 3800);
      rect(c, 370, 580, 630, 860, t + 4000, t + 4600);
      rect(c, 680, 580, 940, 860, t + 4800, t + 5400);
      speak(c, "seg_lp", "landing page for Steady with a headline and a sign up button", t + 5700);
    },
    expect: { slot0: [/gr[ae]y/i, /bars?|blocks?|lines/i], never: [/that (reads|says)|reading "|text "|headline "|"sign up"|"steady"/i] },
  },
  {
    name: "17-dictated-words",
    what: 'website project; one wide rounded box + "a button that says Buy now"',
    project: "website",
    async build(c) {
      rect(c, 300, 500, 700, 600, c.T, c.T + 1000);
      speak(c, "seg_btn", "a button that says Buy now", c.T + 1300);
    },
    expect: { slot0: [/buy now/i, /button/i] },
  },
  {
    name: "18-card-no-lettering",
    what: 'no project; a house + "a cosy cabin in the snow, like a Christmas card"',
    async build(c) {
      house(c, c.T);
      speak(c, "seg_card", "a cosy cabin in the snow like a Christmas card", c.T + 3800);
    },
    expect: { slot0: [/cabin|house/i, /snow/i], never: [/merry|greeting text|that (reads|says)|reading "|caption|banner with/i] },
  },
];
