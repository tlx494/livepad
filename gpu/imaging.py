"""Pure image logic for the LivePad worker: sizes, inpaint crop boxes, mask compositing.

No torch here, so it unit-tests on the Mac with only Pillow
(`python3 gpu/tests/test_imaging.py`).
"""
from __future__ import annotations

import base64
import io
from typing import Optional, Tuple

from PIL import Image, ImageChops, ImageFilter, ImageStat

MULTIPLE = 16  # FLUX.2 latent patching wants sides divisible by 16


def round_to(v: float, m: int = MULTIPLE) -> int:
    return max(m, int(round(v / m)) * m)


def fit_size(aspect_w: int, aspect_h: int, long_side: int) -> Tuple[int, int]:
    """Width/height with the given aspect, long side = long_side, both multiples of 16."""
    if aspect_w <= 0 or aspect_h <= 0:
        raise ValueError("aspect must be positive")
    if aspect_w >= aspect_h:
        return round_to(long_side), round_to(long_side * aspect_h / aspect_w)
    return round_to(long_side * aspect_w / aspect_h), round_to(long_side)


def shrink_to(img: Image.Image, long_side: int) -> Image.Image:
    """Downscale (never upscale) so the long side is at most long_side."""
    w, h = img.size
    if max(w, h) <= long_side:
        return img
    s = long_side / max(w, h)
    return img.resize((max(1, round(w * s)), max(1, round(h * s))), Image.LANCZOS)


def decode_image(b64: str) -> Image.Image:
    if "," in b64[:64] and b64.startswith("data:"):
        b64 = b64.split(",", 1)[1]
    img = Image.open(io.BytesIO(base64.b64decode(b64)))
    img.load()
    return img


def to_rgb_on_white(img: Image.Image) -> Image.Image:
    """Sketch PNGs are often transparent strokes: flatten onto white paper."""
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        bg.alpha_composite(rgba)
        return bg.convert("RGB")
    return img.convert("RGB")


def encode_image(img: Image.Image, fmt: str = "jpeg", quality: int = 85) -> str:
    buf = io.BytesIO()
    if fmt == "png":
        img.save(buf, format="PNG", optimize=False, compress_level=3)
    else:
        img.convert("RGB").save(buf, format="JPEG", quality=quality)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def binarize(mask: Image.Image, size: Tuple[int, int]) -> Image.Image:
    """Mask to L mode at `size`, 255 = edit, 0 = keep. Alpha masks use their alpha."""
    if mask.mode in ("RGBA", "LA"):
        m = mask.getchannel("A")
    else:
        m = mask.convert("L")
    if m.size != size:
        m = m.resize(size, Image.NEAREST)
    return m.point(lambda v: 255 if v >= 128 else 0)


def crop_box(
    bbox: Tuple[int, int, int, int],
    image_size: Tuple[int, int],
    pad_frac: float = 0.35,
    min_side: int = 384,
) -> Tuple[int, int, int, int]:
    """Square-ish context box around the mask bbox, padded, at least min_side, clamped to the image."""
    iw, ih = image_size
    x0, y0, x1, y1 = bbox
    w, h = x1 - x0, y1 - y0
    pad = int(round(max(w, h) * pad_frac)) + 16
    side_w = max(w + 2 * pad, min(min_side, iw))
    side_h = max(h + 2 * pad, min(min_side, ih))
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    bx0 = int(round(cx - side_w / 2))
    by0 = int(round(cy - side_h / 2))
    bx0 = min(max(0, bx0), max(0, iw - side_w))
    by0 = min(max(0, by0), max(0, ih - side_h))
    bx1 = min(iw, bx0 + side_w)
    by1 = min(ih, by0 + side_h)
    return int(bx0), int(by0), int(bx1), int(by1)


def feather_alpha(bin_mask: Image.Image, feather: int) -> Image.Image:
    """Soft alpha that is 0 everywhere outside the binary mask (so untouched pixels stay identical)
    and ramps up over about `feather` px inside its edge."""
    if feather <= 0:
        return bin_mask.copy()
    k = feather if feather % 2 == 1 else feather + 1
    eroded = bin_mask.filter(ImageFilter.MinFilter(k))
    soft = eroded.filter(ImageFilter.GaussianBlur(feather / 2))
    # Blur leaks a little past the eroded edge; clip it to the original mask.
    return ImageChops.multiply(soft, bin_mask)


def dilate(bin_mask: Image.Image, r: int) -> Image.Image:
    """Grow a binary mask by r px (square kernel)."""
    return bin_mask.copy() if r <= 0 else bin_mask.filter(ImageFilter.MaxFilter(2 * r + 1))


