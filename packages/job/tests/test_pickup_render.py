import math
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image, ImageDraw, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets" / "store-pickup-video"))
import render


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
