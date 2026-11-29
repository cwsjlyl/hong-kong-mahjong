#!/usr/bin/env python3
"""Redraw pin (筒) layouts to match Hong Kong physical tiles, and deepen
forest-green on pin / sou / 發. Uses the existing gold-bevel ivory frame.
Do not invent a new tile style.
"""
from __future__ import annotations

import math
import shutil
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path("/workspace/edu-games/hong-kong-mahjong")
TILE_DIR = ROOT / "game/assets/tiles"
BACKUP = ROOT / "refs/tiles-t128-backup"
OUT_PREVIEW = Path("/workspace/mahjong-test-screenshots/t132")

# Deep forest / 薯綠 — clearly green, saturated, not near-black, not mint.
# Sampled in spirit from reference 4/5/9 筒 dark and mid rings.
GREEN = {
    "core": (0, 36, 22),
    "dark": (0, 52, 32),
    "main": (8, 92, 52),
    "mid": (18, 118, 64),
    "light": (48, 148, 86),
    "cream": (232, 240, 220),
}
# 玫紅 / 品紅, concentric, not scarlet.
PINK = {
    "core": (96, 0, 36),
    "dark": (132, 6, 48),
    "main": (196, 28, 82),
    "mid": (220, 52, 104),
    "light": (236, 96, 132),
    "cream": (255, 232, 236),
}

IVORY = (243, 237, 212)


def lerp(a, b, t):
    t = max(0.0, min(1.0, t))
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def load_rgba(path):
    return np.array(Image.open(path).convert("RGBA"))


def save_rgba(arr, path):
    Image.fromarray(arr, "RGBA").save(path, "PNG", optimize=True)


def rounded_rect_mask(h, w, x0, y0, x1, y1, radius):
    ys = np.arange(h)[:, None]
    xs = np.arange(w)[None, :]
    # interior of rounded rect, including the rounded corners
    inside = (xs >= x0) & (xs <= x1) & (ys >= y0) & (ys <= y1)
    corners = [
        (x0 + radius, y0 + radius, xs < x0 + radius, ys < y0 + radius),
        (x1 - radius, y0 + radius, xs > x1 - radius, ys < y0 + radius),
        (x0 + radius, y1 - radius, xs < x0 + radius, ys > y1 - radius),
        (x1 - radius, y1 - radius, xs > x1 - radius, ys > y1 - radius),
    ]
    for cx, cy, qx, qy in corners:
        d2 = (xs - cx) ** 2 + (ys - cy) ** 2
        inside = np.where(qx & qy, d2 <= radius * radius, inside)
    return inside


def make_blank_frame(src_arr):
    """Keep gold bevel / rounded body; fill a geometric ivory face (ignore alpha holes in old dots)."""
    h, w = src_arr.shape[:2]
    out = src_arr.copy()
    # Safe ivory face inside the gold rim of the 256x352 美腳牌.
    face = rounded_rect_mask(h, w, 46, 30, 209, 292, 22)

    base = np.zeros((h, w, 3), dtype=np.float32)
    top = np.array([250, 247, 236], dtype=np.float32)
    mid = np.array([243, 237, 213], dtype=np.float32)
    bot = np.array([234, 227, 198], dtype=np.float32)
    t = np.clip((np.arange(h) - 24) / 280.0, 0, 1)
    for y in range(h):
        if t[y] < 0.45:
            col = top + (mid - top) * (t[y] / 0.45)
        else:
            col = mid + (bot - mid) * ((t[y] - 0.45) / 0.55)
        base[y, :, :] = col

    xs = np.arange(w)[None, :]
    ys = np.arange(h)[:, None]
    hx, hy, hr = 96, 64, 70
    hd = np.sqrt((xs - hx) ** 2 + (ys - hy) ** 2 * 1.15)
    gloss = np.clip(1.0 - hd / hr, 0, 1) ** 1.4
    base += gloss[:, :, None] * np.array([12, 12, 10])[None, None, :]

    out_f = out.astype(np.float32)
    for c in range(3):
        ch = out_f[:, :, c]
        ch = np.where(face, np.clip(base[:, :, c], 0, 255), ch)
        out_f[:, :, c] = ch
    out_f[:, :, 3] = np.where(face, 255, out_f[:, :, 3])
    return out_f.astype(np.uint8), face


