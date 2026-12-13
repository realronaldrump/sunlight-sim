"""Print the Sunlight title landscape from the game's own USGS height tiles.

All illustration work happens here at build time. The first paint needs no game
code, tile requests, WebGL context, or access to the original source rasters.
"""

import json
import math
import random

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter, map_coordinates

from config import PUBLIC
from terrain_codec import decode

OUT = PUBLIC.parents[1] / "src" / "ui" / "sunlight"
TERRAIN = PUBLIC / "terrain"
W, H = 2560, 900
SEED = 1966


def sopris():
    # 4 m summit tiles over 8, 16 and 32 m surroundings. The finer grid wins.
    region = np.empty((2048, 2048), np.float32)
    for level in (5, 4, 3, 2):
        size = 256 << level
        step = 1 << level
        for e in range(8192 // size, 24576 // size):
            for n in range(-24576 // size, -8192 // size):
                tile = TERRAIN / f"L{level}/{e}_{n}.bin.gz"
                if not tile.exists():
                    if level == 5:
                        raise FileNotFoundError(tile)
                    continue
                grid = decode(tile.read_bytes())
                x, y = (e * size - 8192) // 8, (n * size + 24576) // 8
                q = 1 + np.arange(size // 8) * (8 / step)
                region[y : y + len(q), x : x + len(q)] = map_coordinates(
                    grid, np.meshgrid(q, q)[::-1], order=1
                )
    # Orthographic view from the top of Primo. Crop like a telephoto lens
    # and stretch the relief for the poster only. No changes to world heights.
    peaks = json.loads((TERRAIN / "sopris.json").read_text())["summits"]
    x0 = sum(p["x"] for p in peaks) / len(peaks)
    n0 = sum(p["n"] for p in peaks) / len(peaks)
    primo = next(
        lift
        for lift in json.loads((PUBLIC / "resort.json").read_text())["lifts"]
        if lift["name"] == "Primo"
    )
    x, _, z = primo["top"]
    a = math.atan2(x0 - x, -n0 - z)
    depth = np.arange(-5450, 2910, 7.0, dtype=np.float32)[:, None]
    across = (np.arange(W, dtype=np.float32)[None, :] / W - 0.48) * 11700
    e = x0 + depth * math.sin(a) - across * math.cos(a)
    n = n0 - depth * math.cos(a) - across * math.sin(a)
    altitude = map_coordinates(region, [(n + 24576) / 8, (e - 8192) / 8], order=1)
    projected = (3950 - altitude - depth * 0.042) * 0.265 + 30
    # Trace a vertical profile for every column, stopping at the first ridge
    # that would hide a slope. Quantize the lit facets into a few spot inks.
    along, sideways = np.gradient(gaussian_filter(altitude, 2.05), 7.0, 11700 / W)
    light = sideways * 0.95 + along * 0.26
    cuts = altitude - gaussian_filter(altitude, 9)
    value = light + cuts * 0.026 + (altitude - 3550) * 0.00034
    yp = np.minimum.accumulate(projected, axis=0)
    canvas = np.zeros((H, W), np.uint8)
    for x in range(W):
        yy = yp[:, x]
        top = int(max(0, round(yy[-1])))
        ys = np.arange(top, min(H, math.ceil(yy[0])))
        j = np.searchsorted(-yy, -ys).clip(0, len(yy) - 1)
        shade = value[j, x]
        ink = np.digitize(shade, [-0.32, -0.065, 0.095, 0.37]) + 1
        canvas[top:, x] = 1
        canvas[ys, x] = ink
    palette = np.array(
        [(0, 0, 0, 0)]
        + [
            (*bytes.fromhex(c), 255)
            for c in ("285474", "4781a1", "8ab4c1", "ebe9cc", "fff7df")
        ],
        dtype=np.uint8,
    )
    return Image.fromarray(palette[canvas])


def landscape():
    """Paint the nearer hills and relief-cut evergreens in poster coordinates."""
    scale = W / 1600
    height = H / scale
    rng = random.Random(SEED)
    rand = rng.uniform
    art = Image.new("RGBA", (W, H))
    draw = ImageDraw.Draw(art)

    def shape(points, ink):
        draw.polygon(
            [(round(x * scale), round(y * scale)) for x, y in points], fill=ink
        )

    def silhouette(values, ink):
        shape([*enumerate(values), (1600, height), (0, height)], ink)

    def hill(knots, rough=1):
        xx = np.arange(1601)
        y = np.interp(xx, *zip(*knots))
        for step in (41, 19, 7, 2):
            xp = np.arange(0, 1601 + step, step)
            y += rough * np.interp(xx, xp, [rand(-1, 1) * step**0.64 for _ in xp])
        return y

    def spruce(x, y, h, ink, accent=None):
        # Negative spaces between the fans keep the tree edges legible at phone size.
        w = h * rand(0.102, 0.18)
        lean = rand(-0.048, 0.048)
        tip = x + h * lean
        shape([(tip, y - h), (x - h * 0.014, y + 1), (x + h * 0.014, y + 1)], ink)
        tiers = max(5, min(22, int(h * 0.14)))
        for side in (-1, 1):
            outline = [(tip, y - h)]
            highlights = []
            for k in range(1, tiers + 1):
                v = k / tiers
                cx = x + lean * (1 - v) * h
                a = y - h + h * (0.93 * v + rand(-0.24, 0.24) / tiers)
                r = side * w * (0.10 + 0.9 * v**0.76) * rand(0.61, 1.13)
                d = abs(r) * rand(0.32, 0.82)
                outline.extend(
                    [
                        (cx + 0.18 * r, a - d * 0.81),
                        (cx + r, a + d * 0.23),
                        (cx + 0.68 * r, a + d * 0.09),
                        (cx + 0.79 * r, a + d * 0.35),
                        (cx + 0.38 * r, a + d * 0.18),
                    ]
                )
                if accent and side == 1 and rng.random() < 0.82:
                    highlights.append(
                        [
                            (cx + 0.04 * r, a - d),
                            (cx + 0.91 * r, a + d * 0.18),
                            (cx + 0.57 * r, a),
                            (cx + 0.66 * r, a + d * 0.23),
                            (cx + 0.20 * r, a - d * 0.24),
                        ]
                    )
            shape(outline + [(x, y - h * 0.063)], ink)
            for strike in highlights:
                shape(strike, accent)

    def forest(ridge, ink, size):
        silhouette(ridge, ink)
        x = 0
        while x < 1600:
            h = size * rand(0.37, 1.23) * (0.8 + 0.23 * math.sin(0.06 * x))
            spruce(x, ridge[int(x)] + 2, h, ink)
            x += rand(0.08, 0.26) * size

    # Warm, distant ridges on the horizon, behind the real Sopris profiles.
    silhouette(
        hill(
            [
                (0, 128),
                (127, 102),
                (194, 122),
                (228, 113),
                (431, 180),
                (660, 157),
                (1031, 164),
                (1175, 123),
                (1242, 150),
                (1395, 95),
                (1470, 117),
                (1600, 63),
            ],
            1.2,
        ),
        "#e5ac77",
    )
    silhouette(
        hill(
            [
                (0, 154),
                (95, 142),
                (182, 169),
                (241, 146),
                (440, 192),
                (780, 130),
                (1080, 197),
                (1168, 155),
                (1290, 186),
                (1434, 134),
                (1480, 143),
                (1600, 121),
            ],
            1.25,
        ),
        "#9ebbb8",
    )
    art.alpha_composite(sopris())
    forest(
        hill(
            [
                (0, 173),
                (119, 238),
                (219, 260),
                (280, 285),
                (419, 310),
                (500, 293),
                (750, 335),
                (842, 304),
                (930, 313),
                (1006, 275),
                (1055, 271),
                (1280, 221),
                (1368, 225),
                (1600, 160),
            ]
        ),
        "#377486",
        15,
    )
    forest(
        hill(
            [
                (0, 215),
                (144, 252),
                (258, 283),
                (354, 276),
                (496, 345),
                (540, 342),
                (745, 373),
                (841, 346),
                (1086, 306),
                (1223, 262),
                (1305, 287),
                (1480, 242),
                (1600, 224),
            ],
            0.65,
        ),
        "#20586a",
        27,
    )
    # A sweeping negative-space piste through the spruce.
    shape(
        [
            (0, 306),
            (219, 333),
            (289, 322),
            (397, 339),
            (490, 357),
            (612, 361),
            (740, 347),
            (855, 354),
            (985, 330),
            (1290, 324),
            (1600, 242),
            (1600, 540),
            (0, 550),
        ],
        "#d3e1d6",
    )
    shape(
        [
            (0, 340),
            (219, 349),
            (398, 346),
            (616, 372),
            (785, 365),
            (936, 344),
            (1073, 336),
            (1222, 328),
            (1175, 353),
            (966, 364),
            (875, 381),
            (899, 392),
            (1253, 382),
            (1438, 399),
            (917, 456),
            (543, 473),
            (0, 439),
        ],
        "#fff3d4",
    )
    shape([(472, 354), (554, 358), (722, 352), (660, 368), (594, 371)], "#a6c5c8")
    shape(
        [
            (584, 407),
            (953, 359),
            (928, 365),
            (770, 389),
            (810, 388),
            (592, 418),
            (255, 435),
        ],
        "#9bbfc6",
    )
    for x, y, length in [
        (1016, 376, 102),
        (909, 394, 83),
        (480, 382, 71),
        (502, 385, 41),
        (550, 392, 33),
        (819, 413, 170),
    ]:
        shape([(x, y), (x + length, y - 6), (x + length + 9, y - 4)], "#97b9bf")
    # Two parallel, curved tracks receding toward the center of the print.
    for offset in (0, 8):

        def track(t):
            return 660 + math.sin(t * 8.2) * t * 103 + offset * t, 366 + 104 * t**1.4

        edge = [track(k / 100) for k in range(101)]
        shape(
            edge
            + [
                (x + 2.4 * k / 100, y + 1.4 * k / 100)
                for k, (x, y) in reversed(list(enumerate(edge)))
            ],
            "#85acb5",
        )

    forest(
        hill(
            [
                (0, 229),
                (235, 329),
                (343, 348),
                (505, 386),
                (718, 458),
                (1088, 374),
                (1175, 372),
                (1512, 273),
                (1600, 244),
            ],
            0.74,
        ),
        "#174357",
        36,
    )
    dark = "#102e40"
    forest(
        hill(
            [
                (0, 322),
                (160, 359),
                (362, 415),
                (423, 402),
                (600, 461),
                (760, 471),
                (830, 453),
                (1060, 441),
                (1396, 364),
                (1600, 326),
            ],
            0.75,
        ),
        dark,
        48,
    )
    # Larger trees at the edges act as a framing device, with snow on selected boughs.
    for x, y, h in [
        (5, 447, 409),
        (68, 384, 252),
        (103, 399, 175),
        (126, 424, 225),
        (172, 439, 163),
        (205, 399, 94),
        (264, 435, 132),
        (300, 442, 110),
        (340, 411, 76),
        (415, 421, 51),
        (1140, 436, 81),
        (1221, 434, 113),
        (1253, 435, 59),
        (1280, 465, 167),
        (1334, 431, 123),
        (1420, 433, 171),
        (1463, 443, 270),
        (1518, 402, 178),
        (1556, 414, 310),
        (1618, 405, 402),
    ]:
        spruce(x, y, h, dark, "#3e7581" if x < 160 else None)
    return art


def print_landscape():
    OUT.mkdir(exist_ok=True, parents=True)
    landscape().save(OUT / "sopris.webp", lossless=True, method=6)
    # One small tile of screen-print grain across the separate coloured layers.
    noise = np.random.default_rng(SEED).normal(128, 49, (180, 180))
    Image.fromarray(noise.clip(0, 255).astype(np.uint8)).save(
        OUT / "ink.webp", quality=58, method=6
    )


if __name__ == "__main__":
    print_landscape()
