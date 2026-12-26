"""Pod-side smoke test of handler.py: run inside a staging pod with the volume mounted
(see gpu/README.md). Prints one JSON line per job: generate x3 (n=1, 768), refine at 4/8/16 steps,
inpaint (crop path and mask path with the outside-mask check)."""
import json, sys, time
sys.path.insert(0, "/opt/lp/app")
import handler, imaging
from PIL import Image, ImageDraw

handler.load()
sk = Image.new("RGB", (1000, 1000), "white")
d = ImageDraw.Draw(sk)
d.rectangle((300, 450, 700, 850), outline="black", width=6)
d.polygon([(280, 450), (500, 250), (720, 450)], outline="black", width=6)
d.rectangle((460, 700, 540, 850), outline="black", width=6)
b = imaging.encode_image(imaging.shrink_to(sk, 768), "jpeg", 85)
def run(inp):
    t = time.time(); r = handler.safe_handle({"input": inp}); wall = int((time.time() - t) * 1000)
    imgs = r.pop("images", [])
    print(json.dumps({"wall_ms": wall, "n": len(imgs), "kb": [len(i) * 3 // 4096 for i in imgs], **r}), flush=True)
    return imgs
for i in range(3):
    g = run({"mode": "generate", "prompt": "a cosy cottage, storybook illustration, follow the sketch", "images": [b], "seed": 1 + i})
for st in (4, 8, 16):
    run({"mode": "refine", "prompt": "a cosy cottage, storybook illustration, detailed", "images": [g[0], b], "steps": st})
crop = imaging.encode_image(imaging.decode_image(g[0]).crop((200, 380, 584, 764)), "jpeg", 90)
run({"mode": "inpaint", "prompt": "a bright red wooden door", "image": crop})
m = Image.new("L", (768, 768), 0); ImageDraw.Draw(m).ellipse((330, 500, 440, 640), fill=255)
run({"mode": "inpaint", "prompt": "a bright red wooden door", "image": g[0], "mask": imaging.encode_image(m, "png"), "verify": True})
