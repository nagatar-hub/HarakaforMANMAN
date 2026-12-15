"""Render one Tokyo Manman (manman-akihabara) store-pickup page as a video.

Black x gold luxury stage, deliberately different motion from the Oripark
left-slide: pickup cover -> dark stage; per card: the back flies
up from below, spins 1.5 turns decelerating to the face, the price pops in,
a short hold, then card + price plate burst into gold light particles while
the next card already launches underneath. The last card's particles do not
just die out: they swirl back together, assemble into the gold Tereka
Manman logo, a light sweep crosses it, the shop address and hours fade in underneath,
and the end card holds under the spotlight while the BGM fades (no
footnotes on the end card).

Input contract (same shape as the Oripark production renderer in
harakawebapp packages/job):  python3 render.py <directory>
  <directory>/sheet.png    buyback table fallback for pages without opening data
  <directory>/<i>.img      card face images, i = 0..n-1, in page order
  <directory>/back.img     optional card back (defaults to the bundled
                           Pokemon back in the private media directory)
  <directory>/page.json    {"checkedTime": "19:47",
                             "credit": "BGM：Energy Drink／Reo",
                             "cards": [{"price": 660000, "reference": 630000}, ...]}
Writes <directory>/video.mp4 (1080x1920, 30fps, H.264 + AAC).
Assets (BGM/SE/card back/logo) come from the private media/ directory or TOKYO_PICKUP_VIDEO_MEDIA_DIR.

Compilation mode (TikTok, all of one day's pickup cards in one video):
set "mode": "compilation" in page.json and provide <directory>/cover.png
(the finished 1080x1920 cover from cover.py: the day's highest card
blurred full-frame under the logo, the headline and the date) instead of
sheet.png. The cards/<i>.img pairs may arrive in any order; this renderer
sorts them by buyback price ascending (ties keep the caller's order), so
the blurred cover card is revealed last. A compilation may mix franchises,
so <directory>/<i>.back.img may give a card its own back, indexed like
<i>.img before sorting; cards without one use back.img, then the bundled
Pokemon back. Everything else -- the 2.90s cycle, so prices stay readable,
the price plate, the footnotes and the end card -- is the page mode
unchanged, except that the cover dissolves (slight push-in, blur and
darkening) into the stage, and the final, highest card holds 0.40s longer.
Compilation duration is 2.90n + 4.85 seconds (11 cards = 36.75s).

Duration scales with the number of cards on the page: a 0.90s thumbnail,
then one 2.90s cycle per card, then a 3.35s end card counted from the last
burst (4 cards = about 15.9s). Any count >= 1 works.
BGM: Reo "Energy Drink", sliced from 14.0s of the track at decode time,
0.7s fade-in, fade-out across the logo hold, no ducking in between.
"""
import json
import math
import os
import random
import subprocess
import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageEnhance, ImageOps

ASSETS = Path(os.environ.get("TOKYO_PICKUP_VIDEO_MEDIA_DIR", Path(__file__).resolve().parent / "media"))
W, H = 1080, 1920
FPS = 30
GOLD = (212, 175, 55)
GOLD_LIGHT = (246, 226, 160)

# Shop information shown under the end-card logo. Keep these together so a
# change of address or hours is a one-place edit. The address is split over
# two lines on purpose: on one line it would have to shrink to about 38px
# on the 1080px frame, too small to read at a glance on a phone.
STORE_ADDRESS_LINES = ("東京都千代田区外神田1-2-9", "ラオックス秋葉原本店4階")
STORE_HOURS = "営業時間・買取受付 12:00〜18:00"

# Page state, filled by setup() before any frame is drawn.
DIRECTORY = ITEMS = CHECKED = CREDIT = TOTAL = None
MODE = "page"
STARTS = []
STAGE = TABLE = BACK = BACKS = FACES = PLATES = BURSTS = None
LOGO = LOGO_TARGETS = None
CARD_H = 1195          # card box height: 856 wide x the standard card ratio


@lru_cache(maxsize=32)
def font(size):
    if os.name == "nt":
        path = Path(os.environ["WINDIR"]) / "Fonts" / "NotoSansJP-VF.ttf"
        face = ImageFont.truetype(str(path), size)
        face.set_variation_by_name("Bold")
        return face
    return ImageFont.truetype("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", size)


def load_image(path):
    with Image.open(path) as image:
        image = ImageOps.exif_transpose(image)
        if "A" in image.getbands():            # flatten on white, as printed
            bg = Image.new("RGB", image.size, (255, 255, 255))
            bg.paste(image, mask=image.getchannel("A"))
            return bg
        return image.convert("RGB")

def radial(center, inner, outer, radius, power=1.6):
    y, x = np.mgrid[0:H, 0:W].astype(float)
    d = np.hypot((x - center[0]) / radius[0], (y - center[1]) / radius[1])
    t = np.clip(d, 0, 1) ** power
    img = np.zeros((H, W, 3))
    for i in range(3):
        img[:, :, i] = inner[i] * (1 - t) + outer[i] * t
    return Image.fromarray(img.astype("uint8"), "RGB")


def vignette(img, strength=0.55):
    y, x = np.mgrid[0:H, 0:W].astype(float)
    d = np.hypot((x - W / 2) / (W * 0.72), (y - H / 2) / (H * 0.62))
    f = 1 - strength * np.clip(d - 0.45, 0, 1) ** 1.5
    return Image.fromarray((np.asarray(img, float) * f[:, :, None]).clip(0, 255).astype("uint8"))


def overlay(img, layer):
    # The destination is opaque RGB. Using the layer's alpha as the paste
    # mask gives the same source-over result without two frame conversions.
    img.paste(layer, (0, 0), layer)
    return img