def stamp_dot(arr, cx, cy, r, palette, face_mask=None):
    """Crisp concentric 筒圈 like the original gold-tile targets, in 深林綠 or 品红.
    Cream eye + three colour rings separated by cream, dark outer outline. Not a smooth blob.
    """
    h, w = arr.shape[:2]
    r = float(r)
    x0 = max(0, int(math.floor(cx - r - 2)))
    x1 = min(w, int(math.ceil(cx + r + 3)))
    y0 = max(0, int(math.floor(cy - r - 2)))
    y1 = min(h, int(math.ceil(cy + r + 3)))
    xs = np.arange(x0, x1)
    ys = np.arange(y0, y1)
    grid_x, grid_y = np.meshgrid(xs, ys)
    d = np.sqrt((grid_x + 0.5 - cx) ** 2 + (grid_y + 0.5 - cy) ** 2)
    t = d / r
    cream = palette["cream"]
    # Narrow 1px-ish blends only at ring boundaries so rings stay crisp at small sizes.
    # Layout matches the old 美腳牌 target: pale center, dark, pale, dark, pale, dark rim.
    stops = [
        (0.00, cream),
        (0.15, cream),
        (0.18, palette["main"]),
        (0.28, palette["dark"]),
        (0.33, palette["mid"]),
        (0.36, cream),
        (0.48, cream),
        (0.51, palette["main"]),
        (0.60, palette["dark"]),
        (0.66, palette["mid"]),
        (0.69, cream),
        (0.80, cream),
        (0.83, palette["main"]),
        (0.90, palette["dark"]),
        (0.96, palette["core"]),
        (1.00, cream),  # edge fades into ivory; alpha also falls off
    ]
    col = np.zeros(t.shape + (3,), dtype=np.float32)
    tt = t
    for i in range(len(stops) - 1):
        t0, c0 = stops[i]
        t1, c1 = stops[i + 1]
        band = (tt >= t0) & (tt < t1)
        span = (t1 - t0) if t1 != t0 else 1.0
        # only blend in a small fraction of each band near the edges
        u = (tt - t0) / span
        # flat middle of band, short blend at ends
        blend = 0.18
        u_flat = np.clip((u - blend) / max(1e-6, (1 - 2 * blend)), 0, 1)
        # actually keep a gentle ramp across the dark rings for a slight tube look
        for k in range(3):
            col[:, :, k] = np.where(band, c0[k] + (c1[k] - c0[k]) * u, col[:, :, k])

    # Soft glazed highlight on the pale rings / upper-left, not washing out the dark rings.
    hx, hy = cx - 0.22 * r, cy - 0.28 * r
    hd = np.sqrt((grid_x + 0.5 - hx) ** 2 + (grid_y + 0.5 - hy) ** 2)
    shine = np.clip(1.0 - hd / (0.38 * r), 0, 1) ** 1.8
    pale = (t < 0.18) | ((t > 0.36) & (t < 0.50)) | ((t > 0.69) & (t < 0.82))
    col += (shine * pale)[:, :, None] * np.array([28, 28, 24], dtype=np.float32)

    alpha = np.clip((1.00 - t) / 0.045, 0, 1)
    alpha = np.where(t <= 0.955, 1.0, alpha)

    dst = arr[y0:y1, x0:x1].astype(np.float32)
    if face_mask is not None:
        fm = face_mask[y0:y1, x0:x1]
        alpha = alpha * fm.astype(np.float32)
    for k in range(3):
        dst[:, :, k] = dst[:, :, k] * (1 - alpha) + np.clip(col[:, :, k], 0, 255) * alpha
    dst[:, :, 3] = np.maximum(dst[:, :, 3], alpha * 255)
    arr[y0:y1, x0:x1] = np.clip(dst, 0, 255).astype(np.uint8)
    return arr


def pal(name):
    return GREEN if name == "green" else PINK


def paint_dots(frame, dots, face_mask):
    out = frame.copy()
    for x, y, r, color in dots:
        stamp_dot(out, x, y, r, pal(color), face_mask)
    return out


