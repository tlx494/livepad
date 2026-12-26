"""Draw 10 synthetic pen-style test sketches (1000 x 1000, black/red strokes on white).

Stand-ins for real S Pen sketches until there are some. Each comes with the prompt the
director would plausibly write for it. Output: <outdir>/c-sketch-XX.png + sketches.json.
Usage: python3 make_sketches.py docs/reports/shots
"""
import json
import math
import os
import random
import sys

from PIL import Image, ImageDraw

S = 1000
rng = random.Random(7)


def wobble(pts, amp=2.5):
    out = []
    for i in range(len(pts) - 1):
        (x0, y0), (x1, y1) = pts[i], pts[i + 1]
        steps = max(2, int(math.hypot(x1 - x0, y1 - y0) / 12))
        for s in range(steps):
            t = s / steps
            out.append((x0 + (x1 - x0) * t + rng.uniform(-amp, amp), y0 + (y1 - y0) * t + rng.uniform(-amp, amp)))
    out.append(pts[-1])
    return out


class Pen:
    def __init__(self, img):
        self.d = ImageDraw.Draw(img)

    def line(self, pts, w=5, c=(20, 20, 20)):
        self.d.line(wobble(pts), fill=c, width=w, joint="curve")

    def rect(self, x0, y0, x1, y1, **k):
        self.line([(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0 + 3)], **k)

    def ellipse(self, cx, cy, rx, ry, a0=0, a1=360, **k):
        n = 40
        pts = [(cx + rx * math.cos(math.radians(a0 + (a1 - a0) * i / n)), cy + ry * math.sin(math.radians(a0 + (a1 - a0) * i / n))) for i in range(n + 1)]
        self.line(pts, **k)

    def scribble_text(self, x, y, w, h=14, **k):
        # handwriting-ish squiggle standing in for words
        pts = []
        for i in range(int(w / 10)):
            pts.append((x + i * 10, y + (h if i % 2 else 0)))
        self.line(pts, w=3, **k)


RED = (210, 30, 30)


def homepage_a(p):
    p.rect(60, 60, 940, 140)
    p.scribble_text(90, 90, 140)
    for i in range(4):
        p.scribble_text(560 + i * 90, 95, 60, h=8)
    p.rect(60, 180, 940, 520)
    p.scribble_text(110, 260, 420, h=24)
    p.scribble_text(110, 330, 300, h=10)
    p.rect(110, 400, 300, 460)
    p.line([(600, 220), (900, 480)])
    p.line([(900, 220), (600, 480)])
    p.rect(600, 220, 900, 480)
    for i in range(3):
        x = 60 + i * 300
        p.rect(x, 570, x + 260, 900)
        p.ellipse(x + 130, 660, 50, 50)
        p.scribble_text(x + 30, 760, 200, h=8)
        p.scribble_text(x + 30, 800, 160, h=8)


def homepage_b(p):
    p.rect(40, 40, 260, 960)
    for i in range(6):
        p.scribble_text(70, 120 + i * 70, 150, h=8)
    p.scribble_text(320, 100, 560, h=40)
    p.scribble_text(320, 200, 400, h=10)
    p.rect(320, 280, 940, 640)
    p.ellipse(630, 460, 140, 120)
    p.rect(320, 700, 600, 940)
    p.rect(660, 700, 940, 940)


def lighthouse(p):
    p.line([(0, 700), (300, 620), (520, 650), (560, 760), (1000, 820)])
    p.line([(380, 630), (400, 300), (480, 300), (500, 640)])
    p.rect(390, 240, 490, 300)
    p.line([(380, 240), (440, 180), (500, 240)])
    p.line([(490, 260), (900, 160)], w=3)
    p.line([(490, 280), (900, 380)], w=3)
    for i in range(5):
        y = 860 + i * 25
        p.line([(560 + i * 30, y), (700 + i * 30, y - 10), (840 + i * 30, y)], w=3)


def robot(p):
    p.rect(380, 180, 620, 400)
    p.ellipse(450, 280, 40, 40, w=6)
    p.ellipse(550, 280, 40, 40, w=6)
    p.line([(500, 180), (500, 110)])
    p.ellipse(500, 100, 14, 14)
    p.rect(340, 430, 660, 750)
    p.line([(340, 470), (230, 620), (260, 700)])
    p.line([(660, 470), (770, 620), (740, 700)])
    p.line([(420, 750), (410, 900)])
    p.line([(580, 750), (590, 900)])
    p.ellipse(500, 590, 60, 60)


def market_arm(img, p):
    # grey "render" of a tall thin figure, then red markup lengthening the arm
    d = ImageDraw.Draw(img)
    d.ellipse((450, 120, 550, 240), fill=(150, 150, 150))
    d.rectangle((460, 240, 540, 560), fill=(140, 140, 140))
    d.rectangle((470, 560, 495, 900), fill=(130, 130, 130))
    d.rectangle((505, 560, 530, 900), fill=(130, 130, 130))
    d.polygon([(460, 260), (380, 460), (395, 466), (470, 290)], fill=(135, 135, 135))
    d.polygon([(540, 260), (610, 460), (595, 466), (530, 290)], fill=(135, 135, 135))
    p.line([(388, 462), (330, 640), (300, 760)], w=6, c=RED)
    p.line([(602, 462), (660, 640), (690, 760)], w=6, c=RED)