def particles(img, seed, count, colors, y_range=(60, 1700), r_max=5, blur=1.2, alpha=200):
    rng = random.Random(seed)
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    for _ in range(count):
        x, y = rng.uniform(20, W - 20), rng.uniform(*y_range)
        r = rng.uniform(1, r_max)
        c = rng.choice(colors)
        d.ellipse([x - r, y - r, x + r, y + r], fill=c + (rng.randint(60, alpha),))
    return overlay(img, layer.filter(ImageFilter.GaussianBlur(blur)))


def sparkle(d, x, y, r, color, a=255):
    d.polygon([(x, y - r), (x + r * .14, y - r * .14), (x + r, y), (x + r * .14, y + r * .14),
               (x, y + r), (x - r * .14, y + r * .14), (x - r, y), (x - r * .14, y - r * .14)],
              fill=color + (a,))


def gradient_text(img, xy, text, size, colors, stroke=(20, 12, 0), stroke_w=3, glow=None):
    f = font(size)
    d0 = ImageDraw.Draw(img)
    box = d0.textbbox((0, 0), text, font=f, stroke_width=stroke_w)
    tw, th = box[2] - box[0], box[3] - box[1]
    m = Image.new("L", (tw + 8, th + 8), 0)
    ImageDraw.Draw(m).text((4 - box[0], 4 - box[1]), text, font=f, fill=255, stroke_width=stroke_w, stroke_fill=255)
    body = Image.new("L", m.size, 0)
    ImageDraw.Draw(body).text((4 - box[0], 4 - box[1]), text, font=f, fill=255)
    grad = np.zeros((m.height, m.width, 3))
    stops = np.linspace(0, 1, len(colors))
    for i in range(3):
        grad[:, :, i] = np.interp(np.linspace(0, 1, m.height), stops, [c[i] for c in colors])[:, None]
    tile = Image.new("RGBA", m.size, stroke + (0,))
    tile.putalpha(m)
    face = Image.fromarray(grad.astype("uint8")).convert("RGBA")
    face.putalpha(body)
    tile = Image.alpha_composite(tile, face)
    px, py = xy[0] - tile.width // 2, xy[1]
    if glow:
        g = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        sil = Image.new("RGBA", m.size, glow + (0,))
        sil.putalpha(m)
        g.paste(sil, (px, py), sil)
        img = overlay(img, g.filter(ImageFilter.GaussianBlur(16)))
        img = overlay(img, g.filter(ImageFilter.GaussianBlur(6)))
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    layer.paste(tile, (px, py), tile)
    return overlay(img, layer)


def fit_size(text, size, max_w):
    d = ImageDraw.Draw(Image.new("RGB", (10, 10)))
    while d.textlength(text, font=font(size)) > max_w:
        size -= 2
    return size


# ------------------------------------------------------------------ timing
TABLE_HOLD = 0.90          # thumbnail hold
TRANSITION = 0.45          # table darkens into the stage
FIRST = 1.25               # first card launch (overlaps the transition tail)
CYCLE = 2.90               # launch to launch
LAUNCH = 0.48              # fly up + overshoot settle
SPIN_T0, SPIN = 0.48, 0.72  # 1.5 turns, decelerating
PRICE_T = 1.32             # price pops in (no count-up)
BURST_T = 2.55             # particle burst; next launch at 2.90 overlaps it

# Compilation only. The card cycle stays 2.90s exactly as the page mode:
# shortening it would cut the hold in which the price and reference price
# are read. Only the opening differs (a cover needs longer to dissolve
# than a table needs to darken) and the last card gets a longer hold.
COVER_TRANSITION = 0.70    # cover push-in + blur + darkening into the stage
COVER_FIRST = 1.45         # first launch, overlapping the dissolve tail
LAST_HOLD_EXTRA = 0.40     # extra hold on the highest card, the reveal
OPENING_TRANSITION = TRANSITION
FIRST_LAUNCH = FIRST


def burst_time(i):
    """Seconds from card i's launch to its burst."""
    extra = LAST_HOLD_EXTRA if MODE == "compilation" and i == len(ITEMS) - 1 else 0.0
    return BURST_T + extra

# End card, timed from the last burst: the particles scatter, swirl back
# together into the logo, a sweep crosses it, then it simply holds.
END_TAIL = 3.35            # last burst to the end; logo + shop info readable ~2s
END_CONVERGE = (0.30, 1.05)  # particles turn around and assemble the logo
LOGO_IN = (0.72, 1.08)     # logo materialises as the particles arrive
LOGO_HIT = 1.10            # logo decided (metal title SE)
LOGO_SWEEP = (1.12, 1.62)  # one light sweep, same family as the card stop
STORE_INFO_IN = (1.22, 1.62)  # address/hours rise in quietly under the sweep
LOGO_W, LOGO_CY = 940, 735    # raised from the logo-only card to seat the shop info
STORE_INFO_CY = 1230          # plate centre; bottom stays clear of the platform UI band

CARD_W = 856
CARD_CX, CARD_CY = 540, 762
PLATE = (70, 1268, 940, 272)


def clamp(t):
    return max(0.0, min(1.0, t))


def ease_out_back(t, s=1.35):
    t = clamp(t) - 1
    return 1 + (s + 1) * t ** 3 + s * t ** 2


def ease_out_quart(t):
    return 1 - (1 - clamp(t)) ** 4


def ease_out_cubic(t):
    return 1 - (1 - clamp(t)) ** 3


def smooth(t):
    t = clamp(t)
    return t * t * (3 - 2 * t)


