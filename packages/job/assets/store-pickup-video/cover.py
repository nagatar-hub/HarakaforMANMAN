"""Cover for the Tokyo Manman TikTok all-pickups compilation (1080x1920).

Approved design (B3, 2026-12-11): the day's highest-priced pickup card
fills the frame under a heavy blur -- its colour is recognisable, its
artwork is not -- with a dark top/bottom poster gradient, the gold rule
frame, and one centred block: the transparent shop logo, then
「超高価買取中！」, then the date a step below.  The same PNG is the
video's opening frame and the image uploaded as TikTok's cover, so it is
a deliverable in its own right, not a frame grab.

Usage:
    python3 cover.py <card-image> <YYYY-MM-DD|MM/DD> <output.png> [--logo PATH]

The logo defaults to logo-manman.png in render.ASSETS (the private media
directory, or TOKYO_PICKUP_VIDEO_MEDIA_DIR) -- the true-transparency PNG
rasterised from the Illustrator PDF.  Never go back to keying the white
JPEG: that left a white fringe and visible jaggies on the gold letters,
which is what the user rejected.

Copy is centred on the ink bounding box, not the advance width.  A
full-width '！' is a thin glyph in a wide cell, so centring the string
as a whole dragged the visible kanji block 23px left of the frame centre
(measured); the user spotted it by eye.  Measuring the drawn glyphs keeps
any date centred too.

This module deliberately reuses render.py's stage helpers (font,
vignette, particles, gradient_text, ...) so the cover and the video stay
in one visual family.  Keep the two files side by side.
"""
import argparse
import math
import re
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parent))
import render as r

W, H = r.W, r.H
PHRASE = "超高価買取中！"
GOLD_GRAD = [(255, 248, 205), (246, 214, 112), (190, 144, 48), (255, 226, 145)]
CREAM = (255, 249, 232)

# Approved constants.  Do not retune them per day: the cover is a series
# face in a profile grid, and only the blurred colour and date change.
BLUR_RADIUS = 26           # colour and silhouette survive, artwork does not
BACKGROUND_WIDTH = 1580    # card scaled to this width, then centre-cropped
BACKGROUND_TOP = 80        # crop starts this far into the scaled card
LOGO_WIDTH, LOGO_CY = 850, 720
PHRASE_Y = 965
DATE_Y, DATE_SIZE = 1295, 124   # own lower tier, clear of the caption band


def display_date(value):
    """'2026-12-10' -> '12/10' (zero-padded, as formatGenerationDate prints
    on the sheets); an 'MM/DD' string passes through unchanged."""
    match = re.fullmatch(r"\d{4}-(\d{2})-(\d{2})", value)
    if match:
        return f"{match[1]}/{match[2]}"
    if re.fullmatch(r"\d{2}/\d{2}", value):
        return value
    raise ValueError(f"date must be YYYY-MM-DD or MM/DD: {value!r}")


def _paste(img, tile, cx, cy):
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    layer.paste(tile, (round(cx - tile.width / 2), round(cy - tile.height / 2)), tile)
    return r.overlay(img, layer)