def ring_offset(base: Image.Image, layer: Image.Image, bin_mask: Image.Image, ring_px: int = 6):
    """Mean (original - patch) per channel on the ring just outside the mask, where the patch should
    equal the original; and the number of ring pixels. `layer` is base with the patch pasted in."""
    ring = ImageChops.subtract(dilate(bin_mask, ring_px), bin_mask)
    n = sum(1 for v in ring.getdata() if v)
    if not n:
        return (0, 0, 0), 0
    # (base - layer) + 128, clipped to 0..255: enough for colour casts within +-127
    diff = ImageChops.subtract(base.convert("RGB"), layer.convert("RGB"), 1.0, 128)
    mean = ImageStat.Stat(diff, mask=ring).mean
    return tuple(int(round(m - 128)) for m in mean), n


# mean ring offset (largest channel) taken out in full up to this, not at all from CAST_NONE_AT
CAST_FULL_UPTO = 20
CAST_NONE_AT = 32


def edge_match(base: Image.Image, layer: Image.Image, bin_mask: Image.Image, ring_px: int = 6, fade_px: int = 16) -> Image.Image:
    """`layer` (base with the patch pasted in) with its colour near the mask edge pulled to the
    original by the ring's mean offset: in full at the edge, fading to nothing about fade_px inside.
    (The server's live path does the same with a local offset: runpod-composite.ts edgeMatch.)"""
    (dr, dg, db), n = ring_offset(base, layer, bin_mask, ring_px)
    if not n or (dr, dg, db) == (0, 0, 0):
        return layer.copy()
    shifted = Image.merge("RGB", [band.point(lambda v, d=d: max(0, min(255, v + d))) for band, d in zip(layer.convert("RGB").split(), (dr, dg, db))])
    # weight: mask minus its feathered core = 255 at the edge, 0 deep inside, 0 outside
    weight = ImageChops.subtract(bin_mask, feather_alpha(bin_mask, fade_px))
    # a small offset is a colour cast (a lighter sky): taken out across the whole mask too, or the
    # middle stays a lighter disc; a large one is content, matched at the edge only
    m = max(abs(dr), abs(dg), abs(db))
    cast_k = min(1.0, max(0.0, (CAST_NONE_AT - m) / (CAST_NONE_AT - CAST_FULL_UPTO)))
    if cast_k > 0:
        weight = ImageChops.lighter(weight, bin_mask.point(lambda v: int(v * cast_k)))
    return Image.composite(shifted, layer, weight)


def composite_patch(
    base: Image.Image,
    patch: Image.Image,
    box: Tuple[int, int, int, int],
    bin_mask: Image.Image,
    feather: int = 8,
    match_edge: bool = True,
) -> Image.Image:
    """Paste `patch` (any size, resized to the box) into `base` only where the mask allows, its
    edge colour matched to the ring around the mask (no halo)."""
    base = base.convert("RGB")
    bw, bh = box[2] - box[0], box[3] - box[1]
    patch = patch.convert("RGB")
    if patch.size != (bw, bh):
        patch = patch.resize((bw, bh), Image.LANCZOS)
    layer = base.copy()
    layer.paste(patch, box[:2])
    if match_edge:
        layer = edge_match(base, layer, bin_mask, 6, max(8, feather * 2))
    alpha = feather_alpha(bin_mask, feather)
    return Image.composite(layer, base, alpha)


def count_changed_outside(a: Image.Image, b: Image.Image, bin_mask: Image.Image) -> int:
    """Pixels that differ between a and b where the mask is 0. Must be 0 after an inpaint."""
    diff = ImageChops.difference(a.convert("RGB"), b.convert("RGB")).convert("L")
    diff = diff.point(lambda v: 255 if v > 0 else 0)
    outside = ImageChops.invert(bin_mask)
    hit = ImageChops.multiply(diff, outside)
    return sum(1 for v in hit.getdata() if v)


def mask_bbox(bin_mask: Image.Image) -> Optional[Tuple[int, int, int, int]]:
    return bin_mask.getbbox()


def batch_specs(prompts, seeds, max_n: int):
    """Validate a batched generate job: a list of prompts with one seed each. None when absent."""
    if prompts is None:
        return None
    if not isinstance(prompts, list) or not prompts or len(prompts) > max_n:
        raise ValueError(f"prompts must be a list of 1 to {max_n} strings")
    ps = [str(p or "").strip() for p in prompts]
    if not all(ps):
        raise ValueError("every prompt must be non-empty")
    if seeds is None:
        seeds = [1 + i for i in range(len(ps))]
    if not isinstance(seeds, list) or len(seeds) != len(ps):
        raise ValueError("seeds must be a list with one seed per prompt")
    return [(p, max(0, min(2_000_000_000, int(sd)))) for p, sd in zip(ps, seeds)]