# ------------------------------------------------------------------- stage
def stage():
    img = radial((540, 760), (58, 48, 30), (6, 5, 6), (760, 1050), power=1.35)
    cone = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(cone).polygon([(452, -40), (628, -40), (1010, 1560), (70, 1560)],
                                 fill=(255, 232, 180, 72))
    img = overlay(img, cone.filter(ImageFilter.GaussianBlur(70)))
    cone2 = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(cone2).polygon([(500, -40), (580, -40), (880, 1500), (200, 1500)],
                                  fill=(255, 240, 200, 34))
    img = overlay(img, cone2.filter(ImageFilter.GaussianBlur(50)))
    floor = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(floor).ellipse([90, 1420, 990, 1640], fill=(230, 196, 110, 70))
    img = overlay(img, floor.filter(ImageFilter.GaussianBlur(55)))
    img = particles(img, 11, 260, [GOLD, GOLD_LIGHT, (255, 240, 200)], r_max=3.4, alpha=150)
    d = ImageDraw.Draw(img)
    d.rectangle([26, 26, W - 27, H - 27], outline=(150, 122, 58), width=2)
    d.rectangle([40, 40, W - 41, H - 41], outline=(96, 78, 38), width=1)
    for cx, cy in [(26, 26), (W - 27, 26), (26, H - 27), (W - 27, H - 27)]:
        d.polygon([(cx, cy - 13), (cx + 13, cy), (cx, cy + 13), (cx - 13, cy)], fill=GOLD)
    return vignette(img, 0.35)


_rng = random.Random(7)
DUST = [(_rng.uniform(50, W - 50), _rng.uniform(60, 1700), _rng.uniform(1.2, 3.6),
         _rng.uniform(0, 6.28), _rng.uniform(6, 20)) for _ in range(150)]


