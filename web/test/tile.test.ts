// Round 8 Z2: what shows beside a picture that does not fill its tile.
import { describe, expect, it } from "vitest";
import { paperEdges } from "../src/logic/tile.js";

const N = 8;
const tile = (edge: number[], inside = [10, 10, 10]) =>
  Array.from({ length: N * N }, (_, i) => {
    const [x, y] = [i % N, Math.floor(i / N)];
    return [...(x === 0 || y === 0 || x === N - 1 || y === N - 1 ? edge : inside), 255];
  }).flat();

describe("the edges of a tile's picture", () => {
  it("are paper for a sketch, also where a few lines run off the page", () => {
    expect(paperEdges(tile([255, 255, 255]), N, N)).toBe(true);
    const lines = tile([255, 255, 255]);
    for (const i of [0, 3, 40, 63]) lines.splice(i * 4, 3, 90, 90, 90);
    expect(paperEdges(lines, N, N)).toBe(true);
  });

  it("are not for a picture, pale ones too", () => {
    expect(paperEdges(tile([30, 30, 60], [255, 255, 255]), N, N)).toBe(false);
    expect(paperEdges(tile([244, 243, 240]), N, N)).toBe(false);
    expect(paperEdges(tile([255, 250, 225]), N, N)).toBe(false);
  });
});
