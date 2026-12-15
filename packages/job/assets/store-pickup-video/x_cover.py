"""Opening for a single X pickup page. No new lookups during video rendering."""
from datetime import date
from math import cos, sin, pi

from PIL import Image, ImageDraw, ImageFilter


def _backdrop(stage):
    # Keep the same spotlights and gold border as the card reveal. Never mutate
    # the stage itself: all subsequent frames use it as their background.
    img = stage.copy()
    rays = Image.new("RGBA", img.size)
    d = ImageDraw.Draw(rays)
    for i in range(36):
        a = i * pi / 18
        d.polygon([(540, 700)] + [(540 + 900*cos(t), 700 + 900*sin(t)) for t in (a, a+.065)],
                  fill=(255, 184, 56, 29 if i % 2 else 16))
    rays = rays.filter(ImageFilter.GaussianBlur(8))
    img.paste(rays, mask=rays)
    return img


def opening_frame(page, font, stage, logo):
    img = _backdrop(stage)
    draw = ImageDraw.Draw(img)
    info = page["opening"]
    day = date.fromisoformat(info["date"])
    low, high = info["minStores"], info["maxStores"]
    count = f"{low}店" if low == high else f"{low}〜{high}店"
    highlight = info.get("highlight")

    def label(y, value, size, color="#fff9ec", width=920, stroke=0, gold=False):
        # Position by visible ink so parentheses and full-width punctuation
        # don't skew centering. Shrink long product names without dropping the ID.
        value = " ".join(value.split())
        if not value:
            return
        face = font(size)
        advance = face.getlength(value)
        if advance > width:
            face = font(max(1, int(size * width / advance)))
        left, top, right, bottom = face.getbbox(value)
        mask = Image.new("L", (right-left+12, bottom-top+12))
        ImageDraw.Draw(mask).text((6-left, 6-top), value, font=face, fill=255,
                                  stroke_width=stroke, stroke_fill=255)
        mask = mask.crop(mask.getbbox())
        pos = (540-mask.width//2, y-mask.height//2)
        if gold:
            strip = Image.new("RGB", (1, 7))
            strip.putdata([(255, 249, 204), (255, 229, 147), (240, 191, 77),
                           (255, 245, 181), (255, 210, 94), (223, 162, 45), (255, 227, 126)])
            color = strip.resize(mask.size, Image.Resampling.BILINEAR)
            img.paste("#291600", (pos[0], pos[1]+10), mask)
        img.paste(color, pos, mask)

    def ribbon(y, value, size):
        for pad, color in [(5, "#f6ce75"), (0, "#b9181d")]:
            x, h = 86-pad, 78+pad
            draw.polygon([(x+36, y-h), (1080-x, y-h), (1044-x, y+h), (x, y+h)], fill=color)
        label(y, value, size, width=814, stroke=1)

    def rule(y, gap=0):
        for sign in (-1, 1):
            x = 540+sign*443
            draw.line((540+sign*gap, y, x, y), fill="#e9c877", width=3)
            draw.polygon([(x, y-9), (x+9, y), (x, y+9), (x-9, y)], fill="#ffe2a0")

    stamp = f"{day.month}/{day.day}（{'月火水木金土日'[day.weekday()]}）"
    rule(164, 254)
    label(164, stamp, 88, "#ffe9b1", width=440)
    if highlight:
        label(339, highlight["name"], 88)
        label(438, highlight.get("details", ""), 52, "#ffe4a0")
        label(568, "満満の店頭買取額", 56)
        label(735, f"¥{highlight['price']:,}", 245, gold=True, stroke=3)
        label(940, f"比較した{highlight['stores']}店の最高額  ¥{highlight['reference']:,}", 57)
        delta = highlight["price"] - highlight["reference"]
        ribbon(1120, f"満満は ＋¥{delta:,}", 112)
    else:
        ribbon(399, "買取チェッカー比べ", 87)
        label(746, "最高値", 316, gold=True, stroke=5)
        label(1048, f"{count}より高く買取", 108, stroke=1)
        rule(1160)
        label(1245, "売る前に、金額だけでも", 51, "#ffe7a9")

    brand = logo.resize((546, round(546*logo.height/logo.width)), Image.Resampling.LANCZOS)
    img.paste(brand, (540-brand.width//2, 1445-brand.height//2), brand)
    label(1632, "秋葉原店  ラオックス4階  ｜  買取 12〜18時", 44)
    rule(1700)
    label(1761, f"※買取チェッカー調べ（{page['checkedTime']}時点）・一部店舗公式表を参照", 36, "#f3e9cd")
    label(1820, f"比較{count}より高額な商品だけを掲載・金額は状態により変わります", 36, "#f3e9cd")
    return img