def draw_dust(img, t):
    # Restrict the blur to small occupied areas. Include neighboring dots in
    # the halo of each tile so overlaps and tile boundaries stay seamless.
    tile_size, padding = 64, 8  # exceeds the support of Pillow's 1.4px blur
    tiles = {}
    for x, y, r, ph, sp in DUST:
        yy = (y - t * sp) % 1760 + 40
        xx = x + 14 * math.sin(t * 0.5 + ph)
        a = int(70 + 130 * (0.5 + 0.5 * math.sin(t * 1.7 + ph * 3)))
        left, top, right, bottom = int(xx - r), int(yy - r), int(xx + r), int(yy + r)
        for col in range((left - padding) // tile_size, (right + padding) // tile_size + 1):
            for row in range((top - padding) // tile_size, (bottom + padding) // tile_size + 1):
                tiles.setdefault((col, row), []).append((left, top, right, bottom, a))
    for (col, row), dots in tiles.items():
        left = min(dot[0] for dot in dots) - padding
        top = min(dot[1] for dot in dots) - padding
        width = max(dot[2] for dot in dots) + padding + 1 - left
        height = max(dot[3] for dot in dots) + padding + 1 - top
        layer = Image.new("RGBA", (width, height))
        draw = ImageDraw.Draw(layer)
        for x0, y0, x1, y1, alpha in dots:
            draw.ellipse((x0 - left, y0 - top, x1 - left, y1 - top), fill=(246, 226, 160, alpha))
        layer = layer.filter(ImageFilter.GaussianBlur(1.4))
        x, y = max(left, col * tile_size), max(top, row * tile_size)
        patch = layer.crop((x - left, y - top, min(width, (col + 1) * tile_size - left),
                            min(height, (row + 1) * tile_size - top)))
        img.paste(patch, (x, y), patch)
    return img


# ------------------------------------------------------------------- cards
def rounded(src, width):
    h = round(width * src.height / src.width)
    im = src.resize((width, h), Image.Resampling.LANCZOS).convert("RGBA")
    mask = Image.new("L", im.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, width - 1, h - 1], radius=36, fill=255)
    im.putalpha(mask)
    return im


def price_plate(item):
    """RGBA plate tile (with shadow padding) matching the A still."""
    pad = 40
    x, y, w, h = pad, pad, PLATE[2], PLATE[3]
    tile = Image.new("RGBA", (w + 2 * pad, h + 2 * pad), (0, 0, 0, 0))
    sh = Image.new("RGBA", tile.size, (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([x, y + 14, x + w, y + h + 14], radius=18,
                                         fill=(0, 0, 0, 200))
    tile = Image.alpha_composite(tile, sh.filter(ImageFilter.GaussianBlur(16)))
    d = ImageDraw.Draw(tile)
    d.rounded_rectangle([x, y, x + w, y + h], radius=18, fill=(14, 12, 10, 255),
                        outline=GOLD + (255,), width=3)
    d.line([x + 46, y + h - 4, x + w - 46, y + h - 4], fill=GOLD + (255,), width=5)
    # gold gradient price, rendered on a temp RGB then keyed back in
    tmp = Image.new("RGB", (W, H), (14, 12, 10))
    text = f"¥{item['price']:,}"
    tmp = gradient_text(tmp, (W // 2, 26), text, fit_size(text, 156, w - 70),
                        [(255, 244, 196), (232, 198, 96), (168, 128, 42), (240, 214, 130)])
    tile.paste(tmp.crop(((W - w) // 2 + 4, 0, (W + w) // 2 - 4, 196)), (x + 4, y + 4))
    d = ImageDraw.Draw(tile)
    d.rounded_rectangle([x, y, x + w, y + h], radius=18, outline=GOLD + (255,), width=3)
    d.text((x + w // 2, y + 202), f"※1参考価格：¥{item['reference']:,}",
           font=font(52), anchor="mt", fill=(206, 198, 182, 255))
    return tile, pad


def shade(im, f):
    if f >= 0.999:
        return im
    values = [int(channel * f) for channel in range(256)]
    return im.point(values * 3 + list(range(256)))


def paste_center(img, tile, cx, cy, alpha=1.0):
    if alpha < 1.0:
        tile = tile.copy()
        tile.putalpha(tile.getchannel("A").point(lambda a: int(a * alpha)))
    layer = Image.new("RGBA", tile.size)
    layer.paste(tile, (0, 0), tile)
    img.paste(layer, (round(cx - tile.width / 2), round(cy - tile.height / 2)), layer)
    return img


def shadow_mask(w, cy, strength):
    layer = Image.new("L", (W, H))
    ImageDraw.Draw(layer).rounded_rectangle(
        [CARD_CX - w / 2 + 8, cy - CARD_H / 2 + 34, CARD_CX + w / 2 + 8, cy + CARD_H / 2 + 34],
        radius=36, fill=strength)
    return layer.filter(ImageFilter.GaussianBlur(24))


@lru_cache(maxsize=1)
def landed_shadow():
    return shadow_mask(CARD_W, CARD_CY, 200)


def card_shadow(img, w, cy, strength=200):
    mask = landed_shadow() if (w, cy, strength) == (CARD_W, CARD_CY, 200) else shadow_mask(w, cy, strength)
    img.paste((0, 0, 0), (0, 0, W, H), mask)
    return img


def light_sweep_tile(face, u):
    """u 0..1: a warm sheen band travelling across the card."""
    w, h = face.size
    y, x = np.mgrid[0:h, 0:w].astype(float)
    pos = (x / w) * 0.82 + (y / h) * 0.38
    center = -0.15 + u * 1.5
    band = np.exp(-((pos - center) ** 2) / (2 * 0.10 ** 2 / 9))
    a = (band * 165 * (np.asarray(face.getchannel("A"), float) / 255)).astype("uint8")
    sheen = Image.new("RGBA", face.size, (255, 246, 214, 0))
    sheen.putalpha(Image.fromarray(a))
    return Image.alpha_composite(face, sheen)


# --------------------------------------------------------------- particles
def make_burst(seed):
    rng = random.Random(seed)
    parts = []
    rects = [(CARD_CX - CARD_W / 2, CARD_CY - CARD_H / 2, CARD_W, CARD_H, 680),
             (PLATE[0], PLATE[1], PLATE[2], PLATE[3], 230)]
    for rx, ry, rw, rh, n in rects:
        for _ in range(n):
            x, y = rx + rng.uniform(0, rw), ry + rng.uniform(0, rh)
            dx, dy = x - CARD_CX, y - (CARD_CY + 90)
            dist = max(60.0, math.hypot(dx, dy))
            speed = rng.uniform(160, 880) * (0.45 + dist / 700)
            ang = math.atan2(dy, dx) + rng.gauss(0, 0.35)
            parts.append(dict(
                x=x, y=y, vx=math.cos(ang) * speed, vy=math.sin(ang) * speed - rng.uniform(60, 300),
                r=rng.choice([1.6, 2.2, 2.8, 3.6, 4.6, 6.0]),
                c=rng.choice([(255, 240, 195), (246, 220, 140), (232, 198, 96),
                              (255, 252, 235), (212, 175, 55)]),
                ph=rng.uniform(0, 6.28), life=rng.uniform(0.55, 1.05),
                star=rng.random() < 0.035))
    return parts


def _burst_pos(p, t):
    drag = (1 - math.exp(-2.6 * t)) / 2.6          # eased travel
    return (p["x"] + p["vx"] * drag + 16 * math.sin(t * 5 + p["ph"]) * t,
            p["y"] + p["vy"] * drag - 130 * t * t + 60 * t ** 3)   # rise, then settle


def draw_burst(img, parts, t):
    """t seconds since the burst."""
    if t < 0 or t > 1.15:
        return img
    # opening flash
    if t < 0.14:
        f = (1 - t / 0.14) ** 1.5
        layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        ImageDraw.Draw(layer).ellipse([CARD_CX - 620, CARD_CY - 620, CARD_CX + 620, CARD_CY + 760],
                                      fill=(255, 236, 185, int(125 * f)))
        img = overlay(img, layer.filter(ImageFilter.GaussianBlur(90)))
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    for p in parts:
        if t > p["life"]:
            continue
        x, y = _burst_pos(p, t)
        fade = clamp(1 - (t / p["life"]) ** 2.2)
        tw = 0.65 + 0.35 * math.sin(t * 22 + p["ph"] * 4)
        a = int(255 * fade * tw)
        if a <= 4:
            continue
        r = p["r"] * (1.25 - 0.45 * t)
        if p["star"]:
            sparkle(d, x, y, r * 5.2, p["c"], a)
        else:
            d.ellipse([x - r, y - r, x + r, y + r], fill=p["c"] + (a,))
    img = overlay(img, layer.filter(ImageFilter.GaussianBlur(7)))   # glow
    return overlay(img, layer)


# ---------------------------------------------------------------- end card
def _end_pos(p, target, t):
    """Scatter position pulled, with a swirl, onto a point of the logo."""
    x, y = _burst_pos(p, t)
    u = smooth((t - END_CONVERGE[0]) / (END_CONVERGE[1] - END_CONVERGE[0]))
    if u <= 0:
        return x, y, 0.0
    dx, dy = target[0] - x, target[1] - y
    dist = max(1.0, math.hypot(dx, dy))
    swirl = 90 * math.sin(math.pi * u) * math.sin(p["ph"] * 3)   #舞いながら集まる
    return (x + dx * u - dy / dist * swirl,
            y + dy * u + dx / dist * swirl - 40 * math.sin(math.pi * u), u)


@lru_cache(maxsize=1)
def store_info_tile():
    """Black-and-gold shop plate for the end card (RGBA, shadow padding).

    The spotlight is at its brightest where the address sits, so the text
    gets the same dark plate treatment as the price rather than relying on
    a text stroke: off-white address, a hairline gold rule with the stage's
    diamond, then the hours in pale gold.
    """
    pad, w, h = 36, 900, 350
    tile = Image.new("RGBA", (w + 2 * pad, h + 2 * pad), (0, 0, 0, 0))
    sh = Image.new("RGBA", tile.size, (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([pad, pad + 12, pad + w, pad + h + 12],
                                         radius=18, fill=(0, 0, 0, 190))
    tile = Image.alpha_composite(tile, sh.filter(ImageFilter.GaussianBlur(16)))
    d = ImageDraw.Draw(tile)
    d.rounded_rectangle([pad, pad, pad + w, pad + h], radius=18,
                        fill=(12, 11, 9, 222), outline=GOLD + (255,), width=2)
    cx = pad + w // 2
    for i, line in enumerate(STORE_ADDRESS_LINES):
        d.text((cx, pad + 82 + i * 76), line, font=font(50), anchor="mm",
               fill=(243, 237, 224, 255))
    rule_y = pad + 222
    d.line([cx - 250, rule_y, cx - 28, rule_y], fill=(150, 122, 58, 255), width=2)
    d.line([cx + 28, rule_y, cx + 250, rule_y], fill=(150, 122, 58, 255), width=2)
    d.polygon([(cx, rule_y - 10), (cx + 10, rule_y), (cx, rule_y + 10),
               (cx - 10, rule_y)], fill=GOLD + (255,))
    d.text((cx, pad + 292), STORE_HOURS, font=font(50), anchor="mm",
           fill=GOLD_LIGHT + (255,))
    return tile


def draw_end(img, t):
    """t seconds since the last burst: particles assemble the logo, hold."""
    if t < 0:
        return img
    if t < 0.14:                                   # same opening flash as a burst
        f = (1 - t / 0.14) ** 1.5
        layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        ImageDraw.Draw(layer).ellipse([CARD_CX - 620, CARD_CY - 620, CARD_CX + 620, CARD_CY + 760],
                                      fill=(255, 236, 185, int(125 * f)))
        img = overlay(img, layer.filter(ImageFilter.GaussianBlur(90)))

    logo_u = smooth((t - LOGO_IN[0]) / (LOGO_IN[1] - LOGO_IN[0]))
    if logo_u > 0:
        # warm halo gathering behind the letters, then the logo itself
        halo = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        ImageDraw.Draw(halo).ellipse([540 - 560, LOGO_CY - 330, 540 + 560, LOGO_CY + 330],
                                     fill=(232, 198, 96, int(64 * logo_u)))
        img = overlay(img, halo.filter(ImageFilter.GaussianBlur(80)))
        tile = LOGO
        if LOGO_SWEEP[0] <= t < LOGO_SWEEP[1]:
            tile = light_sweep_tile(LOGO, (t - LOGO_SWEEP[0]) / (LOGO_SWEEP[1] - LOGO_SWEEP[0]))
        s = 0.965 + 0.035 * ease_out_back(logo_u, s=1.6)
        if abs(s - 1) > 0.001:
            tile = tile.resize((round(tile.width * s), round(tile.height * s)),
                               Image.Resampling.BICUBIC)
        sil = Image.new("RGBA", tile.size, (212, 175, 55, 0))
        sil.putalpha(tile.getchannel("A").point(lambda a: int(a * 0.38 * logo_u)))
        glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        glow.paste(sil, (540 - sil.width // 2, LOGO_CY - sil.height // 2), sil)
        img = overlay(img, glow.filter(ImageFilter.GaussianBlur(22)))
        img = paste_center(img, tile, 540, LOGO_CY, alpha=logo_u)
        if LOGO_HIT <= t < LOGO_HIT + 0.85:        # a few stars off the letters
            layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            d = ImageDraw.Draw(layer)
            rng = random.Random(31)
            for _ in range(22):
                x = 540 + rng.gauss(0, 360)
                y = LOGO_CY + rng.gauss(0, 165)
                ph = rng.uniform(0, 6.28)
                a = int(235 * clamp(1 - (t - LOGO_HIT) / 0.85)
                        * (0.35 + 0.65 * abs(math.sin(t * 7 + ph))))
                sparkle(d, x, y, rng.uniform(9, 30), (255, 240, 195), a)
            img = overlay(img, layer.filter(ImageFilter.GaussianBlur(1.5)))

    info_u = smooth((t - STORE_INFO_IN[0]) / (STORE_INFO_IN[1] - STORE_INFO_IN[0]))
    if info_u > 0:                                 # address + hours, under the logo
        img = paste_center(img, store_info_tile(), 540,
                           STORE_INFO_CY + 20 * (1 - info_u), alpha=info_u)

    if t < 1.34:                                   # particles, over the logo
        layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        d = ImageDraw.Draw(layer)
        gone = clamp(1 - (t - 1.02) / 0.32) if t > 1.02 else 1.0
        for p, target in zip(BURSTS[-1], LOGO_TARGETS):
            x, y, u = _end_pos(p, target, t)
            tw = 0.65 + 0.35 * math.sin(t * 22 + p["ph"] * 4)
            a = int(255 * gone * tw)
            if a <= 4:
                continue
            if 0 < u < 1:                          # short trail while travelling
                px, py, _ = _end_pos(p, target, max(0.0, t - 0.018))
                d.line([px, py, x, y], fill=p["c"] + (int(a * 0.30),), width=2)
            r = p["r"] * (1.25 - 0.35 * min(t, 1.0)) * (1 - 0.35 * u)
            if p["star"]:
                sparkle(d, x, y, r * 5.2, p["c"], a)
            else:
                d.ellipse([x - r, y - r, x + r, y + r], fill=p["c"] + (a,))
        img = overlay(img, layer.filter(ImageFilter.GaussianBlur(7)))   # glow
        img = overlay(img, layer)
    return img


# ------------------------------------------------------------------- intro
def table_frame():
    src = load_image(DIRECTORY / "sheet.png")
    fill = src.resize((round(W * 1.9), round(W * 1.9 * src.height / src.width)),
                      Image.Resampling.LANCZOS)
    fill = fill.crop(((fill.width - W) // 2, (fill.height - H) // 2,
                      (fill.width + W) // 2, (fill.height + H) // 2))
    img = ImageEnhance.Brightness(fill.filter(ImageFilter.GaussianBlur(46))).enhance(0.62)
    scale = min(W / src.width, H / src.height)
    fg = src.resize((round(src.width * scale), round(src.height * scale)),
                    Image.Resampling.LANCZOS)
    img.paste(fg, ((W - fg.width) // 2, (H - fg.height) // 2))
    return img


@lru_cache(maxsize=2)
def footer_layer(checked, credit, opacity):
    layer = Image.new("RGBA", (W, 180))
    d = ImageDraw.Draw(layer)
    # Align the last line with Oripark's footer (40, 1844 on a 1080 x 1920 frame).
    last_line_y = layer.height - 76
    for y, line in [(last_line_y - 52, f"※1 買取チェッカー調べ（{checked}時点）"), (last_line_y, credit)]:
        d.text((40, y), line, font=font(32), anchor="lm",
               fill=(235, 228, 214, opacity),
               stroke_width=3, stroke_fill=(5, 5, 8, opacity))
    return layer


def footnotes(img, alpha=1.0):
    layer = footer_layer(CHECKED, CREDIT, int(255 * alpha))
    img.paste(layer, (0, H - layer.height), layer)
    return img


# ------------------------------------------------------------------- frame
def draw_card(img, i, t):
    """t seconds since this card's launch. Returns img."""
    if t < 0 or t >= burst_time(i):
        return img
    face = FACES[i]
    back = BACKS[i]
    if t < SPIN_T0:                                   # fly up from below
        def pos(tt):
            e = ease_out_back(tt / LAUNCH)
            return CARD_CY + (1 - e) * 1420
        cy = pos(t)
        img = card_shadow(img, CARD_W, cy, 150)
        for dt, a in ((0.07, 0.20), (0.045, 0.32), (0.022, 0.45)):   # motion ghosts
            if t - dt > 0 and t < 0.34:
                img = paste_center(img, back, CARD_CX, pos(t - dt), a)
        # gold trail under the card
        if t < 0.36:
            layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            d = ImageDraw.Draw(layer)
            rng = random.Random(50 + i)
            for _ in range(90):
                x = CARD_CX + rng.gauss(0, 300)
                y = cy + CARD_H / 2 + rng.uniform(-40, 520)
                r = rng.uniform(1.5, 4.5)
                d.ellipse([x - r, y - r * 3, x + r, y + r * 3],
                          fill=(246, 220, 140, int(200 * (1 - t / 0.36))))
            img = overlay(img, layer.filter(ImageFilter.GaussianBlur(3)))
        return paste_center(img, back, CARD_CX, cy)

    spin_t = (t - SPIN_T0) / SPIN
    if spin_t < 1:                                    # 1.5 turns, decelerating
        theta = math.radians(540 * (1 - (1 - clamp(spin_t)) ** 2.4))
        c = math.cos(theta)
        tile = back if c >= 0 else face
        w = max(3, round(CARD_W * abs(c)))
        lift = -26 * math.sin(math.pi * clamp(spin_t))
        img = card_shadow(img, w, CARD_CY + lift, 190)
        squashed = shade(tile.resize((w, CARD_H), Image.Resampling.BICUBIC),
                         0.42 + 0.58 * abs(c))
        img = paste_center(img, squashed, CARD_CX, CARD_CY + lift)
        if abs(c) < 0.30:                             # gold edge flash
            layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            ImageDraw.Draw(layer).rectangle(
                [CARD_CX - 4, CARD_CY + lift - CARD_H / 2, CARD_CX + 4, CARD_CY + lift + CARD_H / 2],
                fill=(255, 238, 190, int(230 * (1 - abs(c) / 0.30))))
            img = overlay(img, layer.filter(ImageFilter.GaussianBlur(6)))
        return img

    # landed face: light sweep, then the price pops in
    stop = SPIN_T0 + SPIN
    bounce = 1 + 0.018 * math.exp(-9 * (t - stop)) * math.cos((t - stop) * 34)
    tile = face
    if t - stop < 0.42:
        tile = light_sweep_tile(face, (t - stop) / 0.42)
    if abs(bounce - 1) > 0.001:
        tile = tile.resize((round(CARD_W * bounce), round(CARD_H * bounce)),
                           Image.Resampling.BICUBIC)
    img = card_shadow(img, tile.width, CARD_CY)
    img = paste_center(img, tile, CARD_CX, CARD_CY)
    if t >= PRICE_T:
        u = clamp((t - PRICE_T) / 0.18)
        s = 0.72 + 0.28 * ease_out_back(u, s=2.2)
        plate, pad = PLATES[i]
        scaled = plate.resize((round(plate.width * s), round(plate.height * s)),
                              Image.Resampling.BICUBIC)
        img = paste_center(img, scaled, CARD_CX, PLATE[1] + PLATE[3] / 2,
                           alpha=clamp(u * 3))
        if u < 1:                                     # sparkle ring on the pop
            layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            d = ImageDraw.Draw(layer)
            rng = random.Random(9)
            for _ in range(26):
                ang = rng.uniform(0, 6.28)
                x = CARD_CX + math.cos(ang) * (430 + 90 * u)
                y = PLATE[1] + PLATE[3] / 2 + math.sin(ang) * (130 + 50 * u)
                sparkle(d, x, y, rng.uniform(10, 26) * (1 - u * 0.5),
                        (255, 240, 195), int(255 * (1 - u)))
            img = overlay(img, layer.filter(ImageFilter.GaussianBlur(1.5)))
    return img


def cover_dissolve(img, t):
    """Melt the full-frame blurred cover into the stage.

    A plain crossfade would leave the sharp logo and headline hanging over
    the stage, so the cover pushes in slightly while its own blur grows
    and it darkens: the copy dissolves first, the day's colour last, and
    the spotlight is already there underneath. The first card launches
    into the tail of this, as it does into the table's darkening.
    """
    u = smooth((t - TABLE_HOLD) / OPENING_TRANSITION)
    zoom = 1 + 0.055 * u
    big = TABLE.resize((round(W * zoom), round(H * zoom)), Image.Resampling.BICUBIC)
    cover = big.crop(((big.width - W) // 2, (big.height - H) // 2,
                      (big.width + W) // 2, (big.height + H) // 2))
    if u > 0.02:
        cover = cover.filter(ImageFilter.GaussianBlur(16 * u))
    cover = ImageEnhance.Brightness(cover).enhance(1 - 0.78 * u)
    return Image.blend(cover, img, u ** 1.15)


def frame(t):
    if t < TABLE_HOLD:
        return TABLE.copy()
    img = draw_dust(STAGE.copy(), t)
    starts = STARTS
    last_burst = starts[-1] + burst_time(len(ITEMS) - 1)
    for i, s in enumerate(starts[:-1]):               # bursts under the next card
        img = draw_burst(img, BURSTS[i], t - s - burst_time(i))
    for i, s in enumerate(starts):
        img = draw_card(img, i, t - s)
    img = draw_end(img, t - last_burst)               # last burst -> logo end card
    if t < TABLE_HOLD + OPENING_TRANSITION:           # opening leaves the stage
        if MODE == "compilation":
            return cover_dissolve(img, t)
        u = smooth((t - TABLE_HOLD) / TRANSITION)
        dark = ImageEnhance.Brightness(TABLE).enhance(1 - 0.92 * u)
        img = Image.blend(dark, img, u ** 1.4)
        return img
    # footnotes belong to the cards only: out as the last card bursts
    note_a = clamp((t - TABLE_HOLD - OPENING_TRANSITION) / 0.25) * clamp(1 - (t - last_burst) / 0.30)
    if note_a > 0:
        img = footnotes(img, note_a)
    return img


# ------------------------------------------------------------------- audio
SR = 48000
BGM_FADE_IN = 0.7          # gentle rise across the thumbnail hold; full level by the darkening


def load_audio(name, start=0, duration=None):
    segment = ["-ss", str(start), "-t", str(duration)] if duration is not None else []
    raw = subprocess.run(["ffmpeg", "-v", "error", *segment, "-i", str(ASSETS / name),
                          "-ac", "2", "-ar", str(SR), "-f", "f32le", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).astype(np.float64)


def place(mix, clip, at, gain=1.0, trim=None, fade_out=0.0, skip=0.0):
    a = clip[int(skip * SR):]
    if trim:
        a = a[:int(trim * SR)]
    a = a * gain
    if fade_out:
        n = min(len(a), int(fade_out * SR))
        a[-n:] *= np.linspace(1, 0, n)[:, None]
    s = int(at * SR)
    if s < 0:
        a, s = a[-s:], 0
    end = min(len(mix), s + len(a))
    if end > s:
        mix[s:end] += a[:end - s]


def soundtrack():
    mix = np.zeros((int(TOTAL * SR), 2))
    bgm = load_audio("bgm-energy-drink-reo.mp3", start=14, duration=TOTAL)
    if len(bgm) < len(mix):                                            # very long pages only
        bgm = np.tile(bgm, (len(mix) // len(bgm) + 1, 1))
    bgm = bgm[:len(mix)] * 0.42                                      # base level only
    n = int(BGM_FADE_IN * SR)
    bgm[:n] *= np.linspace(0, 1, n)[:, None] ** 1.5
    n = int(0.9 * SR)
    bgm[-n:] *= np.linspace(1, 0, n)[:, None] ** 1.5
    mix[:len(bgm)] += bgm

    se = {k: load_audio(f"se-{k}.mp3") for k in
          ("spotlight1", "machdash1", "metal-logo2", "text-impact2", "shine4", "kira2")}
    place(mix, se["spotlight1"], TABLE_HOLD + 0.12, gain=1.15)
    for i in range(len(ITEMS)):
        s = STARTS[i]
        place(mix, se["machdash1"], s - 0.04, gain=1.05, trim=0.62, fade_out=0.18)   # hyu
        place(mix, se["metal-logo2"], s + SPIN_T0 + SPIN - 0.02, gain=0.95, trim=0.9,
              fade_out=0.25)                                                          # spin stop
        place(mix, se["kira2"], s + SPIN_T0 + SPIN, gain=0.8, trim=0.7, fade_out=0.2)
        place(mix, se["text-impact2"], s + PRICE_T - 0.05, gain=1.15, trim=1.1,
              fade_out=0.3)                                                           # price pa
        place(mix, se["shine4"], s + burst_time(i) - 0.03, gain=1.5, trim=1.25,
              fade_out=0.45)                                                          # pan, particles
    last_burst = STARTS[-1] + burst_time(len(ITEMS) - 1)
    place(mix, se["metal-logo2"], last_burst + LOGO_HIT - 0.02, gain=1.0, trim=1.4,
          fade_out=0.5)                                                               # logo decided
    peak = np.max(np.abs(mix))
    if peak > 0.97:
        mix *= 0.97 / peak
    return mix

# -------------------------------------------------------------------- setup
def _card_tile(src):
    """Contain the artwork in the fixed card box, rounded corners, RGBA.

    Standard portrait cards fill the box exactly. Wider artwork (BOX and
    the like) is contained and centred, leaving the stage visible around
    it; the shadow and particle burst still use the full box.
    """
    scale = min(CARD_W / src.width, CARD_H / src.height)
    im = src.resize((max(1, round(src.width * scale)), max(1, round(src.height * scale))),
                    Image.Resampling.LANCZOS).convert("RGBA")
    mask = Image.new("L", im.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, im.width - 1, im.height - 1],
                                           radius=min(36, im.width // 2, im.height // 2), fill=255)
    im.putalpha(mask)
    tile = Image.new("RGBA", (CARD_W, CARD_H), (0, 0, 0, 0))
    tile.paste(im, ((CARD_W - im.width) // 2, (CARD_H - im.height) // 2), im)
    return tile


def setup(directory):
    global DIRECTORY, ITEMS, CHECKED, CREDIT, TOTAL, MODE, STARTS
    global OPENING_TRANSITION, FIRST_LAUNCH
    global STAGE, TABLE, BACK, BACKS, FACES, PLATES, BURSTS, LOGO, LOGO_TARGETS
    DIRECTORY = Path(directory)
    page = json.loads((DIRECTORY / "page.json").read_text(encoding="utf-8"))
    MODE = page.get("mode", "page")
    if MODE not in ("page", "compilation"):
        raise ValueError(f"unknown mode in page.json: {MODE!r}")
    cards = page["cards"]
    if not cards:
        raise ValueError("page.json has no cards")
    # Compilation order is the renderer's promise, not the caller's:
    # ascending buyback price, the cover's blurred card revealed last.
    # Ties keep the caller's order. Page mode keeps page order untouched.
    order = (sorted(range(len(cards)), key=lambda i: cards[i]["price"])
             if MODE == "compilation" else list(range(len(cards))))
    ITEMS = [cards[i] for i in order]
    CHECKED = page["checkedTime"]
    credit = page.get("credit", "BGM：Energy Drink／Reo")
    CREDIT = credit if credit.startswith("※2") else "※2 " + credit
    OPENING_TRANSITION = COVER_TRANSITION if MODE == "compilation" else TRANSITION
    FIRST_LAUNCH = COVER_FIRST if MODE == "compilation" else FIRST
    STARTS = [FIRST_LAUNCH + i * CYCLE for i in range(len(ITEMS))]
    TOTAL = STARTS[-1] + burst_time(len(ITEMS) - 1) + END_TAIL
    STAGE = stage()
    FACES = [_card_tile(load_image(DIRECTORY / f"{i}.img")) for i in order]
    back_path = DIRECTORY / "back.img"
    back = load_image(back_path if back_path.exists() else ASSETS / "card-back.jpg")
    BACK = _card_tile(ImageEnhance.Sharpness(back).enhance(1.6))
    # Per-card backs, indexed before sorting like the faces, so a mixed
    # compilation shows each franchise its own back. Page mode never
    # writes these files and keeps the single page back.
    BACKS = []
    for i in order:
        own = DIRECTORY / f"{i}.back.img"
        BACKS.append(_card_tile(ImageEnhance.Sharpness(load_image(own)).enhance(1.6))
                     if own.exists() else BACK)
    PLATES = [price_plate(it) for it in ITEMS]
    BURSTS = [make_burst(100 + i) for i in range(len(ITEMS))]
    # End-card logo: gold "買取 トレカ満満" from the original Illustrator
    # PDF, rasterised at 600dpi with the background layer switched off, so
    # the bundled PNG carries true transparency (4516x1903, no keying, no
    # fringe). Downscaling it to display width keeps the edges clean; do
    # not unsharp it, that only brings a halo back.
    with Image.open(ASSETS / "logo-manman.png") as logo:
        logo = logo.convert("RGBA")
    LOGO = logo.resize((LOGO_W, round(LOGO_W * logo.height / logo.width)),
                       Image.Resampling.LANCZOS)
    del logo
    if MODE == "compilation":
        TABLE = load_image(DIRECTORY / "cover.png").resize((W, H), Image.Resampling.LANCZOS)
    elif page.get("opening"):
        from x_cover import opening_frame
        TABLE = opening_frame(page, font, STAGE, LOGO)
    else:
        TABLE = table_frame()
    ys, xs = np.where(np.asarray(LOGO.getchannel("A")) > 140)
    rng = random.Random(2026)
    LOGO_TARGETS = [(540 - LOGO.width / 2 + xs[k], LOGO_CY - LOGO.height / 2 + ys[k])
                    for k in (rng.randrange(len(xs)) for _ in BURSTS[-1])]
    return page


def _frame_bytes(f):
    return np.asarray(frame(f / FPS), dtype=np.uint8).tobytes()


def render(directory):
    page = setup(directory)
    directory = Path(directory)
    audio = directory / "audio.f32"
    audio.write_bytes(soundtrack().astype(np.float32).tobytes())
    args = ["ffmpeg", "-y", "-v", "error",
            "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
            "-f", "f32le", "-ac", "2", "-ar", str(SR), "-i", str(audio),
            "-c:v", "libx264", "-threads", "2", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "192k",
            "-metadata", "comment=" + page.get("credit", ""),
            "-movflags", "+faststart", "-shortest", str(directory / "video.mp4")]
    n = round(TOTAL * FPS)
    # A running Tokyo generate job also holds the original card images in Node.
    workers = max(1, min(4, int(os.environ.get("PICKUP_VIDEO_WORKERS", 1))))
    with subprocess.Popen(args, stdin=subprocess.PIPE) as proc:
        try:
            if workers > 1 and os.name != "nt":   # fork inherits the page state
                from multiprocessing import get_context
                with get_context("fork").Pool(workers) as pool:
                    for start in range(0, n, workers):
                        for data in pool.map(_frame_bytes, range(start, min(n, start + workers))):
                            proc.stdin.write(data)
            else:
                for f in range(n):
                    proc.stdin.write(_frame_bytes(f))
        finally:
            proc.stdin.close()
        if proc.wait() != 0:
            raise RuntimeError("FFmpeg could not finish the pickup video")


if __name__ == "__main__":
    render(Path(sys.argv[1]))
