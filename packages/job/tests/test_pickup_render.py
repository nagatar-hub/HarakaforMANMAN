import math
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image, ImageChops, ImageDraw, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets" / "store-pickup-video"))
import render
import x_cover


class PickupOpeningTest(unittest.TestCase):
    def test_legacy_price_highlight_keeps_the_same_crown_cover_and_stage(self):
        stage = Image.new("RGB", (1080, 1920), "#0d0908")
        logo = Image.new("RGBA", (451, 190), "#ebc252")
        info = {"date": "2026-12-16", "minStores": 2, "maxStores": 7}
        page = {"opening": info, "checkedTime": "09:02"}
        original = stage.tobytes()
        standard = x_cover.opening_frame(page, render.font, stage, logo)
        info["highlight"] = {"name": "リザードン", "details": "010/100 PSA10",
                             "price": 1020000, "reference": 1000000, "stores": 4}
        with patch.object(x_cover, "_ink", wraps=x_cover._ink) as ink:
            legacy = x_cover.opening_frame(page, render.font, stage, logo)
        labels = {call.args[1] for call in ink.call_args_list}
        self.assertTrue({"本日の買取表", "買取チェッカー調べ", "最高値", "12/16", "水"} <= labels)
        self.assertFalse(any("¥" in text or "リザードン" in text for text in labels))
        self.assertTrue(any("2〜7店" in text and "09:02" in text for text in labels))
        self.assertEqual(stage.tobytes(), original)
        self.assertIsNone(ImageChops.difference(standard, legacy).getbbox())
        self.assertEqual(standard.getpixel((540, 1170)), (235, 194, 82))
        self.assertEqual(standard.size, stage.size)
        self.assertEqual(standard.mode, "RGB")
        with patch.object(render, "TABLE", standard):
            self.assertEqual(render.frame(0).tobytes(), standard.tobytes())
            self.assertEqual(render.frame(26 / 30).tobytes(), standard.tobytes())

    def test_single_digit_date_and_weekday_follow_the_checked_day(self):
        page = {"opening": {"date": "2027-01-01", "minStores": 5, "maxStores": 5},
                "checkedTime": "00:01"}
        with patch.object(x_cover, "_ink", wraps=x_cover._ink) as ink:
            x_cover.opening_frame(page, render.font, Image.new("RGB", (1080, 1920)),
                                  Image.new("RGBA", (451, 190)))
        labels = {call.args[1] for call in ink.call_args_list}
        self.assertTrue({"1/1", "金"} <= labels)
        self.assertTrue(any("5店" in text and "〜5店" not in text for text in labels))


class PickupDustTest(unittest.TestCase):
    def test_overlapping_dots_at_tile_corner_match_full_frame_blur(self):
        dots = [(63, 23, 3.6, 0, 6), (63, 23, 2.1, 0.17, 10), (65, 24, 3.2, 0, 8)]
        background = Image.new("RGB", (180, 160), (73, 40, 13))
        with patch.object(render, "DUST", dots):
            for t in (0, 0.12, 0.33):
                with self.subTest(t=t):
                    layer = Image.new("RGBA", background.size)
                    draw = ImageDraw.Draw(layer)
                    for x, y, r, phase, speed in dots:
                        xx = x + 14 * math.sin(t * 0.5 + phase)
                        yy = (y - t * speed) % 1760 + 40
                        alpha = int(70 + 130 * (0.5 + 0.5 * math.sin(t * 1.7 + phase * 3)))
                        draw.ellipse((xx - r, yy - r, xx + r, yy + r), fill=(246, 226, 160, alpha))
                    blurred = layer.filter(ImageFilter.GaussianBlur(1.4))
                    expected = Image.alpha_composite(background.convert("RGBA"), blurred).convert("RGB")
                    self.assertEqual(render.draw_dust(background.copy(), t).tobytes(), expected.tobytes())
