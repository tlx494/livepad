// What shows beside a picture that does not fill its tile: paper beside a sketch on paper, the panel's tile
// colour beside a picture (white bars beside it glare in the dark). The phone has the same rule in TileEdges.kt.

/** Is most of the border of these pixels (RGBA, row by row) white paper? */
export function paperEdges(rgba: ArrayLike<number>, w: number, h: number): boolean {
  let paper = 0;
  let all = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x += y === 0 || y === h - 1 ? 1 : Math.max(1, w - 1)) {
      const i = (y * w + x) * 4;
      all++;
      if (Math.min(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!) >= 252) paper++;
    }
  return paper * 2 > all;
}

const SIDE = 24;

/** Marks a tile's picture with `data-paper` once it has loaded, when it is a sketch on paper. */
export function markPaper(img: HTMLImageElement): HTMLImageElement {
  img.addEventListener("load", () => {
    const c = document.createElement("canvas");
    c.width = c.height = SIDE;
    const x = c.getContext("2d", { willReadFrequently: true });
    if (!x) return;
    x.drawImage(img, 0, 0, SIDE, SIDE);
    try {
      img.toggleAttribute("data-paper", paperEdges(x.getImageData(0, 0, SIDE, SIDE).data, SIDE, SIDE));
    } catch {
      // from another computer: its pixels cannot be read, so it counts as a picture
    }
  });
  return img;
}
