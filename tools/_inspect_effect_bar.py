from PIL import Image
import numpy as np
from collections import Counter

im = Image.open(r"c:\Users\electrozone\Desktop\KirafanEdo(Windows PC)\KirafanWeb\assets\ui\EffectChoiceBar.png").convert("RGBA")
a = np.array(im)
w, h = im.size
opaque = a[a[:, :, 3] > 200]
cols = [tuple(int(x) for x in c) for c in opaque.reshape(-1, 4)]
print("top colors", Counter(cols).most_common(8))
ys, xs = np.where(a[:, :, 3] > 128)
print("bbox", int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max()))
row = a[h // 2]
print("mid colors:")
for x in range(0, w, 8):
    if row[x, 3] > 128:
        print(x, tuple(int(v) for v in row[x]))