def pin_layouts():
    """Coordinates in 256×352, Hong Kong 筒 arrangement (not Japanese RGB rows)."""
    cx, cy = 128.0, 170.0
    layouts = {}
    # 2筒: vertical, 上粉紅、下綠
    r = 36
    layouts[2] = [
        (cx, 108, r, "pink"),
        (cx, 236, r, "green"),
    ]
    # 3筒: 斜排 左上→右下 綠、粉紅、綠
    r = 32
    layouts[3] = [
        (86, 100, r, "green"),
        (cx, cy, r, "pink"),
        (170, 240, r, "green"),
    ]
    # 4筒: 2×2 全綠
    r = 32
    dx, dy = 42, 54
    layouts[4] = [
        (cx - dx, cy - dy, r, "green"),
        (cx + dx, cy - dy, r, "green"),
        (cx - dx, cy + dy, r, "green"),
        (cx + dx, cy + dy, r, "green"),
    ]
    # 5筒: 四角全綠、中心粉紅
    layouts[5] = layouts[4] + [(cx, cy, r, "pink")]
    # 6筒: 上兩綠緊貼成 8；下四粉紅 2×2 成簇
    r = 27
    gap = 1.62 * r  # tight figure-8
    top_y = 102
    layouts[6] = [
        (cx - gap / 2, top_y, r, "green"),
        (cx + gap / 2, top_y, r, "green"),
    ]
    cr = 26
    cluster_dx = 1.62 * cr
    cluster_dy = 1.62 * cr
    bot_cy = 236
    layouts[6] += [
        (cx - cluster_dx / 2, bot_cy - cluster_dy / 2, cr, "pink"),
        (cx + cluster_dx / 2, bot_cy - cluster_dy / 2, cr, "pink"),
        (cx - cluster_dx / 2, bot_cy + cluster_dy / 2, cr, "pink"),
        (cx + cluster_dx / 2, bot_cy + cluster_dy / 2, cr, "pink"),
    ]
    # 7筒: 上三綠斜向鉤狀相連（微斜的鏢）；下四粉紅 2×2
    r7 = 25
    # hook / shallow dart, slanted down-right, circles touching
    # left higher, then mid, then right slightly lower (鉤)
    hook_cy, hook_cx = 104, 126
    d = 1.62 * r7
    ang = math.radians(18)
    # three along a slight curve
    pts = [(-d, -0.22 * d), (0.0, 0.0), (d, 0.42 * d)]
    # rotate
    hook = []
    for px, py in pts:
        rx = px * math.cos(ang) - py * math.sin(ang)
        ry = px * math.sin(ang) + py * math.cos(ang)
        hook.append((hook_cx + rx, hook_cy + ry, r7, "green"))
    layouts[7] = hook + [
        (cx - cluster_dx / 2, bot_cy - cluster_dy / 2, cr, "pink"),
        (cx + cluster_dx / 2, bot_cy - cluster_dy / 2, cr, "pink"),
        (cx - cluster_dx / 2, bot_cy + cluster_dy / 2, cr, "pink"),
        (cx + cluster_dx / 2, bot_cy + cluster_dy / 2, cr, "pink"),
    ]
    # 8筒: 2×4 全深綠，緊密，無紅無藍
    r8 = 24
    col_gap = 1.66 * r8
    row_gap = 1.64 * r8
    y0 = cy - 1.5 * row_gap
    layouts[8] = []
    for row in range(4):
        for col in range(2):
            layouts[8].append((
                cx + (col - 0.5) * col_gap,
                y0 + row * row_gap,
                r8,
                "green",
            ))
    # 9筒: 3×3 上行三綠、中行三粉紅、下行三綠，各行緊貼
    r9 = 23
    col_gap = 1.62 * r9
    row_gap = 2.08 * r9  # slightly more between rows
    colors = ["green", "pink", "green"]
    layouts[9] = []
    for row, color in enumerate(colors):
        for col in range(3):
            layouts[9].append((
                cx + (col - 1) * col_gap,
                cy + (row - 1) * row_gap,
                r9,
                color,
            ))
    return layouts


def is_greenish(r, g, b, a=255):
    if a < 80:
        return False
    # skip ivory
    if r > 200 and g > 190 and b > 170:
        return False
    # green-ish: G leading, or dark forest (low but G >= R and G comparable to B with green bias)
    if g >= r + 4 and g >= b - 8 and (g > 28 or (g > r and g > 18)):
        return True
    # very dark near-black with a green bias
    if r + g + b < 90 and g >= r and g >= b - 5 and g > 8:
        return True
    return False


def remap_green_pixel(r, g, b):
    """Map existing green ink to a clearer deep forest green, keeping shading.
    Do not lift into mint; do not leave near-black.
    """
    # luminance 0-1
    y = (0.3 * r + 0.59 * g + 0.11 * b) / 255.0
    # dark ink -> deep forest (0, 52, 32); mid -> (10, 100, 56); light shade -> (40, 140, 80)
    # even the lightest stay clearly deep, not mint
    if y < 0.18:
        t = y / 0.18
        return lerp((0, 40, 24), (0, 62, 36), t)
    if y < 0.40:
        t = (y - 0.18) / 0.22
        return lerp((0, 62, 36), (12, 108, 58), t)
    if y < 0.65:
        t = (y - 0.40) / 0.25
        return lerp((12, 108, 58), (28, 132, 72), t)
    t = min(1.0, (y - 0.65) / 0.35)
    return lerp((28, 132, 72), (64, 152, 90), t)


