"""Unit tests for gpu/imaging.py. Run: python3 -m unittest discover -s gpu/tests"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from PIL import Image, ImageChops, ImageDraw  # noqa: E402

import imaging  # noqa: E402


class FitSize(unittest.TestCase):
    def test_square(self):
        self.assertEqual(imaging.fit_size(1000, 1000, 768), (768, 768))

    def test_landscape_rounds_to_16(self):
        w, h = imaging.fit_size(1000, 618, 768)
        self.assertEqual(w, 768)
        self.assertEqual(h % 16, 0)
        self.assertAlmostEqual(h, 768 * 0.618, delta=16)

    def test_portrait(self):
        w, h = imaging.fit_size(1000, 2000, 1024)
        self.assertEqual((w, h), (512, 1024))

    def test_rejects_zero(self):
        with self.assertRaises(ValueError):
            imaging.fit_size(0, 10, 768)


class Shrink(unittest.TestCase):
    def test_downscales_long_side(self):
        self.assertEqual(imaging.shrink_to(Image.new("RGB", (1000, 500)), 512).size, (512, 256))

    def test_never_upscales(self):
        self.assertEqual(imaging.shrink_to(Image.new("RGB", (300, 200)), 512).size, (300, 200))


class CropBox(unittest.TestCase):
    def test_contains_bbox_and_padding(self):
        box = imaging.crop_box((400, 400, 500, 450), (1024, 1024))
        self.assertLessEqual(box[0], 400 - 16)
        self.assertGreaterEqual(box[2], 500 + 16)
        self.assertGreaterEqual(box[2] - box[0], 384)

    def test_clamped_at_edges(self):
        box = imaging.crop_box((0, 0, 50, 50), (1024, 768))
        self.assertEqual(box[:2], (0, 0))
        self.assertLessEqual(box[2], 1024)
        self.assertLessEqual(box[3], 768)

    def test_small_image_never_exceeds(self):
        box = imaging.crop_box((10, 10, 300, 200), (320, 240))
        self.assertEqual(box, (0, 0, 320, 240))


class Composite(unittest.TestCase):
    def setUp(self):
        self.base = Image.new("RGB", (256, 256), (10, 120, 200))
        d = ImageDraw.Draw(self.base)
        for i in range(0, 256, 8):
            d.line([(i, 0), (i, 255)], fill=(i, 255 - i, 30))
        self.mask = Image.new("L", (256, 256), 0)
        ImageDraw.Draw(self.mask).ellipse((80, 80, 180, 170), fill=255)

    def test_pixels_outside_mask_identical(self):
        binm = imaging.binarize(self.mask, self.base.size)
        box = imaging.crop_box(binm.getbbox(), self.base.size, min_side=128)
        patch = Image.new("RGB", (box[2] - box[0], box[3] - box[1]), (250, 0, 0))
        out = imaging.composite_patch(self.base, patch, box, binm, feather=6)
        self.assertEqual(imaging.count_changed_outside(self.base, out, binm), 0)
        # centre of the mask got the patch colour
        self.assertEqual(out.getpixel((130, 125)), (250, 0, 0))

    def test_patch_resized_to_box(self):
        binm = imaging.binarize(self.mask, self.base.size)
        box = (64, 64, 192, 192)
        patch = Image.new("RGB", (512, 512), (0, 250, 0))
        out = imaging.composite_patch(self.base, patch, box, binm, feather=0)
        self.assertEqual(out.size, self.base.size)
        self.assertEqual(out.getpixel((130, 125)), (0, 250, 0))
        self.assertEqual(imaging.count_changed_outside(self.base, out, binm), 0)

    def test_alpha_mask_uses_alpha_channel(self):
        rgba = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
        ImageDraw.Draw(rgba).rectangle((10, 10, 20, 20), fill=(0, 0, 0, 255))
        binm = imaging.binarize(rgba, (64, 64))
        self.assertEqual(binm.getbbox(), (10, 10, 21, 21))

    def test_count_changed_outside_detects_leak(self):
        binm = imaging.binarize(self.mask, self.base.size)
        other = self.base.copy()
        other.putpixel((5, 5), (0, 0, 0))
        self.assertEqual(imaging.count_changed_outside(self.base, other, binm), 1)


class Codec(unittest.TestCase):
    def test_roundtrip_png_and_flatten(self):
        img = Image.new("RGBA", (32, 16), (0, 0, 0, 0))
        img.putpixel((3, 3), (0, 0, 0, 255))
        b64 = imaging.encode_image(img, "png")
        back = imaging.to_rgb_on_white(imaging.decode_image(b64))
        self.assertEqual(back.mode, "RGB")
        self.assertEqual(back.getpixel((0, 0)), (255, 255, 255))
        self.assertEqual(back.getpixel((3, 3)), (0, 0, 0))

    def test_data_url_prefix(self):
        b64 = imaging.encode_image(Image.new("RGB", (4, 4)), "jpeg")
        self.assertEqual(imaging.decode_image("data:image/jpeg;base64," + b64).size, (4, 4))


class BatchSpecs(unittest.TestCase):
    def test_absent_is_none(self):
        self.assertIsNone(imaging.batch_specs(None, None, 4))

    def test_pairs_prompts_with_seeds(self):
        self.assertEqual(imaging.batch_specs(["a", " b "], [5, 6], 4), [("a", 5), ("b", 6)])

    def test_default_seeds(self):
        self.assertEqual([sd for _p, sd in imaging.batch_specs(["a", "b"], None, 4)], [1, 2])

    def test_rejects_bad_input(self):
        for prompts, seeds in ((["a"] * 5, None), ([], None), (["a", ""], None), (["a", "b"], [1]), ("ab", None)):
            with self.assertRaises(ValueError):
                imaging.batch_specs(prompts, seeds, 4)

class NoHalo(unittest.TestCase):
    def setUp(self):
        self.base = Image.new("RGB", (120, 100), (100, 120, 140))
        self.mask = Image.new("L", (120, 100), 0)
        ImageDraw.Draw(self.mask).ellipse((40, 30, 80, 70), fill=255)

    def test_dilate_grows_and_keeps(self):
        g = imaging.dilate(self.mask, 6)
        self.assertEqual(g.getbbox(), (34, 24, 87, 77))
        self.assertEqual(ImageChops.subtract(self.mask, g).getbbox(), None)

    def test_ring_offset_measures_the_cast(self):
        layer = Image.new("RGB", (120, 100), (130, 120, 100))
        (dr, dg, db), n = imaging.ring_offset(self.base, layer, self.mask, 6)
        self.assertGreater(n, 100)
        self.assertEqual((dr, dg, db), (-30, 0, 40))

    def test_edge_match_pulls_the_edge_and_keeps_the_middle(self):
        layer = Image.new("RGB", (120, 100), (130, 120, 100))
        out = imaging.edge_match(self.base, layer, self.mask, 6, 12)
        e = out.getpixel((41, 50))
        self.assertLess(abs(e[0] - 100), 10)
        self.assertLess(abs(e[2] - 140), 10)
        m = out.getpixel((60, 50))
        for got, want in zip(m, (130, 120, 100)):
            self.assertLessEqual(abs(got - want), 6)

    def test_small_cast_is_taken_out_across_the_lasso(self):
        base = Image.new("RGB", (120, 100), (60, 120, 220))
        layer = Image.new("RGB", (120, 100), (74, 133, 232))
        out = imaging.edge_match(base, layer, self.mask, 6, 12)
        for xy in ((60, 50), (45, 50)):
            for got, want in zip(out.getpixel(xy), (60, 120, 220)):
                self.assertLessEqual(abs(got - want), 2)

    def test_composite_changes_nothing_outside_and_lowers_the_seam(self):
        patch = Image.new("RGB", (120, 100), (160, 60, 60))
        box = (0, 0, 120, 100)
        plain = imaging.composite_patch(self.base, patch, box, self.mask, 8, match_edge=False)
        matched = imaging.composite_patch(self.base, patch, box, self.mask, 8)
        self.assertEqual(imaging.count_changed_outside(self.base, matched, self.mask), 0)

        def step(img):
            row = [img.getpixel((x, 50)) for x in range(30, 61)]
            return max(abs(a[0] - b[0]) + abs(a[1] - b[1]) for a, b in zip(row, row[1:]))

        self.assertLess(step(matched), step(plain))

    def test_matching_patch_is_unchanged(self):
        out = imaging.edge_match(self.base, self.base.copy(), self.mask)
        self.assertEqual(ImageChops.difference(out, self.base).getbbox(), None)


if __name__ == "__main__":
    unittest.main()
