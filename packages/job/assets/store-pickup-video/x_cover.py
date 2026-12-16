"""Static first frame for a single X pickup page, based on its checked quotes."""
from datetime import date
from math import cos, pi, sin
from random import Random

from PIL import Image, ImageColor, ImageDraw, ImageFilter


def _gradient(size, *colors):
    strip = Image.new("RGB", (1, len(colors)))
    strip.putdata([ImageColor.getrgb(c) for c in colors])
    return strip.resize(size, Image.Resampling.BILINEAR)


def _glint(img, x, y, size):
    halo = Image.new("L", (96, 96))
    ImageDraw.Draw(halo).ellipse((29, 29, 67, 67), fill=205)
    img.paste("#ffbd31", (x-48, y-48), halo.filter(ImageFilter.GaussianBlur(12)))
    d = ImageDraw.Draw(img)
    d.polygon([(x, y-size), (x+4, y-4), (x+size, y), (x+4, y+4),
               (x, y+size), (x-4, y+4), (x-size, y), (x-4, y-4)], fill="#fffde2")


def _backdrop(stage):
    # The reveal reuses the original stage. Keep all the additional light on the cover.
    img = Image.blend(stage, _gradient(stage.size, "#390904", "#120907", "#090304",
                                      "#460904", "#090303", "#060406", "#090508"), .79)
    rays = Image.new("RGBA", img.size)
    d = ImageDraw.Draw(rays)
    rng = Random(26)
    for i in range(80):
        a = i*pi/40
        d.polygon([(540, 945)] + [(540 + 1220*cos(t), 945 + 1220*sin(t))
                                  for t in (a, a+rng.uniform(.01, .053))],
                  fill=(255, 162, 23, rng.randrange(18, 90)))
    rays = rays.filter(ImageFilter.GaussianBlur(5))
    shade = _gradient((1, img.height), "#aaaaaa", "#333333", "#ffffff",
                      "#ffffff", "#080808", "#000000").convert("L")
    img = Image.composite(Image.alpha_composite(img.convert("RGBA"), rays).convert("RGB"),
                          img, shade.resize(img.size))
    d = ImageDraw.Draw(img, "RGBA")
    for _ in range(560):
        x, y = rng.randint(0, 1080), rng.randint(0, 1600)
        if 155 < x < 925 and y > 300:
            continue
        r = rng.randrange(1, 5)
        d.polygon([(x-r, y), (x, y-2*r), (x+r, y), (x, y+2*r)],
                  fill=(255, rng.randint(155, 229), 74, rng.randint(70, 224)))
    for inset, color, width in ((24, "#ba8736", 3), (37, "#785023", 1)):
        d.rectangle((inset, inset, 1079-inset, 1919-inset), outline=color, width=width)
    _glint(img, 66, 1095, 26)
    _glint(img, 994, 1232, 18)
    return img


def _crown(img):
    d = ImageDraw.Draw(img)
    # Mirrored laurel branches and faceted gold crown.
    for sign in (-1, 1):
        for i in range(9):
            x = 540 + sign*(210 + 27*i)
            y = 248 - i*i*2
            for dx, dy, color in [(8, -47, "#ffdc76"), (51, 2, "#dc982c")]:
                d.polygon([(x, y), (x+sign*(dx*.5-9), y+dy*.5-9), (x+sign*dx, y+dy),
                           (x+sign*(dx*.5+9), y+dy*.5+9)], fill=color)
        d.line([(540+sign*(184+27*i), 248-i*i*1.6) for i in range(11)], "#ffcf58", 4)
    points = [(372, 119), (463, 184), (540, 83), (617, 184), (708, 119),
              (660, 245), (420, 245)]
    d.polygon(points, fill="#ffdf63", outline="#fff6bd", width=5)
    d.polygon([(540, 94), (540, 238), (608, 184)], fill="#ffac0c")
    for s in (-1, 1):
        d.polygon([(540+s*156, 134), (540+s*116, 237), (540+s*80, 191)], fill="#dc790b")
        d.polygon([(540+s*72, 196), (540+s*105, 237), (540+s*36, 237)], fill="#fff6b0")
    for x, y in points[:5:2]:
        d.ellipse((x-15, y-15, x+15, y+15), fill="#ffc832", outline="#fff6c3", width=4)
    d.rounded_rectangle((419, 250, 661, 270), radius=7, fill="#ffc13e", outline="#fff9bc", width=4)
    d.polygon([(540, 150), (567, 188), (540, 226), (513, 188)], "#c9120c", "#fffcd9", width=5)
    _glint(img, 650, 250, 39)
    _glint(img, 115, 319, 30)
    _glint(img, 924, 158, 27)


def _ink(font, text, size, width, stroke=0):
    # Center visible pixels, including when a trailing full-width bracket has side bearings.
    face = font(size)
    advance = face.getlength(text)
    if advance > width:
        face = font(max(1, int(size * width / advance)))
    left, top, right, bottom = face.getbbox(text, stroke_width=stroke)
    mask = Image.new("L", (right-left, bottom-top))
    ImageDraw.Draw(mask).text((-left, -top), text, font=face, fill=255, stroke_width=stroke)
    return mask.crop(mask.getbbox())


