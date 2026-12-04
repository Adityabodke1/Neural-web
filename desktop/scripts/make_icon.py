#!/usr/bin/env python3
"""Generate the NEURAL WEB app icon (PNG + ICO + ICNS) with Pillow."""
from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parents[1] / "build"
S = 1024
CYAN = (34, 211, 238)
CYAN_SOFT = (8, 145, 178)
INK = (5, 7, 13)


def rounded_mask(size: int, radius: int) -> Image.Image:
    m = Image.new("L", (size, size), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    return m


def background() -> Image.Image:
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    top = (10, 16, 28)
    bottom = (4, 6, 11)
    for y in range(S):
        t = y / (S - 1)
        c = tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3))
        d.line([(0, y), (S, y)], fill=c + (255,))
    # soft cyan bloom in the upper-left
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((-260, -340, 700, 560), fill=CYAN + (46,))
    glow = glow.filter(ImageFilter.GaussianBlur(150))
    img = Image.alpha_composite(img, glow)
    img.putalpha(rounded_mask(S, 224))
    return img


def network() -> Image.Image:
    layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    cx = cy = S / 2
    ring_r = 250
    nodes = []
    for i in range(6):
        a = math.radians(-90 + i * 60)
        nodes.append((cx + math.cos(a) * ring_r, cy + math.sin(a) * ring_r))
    inner = []
    for i in range(6):
        a = math.radians(-60 + i * 60)
        inner.append((cx + math.cos(a) * 122, cy + math.sin(a) * 122))

    # outer hexagon + spokes
    for i in range(6):
        d.line([nodes[i], nodes[(i + 1) % 6]], fill=CYAN_SOFT + (150,), width=7)
        d.line([nodes[i], inner[i]], fill=CYAN + (185,), width=8)
        d.line([inner[i], inner[(i + 1) % 6]], fill=CYAN + (120,), width=5)
        d.line([inner[i], (cx, cy)], fill=CYAN + (105,), width=4)

    # node halos
    for x, y in nodes + inner:
        r = 30 if (x, y) in nodes else 20
        d.ellipse((x - r, y - r, x + r, y + r), fill=CYAN + (55,))
    return layer


def foreground() -> Image.Image:
    layer = network()
    sharp = layer.copy()
    d = ImageDraw.Draw(sharp)
    cx = cy = S / 2
    ring_r = 250
    for i in range(6):
        a = math.radians(-90 + i * 60)
        x, y = cx + math.cos(a) * ring_r, cy + math.sin(a) * ring_r
        d.ellipse((x - 21, y - 21, x + 21, y + 21), fill=(224, 251, 255, 255))
        d.ellipse((x - 13, y - 13, x + 13, y + 13), fill=CYAN + (255,))
    for i in range(6):
        a = math.radians(-60 + i * 60)
        x, y = cx + math.cos(a) * 122, cy + math.sin(a) * 122
        d.ellipse((x - 9, y - 9, x + 9, y + 9), fill=(207, 250, 254, 255))
    d.ellipse((cx - 40, cy - 40, cx + 40, cy + 40), fill=(236, 254, 255, 255))
    d.ellipse((cx - 24, cy - 24, cx + 24, cy + 24), fill=CYAN + (255,))
    return sharp


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    img = background()
    glow = foreground().filter(ImageFilter.GaussianBlur(26))
    img = Image.alpha_composite(img, glow)
    img = Image.alpha_composite(img, foreground())

    # subtle inner border
    border = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(border).rounded_rectangle(
        (6, 6, S - 7, S - 7), radius=218, outline=CYAN + (38,), width=3
    )
    img = Image.alpha_composite(img, border)

    png = OUT / "icon.png"
    img.save(png)
    img.save(OUT / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48),
                                      (64, 64), (128, 128), (256, 256)])
    try:
        img.save(OUT / "icon.icns")
    except Exception as exc:  # Pillow builds without ICNS writer are fine
        print(f"icns skipped: {exc}")
    print(f"wrote {png}")


if __name__ == "__main__":
    main()
