"""Prove a pushed worker: one generate, one refine, one inpaint (mask mode, verify), then batched
slots ("loop" vs "forward", 3 prompts) with peak VRAM. Runs on the Mac against gpu/deployed.json.
  python3 prove.py            all of the above
  python3 prove.py batch      only the batch comparison
Results append to docs/reports/shots/c-bench.jsonl (bench.py's log) with what=prove-*.
"""
import io
import os
import sys

from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bench  # noqa: E402


def sketch():
    sk = bench.sketches()[0]
    return sk, bench.jpeg_b64(os.path.join(bench.SHOTS, sk["file"]))


def basic():
    sk, img = sketch()
    g = bench.run_sync({"mode": "generate", "prompt": sk["prompt"], "images": [img], "seed": 11})
    out = bench.summary(g, "prove-generate", version=(g.get("output") or {}).get("version"))
    if g.get("status") != "COMPLETED" or not out.get("images"):
        raise SystemExit("generate failed")
    opt = out["images"][0]
    r = bench.run_sync({"mode": "refine", "prompt": sk["prompt"] + " Polished, high detail.", "images": [opt, img], "steps": 4, "seed": 11})
    if r.get("status") != "COMPLETED" or not (r.get("output") or {}).get("images"):
        bench.summary(r, "prove-refine")
        raise SystemExit("refine failed")
    bench.summary(r, "prove-refine")
    base = Image.open(io.BytesIO(__import__("base64").b64decode(opt))).convert("RGB")
    mask = Image.new("L", base.size, 0)
    w, h = base.size
    ImageDraw.Draw(mask).ellipse((w * 0.3, h * 0.3, w * 0.6, h * 0.6), fill=255)
    buf = io.BytesIO()
    mask.save(buf, "PNG")
    i = bench.run_sync({"mode": "inpaint", "prompt": "a red sports car", "image": bench.jpeg_b64(base, 1024, 92), "mask": __import__("base64").b64encode(buf.getvalue()).decode(), "verify": True, "seed": 3})
    o = bench.summary(i, "prove-inpaint")
    if i.get("status") != "COMPLETED" or not o.get("images"):
        raise SystemExit("inpaint failed")
    print("inpaint outside-mask changed px:", (i.get("output") or {}).get("outside_mask_changed_px"))


def batch():
    sk, img = sketch()
    prompts = [sk["prompt"], sk["prompt"] + " Night, lamplight.", sk["prompt"] + " Watercolour."]
    for how in ("loop", "forward", "loop", "forward"):
        st = bench.run_sync({"mode": "generate", "prompts": prompts, "seeds": [21, 22, 23], "images": [img], "batch_mode": how})
        o = bench.summary(st, f"prove-batch3-{how}", batch=(st.get("output") or {}).get("batch"), n=len((st.get("output") or {}).get("images") or []))
        if st.get("status") == "COMPLETED" and how == "forward":
            for k, b in enumerate(o.get("images") or []):
                bench.save(b, f"r2b-batch-forward-{k}.jpg")


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "batch":
        batch()
    else:
        basic()
        batch()