def market_grin(img, p):
    d = ImageDraw.Draw(img)
    d.ellipse((300, 150, 700, 700), fill=(165, 160, 155))
    d.ellipse((390, 330, 450, 370), fill=(70, 70, 70))
    d.ellipse((550, 330, 610, 370), fill=(70, 70, 70))
    d.polygon([(300, 300), (500, 120), (700, 300), (720, 600), (680, 380), (500, 200), (320, 380), (280, 600)], fill=(110, 110, 115))
    p.ellipse(500, 470, 130, 70, 20, 160, w=6, c=RED)


def cat_box(p):
    p.rect(250, 550, 750, 900)
    p.line([(250, 550), (180, 480)])
    p.line([(750, 550), (820, 480)])
    p.ellipse(500, 450, 150, 120)
    p.line([(380, 380), (390, 270), (450, 350)])
    p.line([(550, 350), (610, 270), (620, 380)])
    p.ellipse(450, 440, 15, 20)
    p.ellipse(550, 440, 15, 20)
    p.line([(490, 490), (500, 500), (510, 490)], w=3)
    p.line([(420, 500), (330, 480)], w=2)
    p.line([(580, 500), (670, 480)], w=2)


def mug(p):
    p.line([(330, 380), (350, 850), (650, 850), (670, 380)])
    p.ellipse(500, 380, 170, 40)
    p.ellipse(700, 580, 80, 110, -90, 90)
    for x in (430, 500, 570):
        p.line([(x, 320), (x - 20, 260), (x + 10, 200), (x - 10, 140)], w=3)


def app_screen(p):
    p.rect(300, 60, 700, 940, w=6)
    p.scribble_text(340, 120, 200, h=16)
    for i in range(6):
        y = 200 + i * 110
        p.ellipse(370, y + 40, 30, 30)
        p.scribble_text(420, y + 25, 220, h=8)
        p.scribble_text(420, y + 55, 150, h=6)
        p.line([(330, y + 95), (670, y + 95)], w=2)
    p.ellipse(630, 860, 40, 40, w=6)
    p.line([(630, 840), (630, 880)], w=4)
    p.line([(610, 860), (650, 860)], w=4)


def landscape(p):
    p.line([(0, 600), (200, 330), (360, 520), (560, 250), (800, 560), (1000, 420)])
    p.ellipse(820, 180, 70, 70)
    for a in range(0, 360, 45):
        r = math.radians(a)
        p.line([(820 + 90 * math.cos(r), 180 + 90 * math.sin(r)), (820 + 120 * math.cos(r), 180 + 120 * math.sin(r))], w=3)
    p.line([(450, 1000), (520, 850), (470, 720), (540, 620)])
    p.line([(620, 1000), (600, 850), (560, 720), (575, 620)])
    for x in (120, 200, 820, 900):
        p.line([(x, 900), (x, 760)])
        p.line([(x - 50, 800), (x, 680), (x + 50, 800), (x - 50, 800)])


SKETCHES = [
    ("homepage-a", homepage_a, False, "Clean modern website homepage mockup rendered from this wireframe sketch: top navigation bar with logo and four links, large hero section with bold headline, subtitle and a call-to-action button on the left and a product photo on the right, three feature cards below with round icons. Keep the exact layout of the sketch. Flat UI design, crisp, high contrast."),
    ("homepage-b", homepage_b, False, "Website landing page mockup from this wireframe: dark left sidebar navigation, huge headline at the top right, a wide hero image with a circular object in the middle, two content cards underneath. Keep the layout of the sketch exactly. Polished UI design."),
    ("lighthouse", lighthouse, False, "Moody painted concept art of a lighthouse on a rocky cliff at dusk, beams of light sweeping over a choppy sea. Follow the composition of the sketch."),
    ("robot", robot, False, "Friendly boxy robot character with big round glowing eyes, an antenna and a round chest light, standing, clean 3D render style. Keep the pose and proportions of the sketch."),
    ("market-arm", market_arm, True, "A cheerful snowman with twig arms, for a storybook. Its arms are much longer, following the red lines down to the snow. Painted, plain background."),
    ("market-grin", market_grin, True, "A friendly round-faced baker for a storybook, rosy cheeks, curly hair; she has a big open smile, shaped and angled like the red line. Painted."),
    ("cat-box", cat_box, False, "A ginger cat peeking out of a cardboard box, cute storybook illustration, following the sketch."),
    ("mug", mug, False, "Product photo of a ceramic coffee mug with steam rising, soft studio lighting, matching the shape in the sketch."),
    ("app-screen", app_screen, False, "Mobile app screen mockup from this sketch: title at the top, a list of six contacts with round avatars, name and subtitle, a floating plus button at the bottom right. Clean modern UI, keep the layout."),
    ("landscape", landscape, False, "Watercolour landscape: mountains, a bright sun with rays in the top right, a river winding towards the viewer, pine trees on both sides. Follow the sketch composition."),
]


def main(outdir):
    os.makedirs(outdir, exist_ok=True)
    meta = []
    for i, (name, fn, needs_img, prompt) in enumerate(SKETCHES, 1):
        img = Image.new("RGB", (S, S), "white")
        p = Pen(img)
        if needs_img:
            fn(img, p)
        else:
            fn(p)
        path = os.path.join(outdir, f"c-sketch-{i:02d}-{name}.png")
        img.save(path)
        meta.append({"id": i, "name": name, "file": os.path.basename(path), "prompt": prompt})
    with open(os.path.join(outdir, "c-sketches.json"), "w") as f:
        json.dump(meta, f, indent=1)
    print(f"wrote {len(meta)} sketches to {outdir}")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else ".")
