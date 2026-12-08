#!/usr/bin/env python3
"""Generate the AURA-TIDES app icons (PNG) from code.  Usage: python scripts/make-icons.py public/icons"""
import math
import os
import sys

from PIL import Image, ImageDraw

OUT = sys.argv[1] if len(sys.argv) > 1 else "public/icons"
S = 2048  # supersampled canvas
BG = (7, 8, 13)
TEAL = (94, 234, 212)
INDIGO = (124, 156, 255)


def mix(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def render(maskable):
    img = Image.new("RGB", (S, S), BG)
    d = ImageDraw.Draw(img)
    cx = cy = S // 2
    r = S * (0.33 if maskable else 0.40)
    w = S * 0.045
    steps = 720
    for i in range(steps):
        t0 = 2 * math.pi * i / steps
        t1 = 2 * math.pi * (i + 1) / steps
        col = mix(TEAL, INDIGO, 0.5 - 0.5 * math.cos(t0 - 0.6))
        d.line(
            [(cx + r * math.cos(t0), cy + r * math.sin(t0)), (cx + r * math.cos(t1), cy + r * math.sin(t1))],
            fill=col,
            width=int(w),
        )
    for k, (amp, yoff, phase) in enumerate([(0.085, -0.07, 0.0), (0.075, 0.03, 0.9), (0.06, 0.13, 1.8)]):
        pts = []
        for i in range(401):
            u = i / 400.0
            x = cx - r * 0.72 + u * r * 1.44
            y = cy + S * yoff + math.sin(u * 2 * math.pi * 1.5 + phase) * S * amp * (0.55 + 0.45 * math.sin(u * math.pi))
            pts.append((x, y))
        col = mix(TEAL, INDIGO, k / 2.0)
        d.line(pts, fill=col, width=int(S * 0.03), joint="curve")
    moon = (cx + r * 0.42, cy - r * 0.44)
    d.ellipse([moon[0] - S * 0.035, moon[1] - S * 0.035, moon[0] + S * 0.035, moon[1] + S * 0.035], fill=(243, 246, 252))
    return img


def main():
    os.makedirs(OUT, exist_ok=True)
    base = render(False)
    for size in (192, 512):
        base.resize((size, size), Image.LANCZOS).save(os.path.join(OUT, "aura-%d.png" % size), optimize=True)
    render(True).resize((512, 512), Image.LANCZOS).save(os.path.join(OUT, "aura-maskable-512.png"), optimize=True)
    print("icons written to", OUT)


if __name__ == "__main__":
    main()
