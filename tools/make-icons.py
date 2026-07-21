#!/usr/bin/env python3
"""Generate every raster icon Meeting Meter ships.

The mark is a half-circle gauge whose needle is pinned deep into the
red — a meter that has already gone too far. Everything is drawn
geometrically (no font dependency for the icons themselves), rendered
at 4x and downsampled, so the output is identical on any machine.

Usage:  python tools/make-icons.py
Writes: web/icons/*.png
"""

import math
import os

from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.join(HERE, "..", "web", "icons")

GRAPHITE = (22, 22, 26, 255)
BURN = (228, 87, 46, 255)
DIM = (74, 74, 82, 255)
PAPER = (250, 250, 247, 255)

SS = 4  # supersample factor


def draw_mark(size, content_scale=1.0, rounded=True, bg=GRAPHITE):
    """Render the gauge at `size` px. `content_scale` shrinks the mark
    inside the canvas, which is how the maskable variant keeps clear of
    Android's aggressive circular crop."""
    s = size * SS
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    if rounded:
        d.rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.22), fill=bg)
    else:
        d.rectangle([0, 0, s - 1, s - 1], fill=bg)

    cx, cy = s * 0.5, s * (0.5 + 0.13 * content_scale)
    r = s * 0.30 * content_scale
    width = max(1, int(s * 0.085 * content_scale))
    box = [cx - r, cy - r, cx + r, cy + r]

    # Gauge sweep: cool on the left, hot on the right.
    d.arc(box, start=180, end=292, fill=DIM, width=width)
    d.arc(box, start=292, end=360, fill=BURN, width=width)

    # Needle, buried at the far end of the red.
    angle = math.radians(337)
    length = r * 0.80
    tip = (cx + length * math.cos(angle), cy + length * math.sin(angle))
    needle_w = max(1, int(s * 0.038 * content_scale))
    d.line([cx, cy, tip[0], tip[1]], fill=PAPER, width=needle_w)

    cap = needle_w / 2
    d.ellipse([tip[0] - cap, tip[1] - cap, tip[0] + cap, tip[1] + cap], fill=PAPER)

    pivot = s * 0.052 * content_scale
    d.ellipse([cx - pivot, cy - pivot, cx + pivot, cy + pivot], fill=PAPER)
    inner = pivot * 0.42
    d.ellipse([cx - inner, cy - inner, cx + inner, cy + inner], fill=GRAPHITE)

    return img.resize((size, size), Image.Resampling.LANCZOS)


def find_font(candidates, size):
    for name in candidates:
        path = os.path.join(r"C:\Windows\Fonts", name)
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    for name in candidates:
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default()


def make_og_image(path, width=1200, height=630):
    """Social card. Text here does need a font; degrade gracefully."""
    img = Image.new("RGBA", (width, height), PAPER)
    d = ImageDraw.Draw(img)

    mark = draw_mark(260, content_scale=1.0)
    img.alpha_composite(mark, (90, (height - 260) // 2))

    bold = find_font(["segoeuib.ttf", "arialbd.ttf", "DejaVuSans-Bold.ttf"], 76)
    body = find_font(["segoeui.ttf", "arial.ttf", "DejaVuSans.ttf"], 34)
    mono = find_font(["consola.ttf", "cour.ttf", "DejaVuSansMono.ttf"], 56)

    x = 410
    d.text((x, 214), "Meeting Meter", font=bold, fill=GRAPHITE)
    d.text((x, 306), "Watch your meeting burn money", font=body, fill=(110, 110, 104, 255))
    d.text((x, 352), "in real time.", font=body, fill=(110, 110, 104, 255))
    d.text((x, 412), "$1,284.60", font=mono, fill=BURN)

    img.convert("RGB").save(path, "PNG", optimize=True)
    return path


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    written = []

    for size in (192, 512):
        path = os.path.join(OUT_DIR, f"icon-{size}.png")
        draw_mark(size).save(path, "PNG", optimize=True)
        written.append(path)

    # Maskable: full bleed, content pulled well inside the safe zone.
    path = os.path.join(OUT_DIR, "icon-maskable-512.png")
    draw_mark(512, content_scale=0.68, rounded=False).save(path, "PNG", optimize=True)
    written.append(path)

    # iOS applies its own mask and dislikes transparency.
    path = os.path.join(OUT_DIR, "apple-touch-icon.png")
    draw_mark(180, rounded=False).convert("RGB").save(path, "PNG", optimize=True)
    written.append(path)

    written.append(make_og_image(os.path.join(OUT_DIR, "og-image.png")))

    for path in written:
        print(f"  {os.path.relpath(path, os.path.join(HERE, '..'))}  "
              f"({os.path.getsize(path) / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