def _headline(img, font, y):
    # Separate the specular edge, extrusion and face so the counters stay open at feed size.
    for stroke, dy, color in [(14, 15, "#180400"), (12, 10, "#f9b135"), (10, 10, "#682000"),
                              (9, 0, "#200704"), (3, 0, "#fffad8"), (1, 0, None)]:
        mask = _ink(font, "最高値", 322, 966, stroke)
        mask = mask.resize((mask.width, round(.90*mask.height)), Image.Resampling.LANCZOS)
        if color is None:
            color = _gradient(mask.size, "#fffddd", "#ffed80", "#ffc422", "#e38301",
                              "#fffaad", "#ffdb39", "#ffb213", "#ffe889")
        img.paste(color, (540-mask.width//2, y-mask.height//2+dy), mask)
    _glint(img, 117, y-125, 53)
    _glint(img, 933, y+120, 48)


def opening_frame(page, font, stage, logo):
    img = _backdrop(stage)
    draw = ImageDraw.Draw(img)
    info = page["opening"]
    day = date.fromisoformat(info["date"])
    low, high = info["minStores"], info["maxStores"]
    count = f"{low}店" if low == high else f"{low}〜{high}店"
    highlight = info.get("highlight")

    def label(y, value, size, color="#fffaf0", width=920, stroke=0, x=540):
        value = " ".join(value.split())
        if value:
            mask = _ink(font, value, size, width, stroke)
            img.paste(color, (x-mask.width//2, y-mask.height//2), mask)

    def rule(y, gap=0):
        for sign in (-1, 1):
            x = 540+sign*449
            draw.line((540+sign*gap, y, x, y), fill="#f3c45e", width=3)
            draw.polygon([(x, y-9), (x+9, y), (x, y+9), (x-9, y)], fill="#ffe2a0")

    if highlight:
        name, details = highlight["name"], highlight.get("details") or ""
        title = f"{name}  {details}".strip()
        if details and font(46).getlength(title) > 920:
            label(85, name, 48)
            label(139, details, 42, "#ffeb9f")
        else:
            label(110, title, 64)
        label(221, "満満の店頭買取額", 52, "#ffeb9f", x=340)
        label(335, f"¥{highlight['price']:,}", 140, "#ffdf62", 545, 2, x=340)
        label(193, f"比較{highlight['stores']}店の最高額", 41, width=364, x=824)
        label(258, f"¥{highlight['reference']:,}", 67, width=364, x=824)
        delta = highlight["price"] - highlight["reference"]
        draw.rectangle((632, 309, 1016, 404), fill="#d00b0c")
        label(355, f"＋¥{delta:,}", 75, "#ffffff", 354, 1, x=824)
    else:
        _crown(img)
        rule(350, 314)
        label(350, "本日の買取表", 91, "#ffeb9f", stroke=1)

    # Keep all four identifiers inside the central square (y=420..1500).
    img.paste(_gradient((1080, 130), "#a30105", "#ed1114", "#cc0004", "#910003"), (0, 442))
    for y in (442, 571):
        draw.line((0, y, 1080, y), "#ffe298", 5)
    for x in (0, 1030):
        for offset in (0, 23):
            draw.polygon([(x+offset, 561), (x+offset+23, 452),
                          (x+offset+31, 452), (x+offset+8, 561)], "#ffbf48")
    label(506, "買取チェッカー調べ", 100, "#ffffff", stroke=2)
    _headline(img, font, 735)

    # Leave a gap for a centered play control between the headline and the wordmark.
    _glint(img, 540, 945, 42)
    brand = logo.resize((808, round(808*logo.height/logo.width)), Image.Resampling.LANCZOS)
    rule(1058, 184)
    img.paste(brand, (540-brand.width//2, 1165-brand.height//2), brand)

    stamp = _ink(font, f"{day.month}/{day.day}", 138, 530, 3)
    # Center the entire date including the weekday, even on single-digit days.
    radius, gap, y = 58, 30, 1412
    half_width = (stamp.width + gap + 2*radius)//2
    badge = 540 + half_width - radius
    img.paste("#ffffff", (540-half_width, y-stamp.height//2), stamp)
    draw.ellipse((badge-radius, y-radius, badge+radius, y+radius),
                 fill="#cd080c", outline="#ffe18f", width=4)
    label(y, "月火水木金土日"[day.weekday()], 83, "#ffffff", x=badge)
    rule(y, half_width+45)

    rule(1510)
    label(1594, "秋葉原店", 94, stroke=1)
    label(1693, "ラオックス4階  ｜  店頭買取 12〜18時", 51, "#ffdf94")

    label(1792, f"各商品につき{count}の買取額と比較（{page['checkedTime']}時点）", 42)
    label(1846, "※一部店舗の公式買取表を参照。金額は状態により変わります", 36, "#f3e9cd")
    return img