def _logo(img, logo, width=LOGO_WIDTH, cy=LOGO_CY, cx=540):
    im = logo.resize((width, round(width * logo.height / logo.width)),
                     Image.Resampling.LANCZOS)
    # soft black/gold halo keeps the gold logo legible over a yellow card
    for color, blur, alpha in [((0, 0, 0), 22, 210), ((212, 175, 55), 10, 90)]:
        sil = Image.new("RGBA", im.size, color + (0,))
        sil.putalpha(im.getchannel("A").point(lambda a, k=alpha: a * k // 255))
        img = _paste(img, sil.filter(ImageFilter.GaussianBlur(blur)), cx, cy + 5)
    return _paste(img, im, cx, cy)


def _background(card):
    # Full-frame daily colour: artwork sits behind the copy, heavily blurred.
    # Portrait cards scale to BACKGROUND_WIDTH exactly as approved; wider
    # artwork (a BOX day) scales up further so the crop never runs out of
    # image and pads black.
    width = max(BACKGROUND_WIDTH,
                math.ceil((H + BACKGROUND_TOP) * card.width / card.height))
    h = round(width * card.height / card.width)
    bg = card.resize((width, h), Image.Resampling.LANCZOS).filter(
        ImageFilter.GaussianBlur(BLUR_RADIUS))
    bg = ImageEnhance.Brightness(bg).enhance(.66)
    bg = ImageEnhance.Color(bg).enhance(1.08)
    img = bg.crop(((width - W) // 2, BACKGROUND_TOP,
                   (width - W) // 2 + W, BACKGROUND_TOP + H))
    # dark top/bottom poster gradient, luminous middle retained
    y = np.linspace(0, 1, H)[:, None]
    shade = 1 - .58 * np.clip((.34 - y) / .34, 0, 1) ** 1.4 \
        - .72 * np.clip((y - .55) / .45, 0, 1) ** 1.25
    img = Image.fromarray((np.asarray(img, float) * shade[:, :, None]).clip(0, 255).astype('uint8'))
    img = r.vignette(img, .42)
    img = r.particles(img, 73, 190, [r.GOLD_LIGHT, (255, 244, 205)],
                      y_range=(80, 1650), r_max=3.8, alpha=180)
    d = ImageDraw.Draw(img)
    d.rectangle([26, 26, W - 27, H - 27], outline=(205, 170, 82), width=2)
    d.rectangle([40, 40, W - 41, H - 41], outline=(130, 105, 50), width=1)
    for cx, cy in [(26, 26), (W - 27, 26), (26, H - 27), (W - 27, H - 27)]:
        d.polygon([(cx, cy - 13), (cx + 13, cy), (cx, cy + 13), (cx - 13, cy)], fill=r.GOLD)
    return img


def _ink_bbox(s, size, stroke=0):
    """Bounding box of the actually drawn glyphs (stroke included),
    relative to the text origin.  Pillow's textbbox/textlength report the
    advance width, so a full-width '！' -- a thin glyph in a wide cell --
    drags the visible kanji block left of centre when the string as a
    whole is centred.  Measuring the ink is what the eye judges."""
    m = Image.new("L", (1600, 500), 0)
    ImageDraw.Draw(m).text((200, 200), s, font=r.font(size), fill=255,
                           stroke_width=stroke, stroke_fill=255)
    return tuple(v - 200 for v in m.getbbox())


def _gradient_text_ink_centred(img, s, y, size, colors, cx=540, **kw):
    """r.gradient_text, shifted so the ink bbox centre lands on cx.
    Mirrors that function's tile geometry (textbbox + 8px, drawn at
    4-box[0]) to solve for the x it must be handed."""
    stroke_w = kw.get("stroke_w", 3)
    box = ImageDraw.Draw(img).textbbox((0, 0), s, font=r.font(size), stroke_width=stroke_w)
    ink = _ink_bbox(s, size, stroke_w)
    tile_w = (box[2] - box[0]) + 8
    ink_centre_in_tile = (4 - box[0]) + (ink[0] + ink[2]) / 2
    x = cx - ink_centre_in_tile + tile_w // 2
    return r.gradient_text(img, (round(x), y), s, size, colors, **kw)


def _sparkles(img, pts):
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    for x, y, s in pts:
        r.sparkle(d, x, y, s, (255, 238, 180), 230)
    return r.overlay(img, layer.filter(ImageFilter.GaussianBlur(1.2)))


def make_cover(card, date, logo):
    """card/logo are PIL images (logo RGBA), date is 'MM/DD'. Returns RGB."""
    img = _background(card)
    img = _logo(img, logo)
    img = _gradient_text_ink_centred(
        img, PHRASE, PHRASE_Y, r.fit_size(PHRASE, 142, 800),
        GOLD_GRAD, stroke=(15, 9, 0), stroke_w=5, glow=(120, 86, 18))
    # date: rules stay symmetric about 540, the digits sit on their ink centre
    y, size = DATE_Y, DATE_SIZE
    d = ImageDraw.Draw(img)
    f = r.font(size)
    tw = d.textlength(date, font=f)
    cy = y + size * 0.58
    for a, b in [(540 - tw / 2 - 150, 540 - tw / 2 - 34),
                 (540 + tw / 2 + 34, 540 + tw / 2 + 150)]:
        d.line([a, cy, b, cy], fill=r.GOLD, width=3)
        x = a if a < 540 else b
        d.polygon([(x, cy - 9), (x + 9, cy), (x, cy + 9), (x - 9, cy)], fill=r.GOLD)
    ink = _ink_bbox(date, size, 2)
    d.text((540 + tw / 2 - (ink[0] + ink[2]) / 2, y), date, font=f, anchor="mt",
           fill=CREAM, stroke_width=2, stroke_fill=(0, 0, 0))
    return _sparkles(img, [(165, 560, 24), (890, 640, 19), (850, 1500, 17)])


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("card", help="the day's highest-priced pickup card image")
    parser.add_argument("date", help="business date, YYYY-MM-DD or MM/DD")
    parser.add_argument("output", help="cover PNG to write (1080x1920)")
    parser.add_argument("--logo", default=None,
                        help="transparent logo PNG (default: render.ASSETS/logo-manman.png)")
    args = parser.parse_args(argv)
    logo_path = Path(args.logo) if args.logo else r.ASSETS / "logo-manman.png"
    with Image.open(logo_path) as logo:
        logo = logo.convert("RGBA")
    cover = make_cover(r.load_image(args.card), display_date(args.date), logo)
    cover.save(args.output)


if __name__ == "__main__":
    main()
