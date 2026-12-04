#!/usr/bin/env python3
"""Generate the NEURAL WEB app icon (PNG + ICO + ICNS) with Pillow.

Minimal mark: a geometric "N" on a dark rounded tile with one accent dot.
No glow, no neural-network motif.
"""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parents[1] / "build"
S = 1024
INK_TOP = (23, 26, 32)
INK_BOTTOM = (10, 11, 14)
TEXT = (231, 232, 234)
ACCENT = (139, 157, 255)


def rounded_mask(size: int, radius: int) -> Image.Image:
    m = Image.new("L", (size, size), 0)
    ImageDraw.Draw(m).rounded_rectangle(
        (0, 0, size - 1, size - 1), radius=radius, fill=255
    )
    return m


def background() -> Image.Image:
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    for y in range(S):
        t = y / (S - 1)
        c = tuple(int(INK_TOP[i] + (INK_BOTTOM[i] - INK_TOP[i]) * t) for i in range(3))
        d.line([(0, y), (S, y)], fill=c + (255,))
    img.putalpha(rounded_mask(S, 224))
    return img


def mark() -> Image.Image:
    layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    pad = 288
    top = pad
    bottom = S - pad
    left = pad
    right = S - pad
    width = 86
    # One clean N built from three overlapping shapes (no miter spikes).
    d.polygon(
        [(left, top), (left + width, top), (right, bottom), (right - width, bottom)],
        fill=TEXT + (255,),
    )
    d.rectangle((left, top, left + width, bottom), fill=TEXT + (255,))
    d.rectangle((right - width, top, right, bottom), fill=TEXT + (255,))
    r = 44
    d.ellipse((right - r, top - r, right + r, top + r), fill=ACCENT + (255,))
    return layer


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    img = background()
    img = Image.alpha_composite(img, mark())

    border = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(border).rounded_rectangle(
        (8, 8, S - 9, S - 9), radius=216,
        outline=(255, 255, 255, 22), width=3,
    )
    img = Image.alpha_composite(img, border)

    png = OUT / "icon.png"
    img.save(png)
    img.save(OUT / "icon.ico", sizes=[
        (16, 16), (24, 24), (32, 32), (48, 48),
        (64, 64), (128, 128), (256, 256),
    ])
    try:
        img.save(OUT / "icon.icns")
    except Exception as exc:  # Pillow builds without ICNS writer are fine
        print(f"icns skipped: {exc}")
    print(f"wrote {png}")


if __name__ == "__main__":
    main()
