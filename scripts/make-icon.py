"""Draws build/icon.png (1024 px), from which electron-builder makes the platform icons."""
import math
from PIL import Image, ImageDraw

S = 1024
cx = cy = S / 2
STOPS = [(0, (255, 122, 69)), (0.33, (255, 179, 71)), (0.66, (198, 243, 107)), (1, (255, 122, 69))]


def gradient(t):
    for (a, ca), (b, cb) in zip(STOPS, STOPS[1:]):
        if a <= t <= b:
            f = (t - a) / (b - a)
            return tuple(int(ca[i] + (cb[i] - ca[i]) * f) for i in range(3))
    return STOPS[-1][1]


img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
ImageDraw.Draw(img).rounded_rectangle([40, 40, S - 40, S - 40], radius=220, fill=(19, 17, 24, 255))

disc = Image.new('RGBA', (S, S), (0, 0, 0, 0))
px = disc.load()
for y in range(S):
    for x in range(S):
        dx, dy = x - cx, y - cy
        if math.hypot(dx, dy) <= 340:
            px[x, y] = (*gradient(((math.atan2(dy, dx) + math.pi * 0.9) / (2 * math.pi)) % 1), 255)
img.alpha_composite(disc)

grooves = Image.new('RGBA', (S, S), (0, 0, 0, 0))
g = ImageDraw.Draw(grooves)
for r in (290, 250, 205):
    g.ellipse([cx - r, cy - r, cx + r, cy + r], outline=(19, 17, 24, 70), width=7)
img.alpha_composite(grooves)

d = ImageDraw.Draw(img)
d.ellipse([cx - 110, cy - 110, cx + 110, cy + 110], fill=(19, 17, 24, 255))
d.ellipse([cx - 34, cy - 34, cx + 34, cy + 34], fill=(255, 122, 69, 255))
img.save('build/icon.png')
