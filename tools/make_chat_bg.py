"""Builds the chat wallpaper: cuts the doodles out of a sketch sheet and scatters them (random place, size, tilt) on a dark tile.
   python tools/make_chat_bg.py SOURCE.jpg   ->  chat-bg-dark.jpg and chat-bg-light.jpg in app/ui and the phone assets"""
import math, os, random, shutil, sys
import numpy as np
from PIL import Image, ImageFilter

src = sys.argv[1]
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
random.seed(7)
im = Image.open(src).convert("L")
mask = im.point(lambda v: 255 if v > 110 else 0).filter(ImageFilter.MaxFilter(15))   # blur strokes of one doodle together
S = 3
small = np.array(mask.resize((im.width // S, im.height // S))) > 127
h, w = small.shape
lab = np.zeros((h, w), int); n = 0; boxes = []
for y in range(h):
    for x in range(w):
        if small[y, x] and not lab[y, x]:
            n += 1; st = [(y, x)]; lab[y, x] = n; ys = []; xs = []
            while st:
                cy, cx = st.pop(); ys.append(cy); xs.append(cx)
                for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    ny, nx = cy + dy, cx + dx
                    if 0 <= ny < h and 0 <= nx < w and small[ny, nx] and not lab[ny, nx]:
                        lab[ny, nx] = n; st.append((ny, nx))
            if len(ys) > 120 and (max(xs) - min(xs)) * S > 60 and (max(ys) - min(ys)) * S > 60: boxes.append((min(xs) * S, min(ys) * S, (max(xs) + 1) * S, (max(ys) + 1) * S))
print(len(boxes), "doodles found")
sprites = []
for b in boxes:
    c = im.crop(b).point(lambda v: max(0, v - 70) * 255 // 185)   # keep only the white strokes
    sprites.append(c)

W, H = 760, 1100
VARIANTS = {"light": ((236, 238, 242), (196, 200, 212)), "dark": ((37, 38, 44), (104, 108, 124))}
canvases = {k: Image.new("RGB", (W, H), v[0]) for k, v in VARIANTS.items()}
placed = []
tries = 0
while tries < 30000 and len(placed) < 102:
    tries += 1
    sp = random.choice(sprites)
    s = random.uniform(30, 52) / max(sp.size)
    t = sp.resize((max(8, int(sp.width * s)), max(8, int(sp.height * s))), Image.LANCZOS).rotate(random.uniform(-28, 28), expand=True, resample=Image.BICUBIC)
    r = max(t.size) / 2 + 9
    # wrap around the edges so the tile joins without a visible seam
    cx, cy = random.uniform(0, W), random.uniform(0, H)
    if any(math.hypot(((cx - px + W / 2) % W) - W / 2, ((cy - py + H / 2) % H) - H / 2) < r + pr for px, py, pr in placed): continue
    placed.append((cx, cy, r))
    for ox in (-W, 0, W):
        for oy in (-H, 0, H):
            pos = (int(cx - t.width / 2 + ox), int(cy - t.height / 2 + oy))
            for k, (bg, ink) in VARIANTS.items():
                canvases[k].paste(Image.new("RGB", t.size, ink), pos, t.point(lambda v: int(v * 0.45)))
print(len(placed), "placed")
for k, c in canvases.items():
    out = os.path.join(ROOT, "app", "ui", f"chat-bg-{k}.jpg")
    c.save(out, quality=78, optimize=True)
    shutil.copy(out, os.path.join(ROOT, "android", "src", "assets", "www", f"chat-bg-{k}.jpg"))
    print(out, os.path.getsize(out), "bytes")
