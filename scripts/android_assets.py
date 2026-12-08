#!/usr/bin/env python3
"""AURA-TIDES · Android launcher icons and splash screens.

Regenerates every image under `android/app/src/main/res` from the web app's own icon
(`public/icons/aura-512.png`, the ring; `aura-maskable-512.png`, the ring with the safe-zone
padding) so the APK no longer shows the Capacitor template artwork.

    python3 scripts/android_assets.py        # needs ImageMagick (`convert`)

The ring in aura-512.png is centred at (255.5, 255.5) with an outer radius of 217 px; the
adaptive foreground is that ring on transparency inside the 72 dp safe zone of the 108 dp
canvas, over the app's dark background colour.
"""
import os
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")
RING = os.path.join(ROOT, "public", "icons", "aura-512.png")
MASKABLE = os.path.join(ROOT, "public", "icons", "aura-maskable-512.png")
BACKGROUND = "#07080d"  # the app background, and the icon's own backdrop
RING_CROP = 438  # 2 * (217 + 2): the ring and what is inside it
DENSITIES = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
FOREGROUND_RATIO = 0.62  # of the 108 dp canvas (the visible mask is 72 dp)


def convert(*args: str) -> None:
    subprocess.run(["convert", *args], check=True)


def circle_mask(size: int, path: str) -> None:
    """White disc on black, same size as the image it will mask."""
    r = size / 2
    convert("-size", f"{size}x{size}", "xc:black", "-fill", "white", "-draw", f"circle {r},{r} {r},0", "-alpha", "off", path)


def main() -> int:
    if not os.path.isdir(RES):
        print("android/app/src/main/res is missing: run `npx cap add android` first", file=sys.stderr)
        return 1
    with tempfile.TemporaryDirectory() as tmp:
        ring = os.path.join(tmp, "ring.png")
        crop = (512 - RING_CROP) // 2
        mask = os.path.join(tmp, "mask.png")
        circle_mask(RING_CROP, mask)
        # The ring on transparency (the dark backdrop outside it is cut away).
        convert(RING, "-crop", f"{RING_CROP}x{RING_CROP}+{crop}+{crop}", "+repage", mask, "-alpha", "off", "-compose", "CopyOpacity", "-composite", ring)

        written = []
        for density, scale in DENSITIES.items():
            folder = os.path.join(RES, f"mipmap-{density}")
            legacy = round(48 * scale)
            # Legacy square icon (API < 26 and launchers that ask for it): the maskable artwork.
            out = os.path.join(folder, "ic_launcher.png")
            convert(MASKABLE, "-resize", f"{legacy}x{legacy}", out)
            written.append(out)
            # Round variant: the same artwork inside a disc.
            disc = os.path.join(tmp, f"disc-{legacy}.png")
            circle_mask(legacy, disc)
            out = os.path.join(folder, "ic_launcher_round.png")
            convert(MASKABLE, "-resize", f"{legacy}x{legacy}", disc, "-alpha", "off", "-compose", "CopyOpacity", "-composite", out)
            written.append(out)
            # Adaptive foreground: 108 dp canvas, the ring inside the safe zone, transparent elsewhere.
            canvas = round(108 * scale)
            size = round(canvas * FOREGROUND_RATIO)
            out = os.path.join(folder, "ic_launcher_foreground.png")
            convert("-size", f"{canvas}x{canvas}", "xc:none", "(", ring, "-resize", f"{size}x{size}", ")", "-gravity", "center", "-composite", out)
            written.append(out)

        # Splash screens: the ring on the app's dark background, one per orientation and density.
        for folder in sorted(os.listdir(RES)):
            if not folder.startswith("drawable"):
                continue
            path = os.path.join(RES, folder, "splash.png")
            if not os.path.isfile(path):
                continue
            width, height = (int(v) for v in subprocess.run(["identify", "-format", "%w %h", path], check=True, capture_output=True, text=True).stdout.split())
            size = round(min(width, height) * 0.3)
            convert("-size", f"{width}x{height}", f"xc:{BACKGROUND}", "(", ring, "-resize", f"{size}x{size}", ")", "-gravity", "center", "-composite", path)
            written.append(path)

    print(f"wrote {len(written)} images under {os.path.relpath(RES, ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
