def hex_to_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))


def rgb_to_hex(r, g, b):
    return "#%02x%02x%02x" % (round(r), round(g), round(b))


def rgb_to_hsl(r, g, b):
    r, g, b = r / 255, g / 255, b / 255
    mx, mn = max(r, g, b), min(r, g, b)
    l = (mx + mn) / 2
    if mx == mn:
        return 0.0, 0.0, l
    d = mx - mn
    s = d / (2 - mx - mn) if l > 0.5 else d / (mx + mn)
    if mx == r:
        h = ((g - b) / d + (6 if g < b else 0)) / 6
    elif mx == g:
        h = ((b - r) / d + 2) / 6
    else:
        h = ((r - g) / d + 4) / 6
    return h * 360, s, l


def hsl_to_rgb(h, s, l):
    h = h / 360

    def f(p, q, t):
        if t < 0:
            t += 1
        if t > 1:
            t -= 1
        if t < 1 / 6:
            return p + (q - p) * 6 * t
        if t < 1 / 2:
            return q
        if t < 2 / 3:
            return p + (q - p) * (2 / 3 - t) * 6
        return p

    if s == 0:
        r = g = b = l
    else:
        q = l * (1 + s) if l < 0.5 else l + s - l * s
        p = 2 * l - q
        r, g, b = f(p, q, h + 1 / 3), f(p, q, h), f(p, q, h - 1 / 3)
    return r * 255, g * 255, b * 255


colors = {
    "summon": "#ffb35a",
    "heal": "#8adf66",
    "aoe": "#ff8fb3",
    "gauge": "#d4a06a",
    "draw": "#6bbcf5",
    "status": "#b88aff",
    "atk": "#f36f6f",
    "other": "#ffe14a",
    "def": "#f0e08a",
}
for name, hx in colors.items():
    r, g, b = hex_to_rgb(hx)
    h, s, l = rgb_to_hsl(r, g, b)
    s2 = min(1.0, s + 0.18)
    l2 = l - (0.05 if s >= 0.95 else 0.02)
    l2 = max(0.35, min(0.72, l2))
    print(f"{name}: {hx} -> {rgb_to_hex(*hsl_to_rgb(h, s2, l2))}")
