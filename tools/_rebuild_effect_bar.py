"""Rebuild EffectChoiceBar.png: dark-gray rim, thinner TL / thicker BR, TL light."""
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

OUT = Path(r"c:\Users\electrozone\Desktop\KirafanEdo(Windows PC)\KirafanWeb\assets\ui\EffectChoiceBar.png")
BACKUP = OUT.with_name("EffectChoiceBar.prev.png")

W, H = 280, 60
BODY = (182, 181, 181, 255)
BORDER = (40, 40, 48, 255)
RING = (52, 52, 60, 255)

# Previous light rim ~2px → TL half (~1), BR clearly thicker (~4.5)
ox0, oy0, ox1, oy1 = 2, 3, 273, 56
TL = 1.0
BR = 4.5

img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
draw = ImageDraw.Draw(img)

outer_r = (oy1 - oy0) / 2
draw.rounded_rectangle([ox0, oy0, ox1, oy1], radius=outer_r, fill=BORDER)

ix0, iy0 = ox0 + TL, oy0 + TL
ix1, iy1 = ox1 - BR, oy1 - BR
inner_r = max(1.0, (iy1 - iy0) / 2)
draw.rounded_rectangle([ix0, iy0, ix1, iy1], radius=inner_r, fill=BODY)

cx = (oy0 + oy1) / 2
cy = (oy0 + oy1) / 2
R = (oy1 - oy0) / 2 - 3.5
draw.ellipse([cx - R, cy - R, cx + R, cy + R], fill=BODY)
draw.ellipse([cx - R, cy - R, cx + R, cy + R], outline=RING, width=2)

# Soft light from top-left into body pixels (multiply-friendly)
arr = np.array(img, dtype=np.float32)
yy, xx = np.mgrid[0:H, 0:W]
nx = (xx - ox0) / max(1, ox1 - ox0)
ny = (yy - oy0) / max(1, oy1 - oy0)
light = np.clip(1.2 - 0.85 * nx - 1.0 * ny, 0.0, 1.0)
shade = np.clip(0.6 * ny + 0.4 * nx, 0.0, 1.0)
bodyish = (arr[:, :, 3] > 8) & (arr[:, :, 0] > 140)
for c in range(3):
    arr[:, :, c][bodyish] = np.clip(
        arr[:, :, c][bodyish] * (1.0 + 0.26 * light[bodyish] - 0.18 * shade[bodyish]),
        0,
        255,
    )

out = Image.fromarray(arr.astype(np.uint8), "RGBA")
if OUT.exists() and not BACKUP.exists():
    BACKUP.write_bytes(OUT.read_bytes())
out.save(OUT)

# Quick thickness check at mid-top vs mid-bottom / mid-left vs mid-right
a = np.array(out)
mid_x = (ox0 + ox1) // 2
mid_y = (oy0 + oy1) // 2


def run_len(vals, pred):
    n = 0
    for v in vals:
        if pred(v):
            n += 1
        elif n:
            break
    return n


top_run = run_len(a[: mid_y + 1, mid_x, 3], lambda v: v > 8)
# from top down: border then body — count until body gray
top_border = 0
for y in range(H):
    p = a[y, mid_x]
    if p[3] < 8:
        continue
    if p[0] < 140:
        top_border += 1
    else:
        break
bot_border = 0
for y in range(H - 1, -1, -1):
    p = a[y, mid_x]
    if p[3] < 8:
        continue
    if p[0] < 140:
        bot_border += 1
    else:
        break
left_border = 0
for x in range(W):
    p = a[mid_y, x]
    if p[3] < 8:
        continue
    if p[0] < 140:
        left_border += 1
    else:
        break
right_border = 0
for x in range(W - 1, -1, -1):
    p = a[mid_y, x]
    if p[3] < 8:
        continue
    if p[0] < 140:
        right_border += 1
    else:
        break
print("border px top/left/bottom/right:", top_border, left_border, bot_border, right_border)
print("wrote", OUT)
