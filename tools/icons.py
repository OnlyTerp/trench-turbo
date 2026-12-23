"""Draws the toolbar icons: a "skip to end" mark on a 16-unit grid, so every
edge lands on a whole pixel at every size. Run: python tools/icons.py"""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / 'extension' / 'icons'
TILE, EDGE, LIME, GREY = (11, 11, 15, 255), (38, 38, 46, 255), (182, 255, 59, 255), (122, 122, 134, 255)
SS = 8  # drawn large, then reduced, for clean diagonals


def draw(size, colour):
    # The store asks for 16 px of clear space around the 128 px icon.
    pad = 16 if size == 128 else 0
    unit = (size - 2 * pad) * SS / 16
    big = Image.new('RGBA', (size * SS, size * SS), (0, 0, 0, 0))
    d = ImageDraw.Draw(big)
    o = pad * SS
    at = lambda x, y: (o + x * unit, o + y * unit)
    box = lambda x0, y0, x1, y1: [*at(x0, y0), at(x1, y1)[0] - 1, at(x1, y1)[1] - 1]
    d.rounded_rectangle(box(0, 0, 16, 16), radius=3.6 * unit, fill=TILE,
                        outline=EDGE if size >= 48 else None, width=round(SS * (size - 2 * pad) / 96) or 1)
    d.polygon([at(3, 3), at(11, 8), at(3, 13)], fill=colour)
    d.rectangle(box(11, 3, 13, 13), fill=colour)
    return big.resize((size, size), Image.Resampling.BOX)


OUT.mkdir(exist_ok=True)
for size in (16, 32, 48, 128):
    draw(size, LIME).save(OUT / f'{size}.png', optimize=True)
    if size <= 32:
        draw(size, GREY).save(OUT / f'{size}-off.png', optimize=True)