def recolor_greens(arr, extra_dark=False):
    out = arr.copy()
    h, w = arr.shape[:2]
    rgb = arr[:, :, :3]
    a = arr[:, :, 3]
    for y in range(h):
        row = rgb[y]
        ar = a[y]
        for x in range(w):
            if ar[x] < 80:
                continue
            r, g, b = int(row[x, 0]), int(row[x, 1]), int(row[x, 2])
            if is_greenish(r, g, b, ar[x]):
                nr, ng, nb = remap_green_pixel(r, g, b)
                if extra_dark:
                    nr, ng, nb = lerp((nr, ng, nb), (0, 52, 32), 0.12)
                out[y, x, 0] = nr
                out[y, x, 1] = ng
                out[y, x, 2] = nb
    return out


def recolor_fa(arr):
    """Shift 發 ink from murky olive/near-black to clear deep forest, keep strokes.
    Leave the pale halo and gold frame alone.
    """
    out = arr.copy()
    h, w = arr.shape[:2]
    rgb = arr[:, :, :3]
    a = arr[:, :, 3]
    face = rounded_rect_mask(h, w, 50, 34, 205, 288, 20)
    for y in range(h):
        for x in range(w):
            if a[y, x] < 80 or not face[y, x]:
                continue
            r, g, b = int(rgb[y, x, 0]), int(rgb[y, x, 1]), int(rgb[y, x, 2])
            if r > 200 and g > 190 and b > 170:
                continue
            yv = (0.3 * r + 0.59 * g + 0.11 * b) / 255.0
            # keep pale outline / glow around the character
            if yv > 0.72:
                continue
            is_yellow_gold = r > 150 and g > 120 and b < 140 and (r - b) > 50 and (r - g) < 45 and yv > 0.45
            if is_yellow_gold:
                continue
            olive_or_green = (g >= r - 30) and (g > b - 10)
            dark = yv < 0.58
            if olive_or_green or dark:
                out[y, x, 0], out[y, x, 1], out[y, x, 2] = remap_green_pixel(r, g, b)
    return out



def compose_preview(paths, dest, cols=9, label=None):
    imgs = [Image.open(p).convert("RGBA") for p in paths]
    tw, th = imgs[0].size
    rows = math.ceil(len(imgs) / cols)
    canvas = Image.new("RGBA", (cols * tw, rows * th), (20, 24, 20, 255))
    for i, im in enumerate(imgs):
        canvas.paste(im, ((i % cols) * tw, (i // cols) * th), im)
    # scale down for a contact sheet
    sheet = canvas.resize((canvas.width // 2, canvas.height // 2), Image.Resampling.LANCZOS)
    sheet.convert("RGB").save(dest, "PNG")
    print("preview", dest)


def main():
    OUT_PREVIEW.mkdir(parents=True, exist_ok=True)
    # blank frame from original 2筒 (we'll wipe the face)
    src = load_rgba(BACKUP / "pin_2.png")
    blank, face = make_blank_frame(src)
    save_rgba(blank, OUT_PREVIEW / "blank-frame.png")

    layouts = pin_layouts()
    # 1筒: keep floral design, deepen greens only
    pin1 = recolor_greens(load_rgba(BACKUP / "pin_1.png"))
    save_rgba(pin1, TILE_DIR / "pin_1.png")
    print("wrote pin_1 (recoloured greens)")

    for n in range(2, 10):
        painted = paint_dots(blank, layouts[n], face)
        dest = TILE_DIR / f"pin_{n}.png"
        save_rgba(painted, dest)
        print("wrote", dest.name)

    # 索子: deepen / clarify greens, keep pattern
    for n in range(1, 10):
        src_path = BACKUP / f"sou_{n}.png"
        rec = recolor_greens(load_rgba(src_path))
        save_rgba(rec, TILE_DIR / f"sou_{n}.png")
        print("wrote", f"sou_{n}.png")

    fa = recolor_fa(load_rgba(BACKUP / "dragon_f.png"))
    save_rgba(fa, TILE_DIR / "dragon_f.png")
    print("wrote dragon_f.png")

    # contact sheets
    compose_preview([TILE_DIR / f"pin_{n}.png" for n in range(1, 10)], OUT_PREVIEW / "pins-all.png")
    compose_preview([TILE_DIR / f"sou_{n}.png" for n in range(1, 10)] + [TILE_DIR / "dragon_f.png"], OUT_PREVIEW / "sou-and-fa.png")
    # also copy closeups of each pin
    for n in range(1, 10):
        shutil.copy2(TILE_DIR / f"pin_{n}.png", OUT_PREVIEW / f"pin_{n}-new.png")
    shutil.copy2(TILE_DIR / "dragon_f.png", OUT_PREVIEW / "dragon_f-new.png")
    print("done")


if __name__ == "__main__":
    main()
