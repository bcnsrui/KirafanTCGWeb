"""Recolor EffectChoiceBar light rim → dark gray; keep silhouette/circle intact."""
from pathlib import Path
import numpy as np
from PIL import Image

SRC = Path(r"c:\Users\electrozone\Desktop\KirafanEdo(Windows PC)\KirafanWeb\assets\ui\EffectChoiceBar.prev.png")
OUT = Path(r"c:\Users\electrozone\Desktop\KirafanEdo(Windows PC)\KirafanWeb\assets\ui\EffectChoiceBar.png")

# Original rim / AA light tones → dark gray family
# Body (~182) stays for multiply tint.
TARGET = np.array([96, 96, 104], dtype=np.float32)  # gray (not near-black)
BODY_L = 160  # below this luminance treated as body-ish; rim is brighter

im = Image.open(SRC).convert("RGBA")
a = np.array(im, dtype=np.float32)
rgb = a[:, :, :3]
alpha = a[:, :, 3]
lum = rgb.mean(axis=2)

# Rim / highlight strokes in the original: ~197–236 gray, not flat body 182
rim = (alpha > 20) & (lum >= 195)
# Soft AA between rim and body (188–195)
soft = (alpha > 20) & (lum >= 188) & (lum < 195)

# Map rim toward dark gray, preserve relative AA via blend with body
a[rim, 0:3] = TARGET
# soft edge: mix body-ish with target by how light it was
if soft.any():
    t = (lum[soft] - 188) / (195 - 188)
    t = t[:, None]
    body = rgb[soft]
    a[soft, 0:3] = body * (1 - t) + TARGET * t

out = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8), "RGBA")
out.save(OUT)
print("wrote", OUT, "rim_px", int(rim.sum()), "soft_px", int(soft.sum()))
