#!/usr/bin/env python3
"""
Extract 4 dedicated transparent RGBA WebP edge-dock poses from docs/mascot/peek-hang-sheet.webp.

Pure Pillow + NumPy. Generates:
  ai_dispatch/assets/naiwa/mascot/
    peek_left.webp   <- top-left quadrant (left screen edge, peeking right)
    peek_right.webp  <- top-right quadrant (right screen edge, peeking left)
    hang.webp        <- bottom-left quadrant (top screen edge, hanging downward)
    sit_edge.webp    <- bottom-right quadrant (bottom screen edge, sitting with legs dangling)

Also optionally outputs 2x2 QA sheets on dark (#1D1C19) and light (#FAF7F2) backgrounds.

Usage:
  python ai_dispatch/scripts/extract-peek-assets.py [--qa-dir <dir>]
"""
import argparse
import os
from collections import deque
import numpy as np
from PIL import Image, ImageDraw

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
APP_DIR = os.path.dirname(SCRIPT_DIR)
REPO_DIR = os.path.dirname(APP_DIR)
SHEET_PATH = os.path.join(REPO_DIR, "docs", "mascot", "peek-hang-sheet.webp")
MASCOT_OUT = os.path.join(APP_DIR, "assets", "naiwa", "mascot")

CANVAS_SIZE = 512


def border_flood_bg(is_bg_cand):
    """4-connected BFS flood-fill starting from image borders."""
    h, w = is_bg_cand.shape
    bg = np.zeros((h, w), dtype=bool)
    q = deque()

    def push(y, x):
        if 0 <= y < h and 0 <= x < w and not bg[y, x] and is_bg_cand[y, x]:
            bg[y, x] = True
            q.append((y, x))

    for x in range(w):
        push(0, x)
        push(h - 1, x)
    for y in range(h):
        push(y, 0)
        push(y, w - 1)

    while q:
        y, x = q.popleft()
        if y > 0 and not bg[y - 1, x] and is_bg_cand[y - 1, x]:
            bg[y - 1, x] = True
            q.append((y - 1, x))
        if y + 1 < h and not bg[y + 1, x] and is_bg_cand[y + 1, x]:
            bg[y + 1, x] = True
            q.append((y + 1, x))
        if x > 0 and not bg[y, x - 1] and is_bg_cand[y, x - 1]:
            bg[y, x - 1] = True
            q.append((y, x - 1))
        if x + 1 < w and not bg[y, x + 1] and is_bg_cand[y, x + 1]:
            bg[y, x + 1] = True
            q.append((y, x + 1))
    return bg


def keep_largest_cc(mask):
    """Keep only the largest 4-connected foreground component (drops specks)."""
    h, w = mask.shape
    visited = np.zeros((h, w), dtype=bool)
    best = None
    best_n = 0
    ys, xs = np.where(mask)
    for sy, sx in zip(ys, xs):
        if visited[sy, sx]:
            continue
        q = deque([(sy, sx)])
        visited[sy, sx] = True
        comp = [(sy, sx)]
        while q:
            y, x = q.popleft()
            if y > 0 and not visited[y - 1, x] and mask[y - 1, x]:
                visited[y - 1, x] = True
                q.append((y - 1, x))
                comp.append((y - 1, x))
            if y + 1 < h and not visited[y + 1, x] and mask[y + 1, x]:
                visited[y + 1, x] = True
                q.append((y + 1, x))
                comp.append((y + 1, x))
            if x > 0 and not visited[y, x - 1] and mask[y, x - 1]:
                visited[y, x - 1] = True
                q.append((y, x - 1))
                comp.append((y, x - 1))
            if x + 1 < w and not visited[y, x + 1] and mask[y, x + 1]:
                visited[y, x + 1] = True
                q.append((y, x + 1))
                comp.append((y, x + 1))
        if len(comp) > best_n:
            best_n = len(comp)
            best = comp
    out = np.zeros((h, w), dtype=bool)
    if best:
        for y, x in best:
            out[y, x] = True
    return out


def decontaminate_edges(rgba, iters=6):
    """Propagate interior opaque foreground RGB outward to erase white/gray halos."""
    out = rgba.copy().astype(np.float32)
    alpha = out[:, :, 3]
    valid = alpha >= 235
    rgb = out[:, :, :3].copy()
    for _ in range(iters):
        v_pad = np.pad(valid, 1, mode="constant", constant_values=False)
        rgb_pad = np.pad(rgb, ((1, 1), (1, 1), (0, 0)), mode="constant", constant_values=0.0)
        acc = np.zeros_like(rgb)
        cnt = np.zeros(valid.shape, dtype=np.float32)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dy == 0 and dx == 0:
                    continue
                nv = v_pad[1 + dy:1 + dy + valid.shape[0], 1 + dx:1 + dx + valid.shape[1]]
                nrgb = rgb_pad[1 + dy:1 + dy + valid.shape[0], 1 + dx:1 + dx + valid.shape[1]]
                acc += nrgb * nv[:, :, None]
                cnt += nv.astype(np.float32)
        fill = (~valid) & (cnt > 0)
        rgb[fill] = acc[fill] / cnt[fill, None]
        valid = valid | fill
    edge = alpha < 238
    out[:, :, :3][edge] = rgb[edge]
    out[:, :, :3][alpha == 0] = 0
    return np.clip(out, 0, 255).astype(np.uint8)


def extract_frog_rgba(quad_rgb):
    """
    Remove both white studio backdrop AND neutral-gray wall/bar/ledge props + contact shadows,
    preserving warm frog skin, cream belly, dark eyes/catchlights, and olive hands/feet.
    """
    r = quad_rgb[:, :, 0].astype(np.int16)
    g = quad_rgb[:, :, 1].astype(np.int16)
    b = quad_rgb[:, :, 2].astype(np.int16)
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    sat = mx - mn
    warm_rb = r - b
    warm_gb = g - b

    # Pass 1: border-flood neutral backdrop + wall/bar/ledge slabs + soft gray cast shadows.
    # Frog yellow skin has very high sat; olive hands/feet have strong g-b/r-b or mn < 105.
    # Only border-connected pixels are removed in this pass, so the enclosed cream belly is 100% safe.
    is_neutral_bg = (mn >= 100) & (sat <= 28) & (warm_rb <= 28) & (warm_gb <= 26)
    bg = border_flood_bg(is_neutral_bg)

    # Pass 2: drop interior neutral gray/white prop gaps (e.g. between arms/head in hang, between legs in sit_edge).
    # Keep tiny white eye catchlights (area <= 220px) enclosed in dark eye pupils.
    fg_raw = ~bg
    h, w = fg_raw.shape
    interior_neutral = fg_raw & is_neutral_bg
    vis = np.zeros((h, w), dtype=bool)
    ys, xs = np.where(interior_neutral)
    for sy, sx in zip(ys, xs):
        if vis[sy, sx]:
            continue
        q = deque([(sy, sx)])
        vis[sy, sx] = True
        comp = [(sy, sx)]
        while q:
            y, x = q.popleft()
            if y > 0 and not vis[y - 1, x] and interior_neutral[y - 1, x]:
                vis[y - 1, x] = True
                q.append((y - 1, x))
                comp.append((y - 1, x))
            if y + 1 < h and not vis[y + 1, x] and interior_neutral[y + 1, x]:
                vis[y + 1, x] = True
                q.append((y + 1, x))
                comp.append((y + 1, x))
            if x > 0 and not vis[y, x - 1] and interior_neutral[y, x - 1]:
                vis[y, x - 1] = True
                q.append((y, x - 1))
                comp.append((y, x - 1))
            if x + 1 < w and not vis[y, x + 1] and interior_neutral[y, x + 1]:
                vis[y, x + 1] = True
                q.append((y, x + 1))
                comp.append((y, x + 1))
        if len(comp) > 220:
            for y, x in comp:
                bg[y, x] = True

    fg = keep_largest_cc(~bg)

    # Clean 1px residual gray fringe immediately adjacent to transparent bg
    alpha = fg.astype(np.uint8) * 255
    rgba = np.dstack([quad_rgb, alpha])
    rgba = decontaminate_edges(rgba, iters=6)
    return rgba


def clean_peek_wall_shadow(rgba, side):
    """Remove thin neutral-gray/beige wall-edge cast shadow slivers along the cut side."""
    out = rgba.copy()
    r = out[:, :, 0].astype(np.int16)
    g = out[:, :, 1].astype(np.int16)
    b = out[:, :, 2].astype(np.int16)
    a = out[:, :, 3]
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    sat = mx - mn
    # Pale gray/beige wall slice pixels (much lower saturation than yellow frog skin or olive hand)
    is_pale_wall = (a > 0) & (mn >= 120) & (sat <= 42)
    h, w = a.shape
    ys, xs = np.where(a > 0)
    if len(xs) == 0:
        return out
    if side == "left":
        x_cut = int(xs.min())
        # Only inspect narrow band near the vertical wall cut, skipping the dark olive fingers
        band = slice(max(0, x_cut), min(w, x_cut + 38))
        sub_mask = is_pale_wall[:, band] & (r[:, band] > 155) & ((r[:, band] - b[:, band]) < 48)
        out[:, band, 3][sub_mask] = 0
    else:
        x_cut = int(xs.max())
        band = slice(max(0, x_cut - 38), min(w, x_cut + 1))
        sub_mask = is_pale_wall[:, band] & (r[:, band] > 155) & ((r[:, band] - b[:, band]) < 48)
        out[:, band, 3][sub_mask] = 0
    fg = keep_largest_cc(out[:, :, 3] > 0)
    out[:, :, 3] = fg.astype(np.uint8) * 255
    return decontaminate_edges(out, iters=4)


def clean_sit_ledge_shadow(rgba, raw_rgb):
    """Remove faint pale-gray ledge contact shadow slivers beneath palms and between thighs."""
    out = rgba.copy()
    r = raw_rgb[:, :, 0].astype(np.int16)
    g = raw_rgb[:, :, 1].astype(np.int16)
    b = raw_rgb[:, :, 2].astype(np.int16)
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    sat = mx - mn
    # Ledge top sits around y=495..530 in the 800x800 bottom-right quadrant.
    # Remove bright low-saturation shadow wisps there without touching cream belly or olive hands.
    y0, y1 = 485, 555
    sub_shadow = (out[y0:y1, :, 3] > 0) & (mn[y0:y1, :] >= 150) & (sat[y0:y1, :] <= 36) & ((r[y0:y1, :] - b[y0:y1, :]) <= 40)
    out[y0:y1, :, 3][sub_shadow] = 0
    fg = keep_largest_cc(out[:, :, 3] > 0)
    out[:, :, 3] = fg.astype(np.uint8) * 255
    return decontaminate_edges(out, iters=4)


def place_on_canvas(rgba, mode, pad=6):
    """Crop tightly to alpha bbox and place cleanly on a 512x512 transparent canvas."""
    ys, xs = np.where(rgba[:, :, 3] > 0)
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    crop = Image.fromarray(rgba[y0:y1, x0:x1], mode="RGBA")
    cw, ch = crop.size

    if mode == "peek_left":
        # Anchor frog flush to left canvas edge so fingers grab screen edge directly
        scale = min((CANVAS_SIZE - pad * 2) / cw, (CANVAS_SIZE - pad * 2) / ch)
        nw, nh = max(1, int(round(cw * scale))), max(1, int(round(ch * scale)))
        crop_s = crop.resize((nw, nh), Image.Resampling.LANCZOS)
        canvas = Image.new("RGBA", (CANVAS_SIZE, CANVAS_SIZE), (0, 0, 0, 0))
        canvas.alpha_composite(crop_s, (0, (CANVAS_SIZE - nh) // 2))
    elif mode == "peek_right":
        # Anchor frog flush to right canvas edge so fingers grab screen edge directly
        scale = min((CANVAS_SIZE - pad * 2) / cw, (CANVAS_SIZE - pad * 2) / ch)
        nw, nh = max(1, int(round(cw * scale))), max(1, int(round(ch * scale)))
        crop_s = crop.resize((nw, nh), Image.Resampling.LANCZOS)
        canvas = Image.new("RGBA", (CANVAS_SIZE, CANVAS_SIZE), (0, 0, 0, 0))
        canvas.alpha_composite(crop_s, (CANVAS_SIZE - nw, (CANVAS_SIZE - nh) // 2))
    elif mode == "hang":
        # Anchor fingertips flush to top canvas edge (y=0) so frog hangs cleanly from top border
        scale = min((CANVAS_SIZE - pad * 2) / cw, (CANVAS_SIZE - pad) / ch)
        nw, nh = max(1, int(round(cw * scale))), max(1, int(round(ch * scale)))
        crop_s = crop.resize((nw, nh), Image.Resampling.LANCZOS)
        canvas = Image.new("RGBA", (CANVAS_SIZE, CANVAS_SIZE), (0, 0, 0, 0))
        canvas.alpha_composite(crop_s, ((CANVAS_SIZE - nw) // 2, 0))
    else:  # sit_edge
        # Anchor bottom tightly so dangling legs sit right below the taskbar top edge
        scale = min((CANVAS_SIZE - pad * 2) / cw, (CANVAS_SIZE - pad * 2) / ch)
        nw, nh = max(1, int(round(cw * scale))), max(1, int(round(ch * scale)))
        crop_s = crop.resize((nw, nh), Image.Resampling.LANCZOS)
        canvas = Image.new("RGBA", (CANVAS_SIZE, CANVAS_SIZE), (0, 0, 0, 0))
        canvas.alpha_composite(crop_s, ((CANVAS_SIZE - nw) // 2, CANVAS_SIZE - nh))

    # Light decontamination after LANCZOS resize to avoid dark/light fringe
    arr = np.array(canvas)
    arr = decontaminate_edges(arr, iters=3)
    return Image.fromarray(arr, mode="RGBA")


def save_qa_sheets(results, qa_dir):
    os.makedirs(qa_dir, exist_ok=True)
    tile = 320
    order = [("peek_left", "peek_left (left edge)"), ("peek_right", "peek_right (right edge)"),
             ("hang", "hang (top edge)"), ("sit_edge", "sit_edge (bottom edge)")]
    for label, bg, fg in [
        ("dark", (29, 28, 25, 255), (242, 238, 226, 255)),
        ("light", (250, 247, 242, 255), (43, 42, 38, 255)),
    ]:
        sheet = Image.new("RGBA", (tile * 2, tile * 2), bg)
        draw = ImageDraw.Draw(sheet)
        for i, (key, caption) in enumerate(order):
            r, c = divmod(i, 2)
            im = results[key].resize((tile - 32, tile - 48), Image.Resampling.LANCZOS)
            sheet.alpha_composite(im, (c * tile + 16, r * tile + 10))
            draw.rectangle([c * tile + 16, r * tile + 10, c * tile + tile - 16, r * tile + tile - 38],
                           outline=(120, 120, 110, 90), width=1)
            draw.text((c * tile + 18, r * tile + tile - 28), caption, fill=fg)
        out = os.path.join(qa_dir, f"peek-cutouts-qa-{label}.png")
        sheet.convert("RGB").save(out, "PNG")
        print("QA:", out)


def clean_hang_bar_sliver(rgba, raw_rgb):
    """Remove the thin warm-lit horizontal bar underside between the two wrists above the head and outer stubs."""
    r = raw_rgb[:, :, 0].astype(np.int16)
    g = raw_rgb[:, :, 1].astype(np.int16)
    b = raw_rgb[:, :, 2].astype(np.int16)
    out = rgba.copy()
    sub_r, sub_g, sub_b = r[:150, 295:505], g[:150, 295:505], b[:150, 295:505]
    is_bar = ((sub_r - sub_b) < 60) | ((sub_g - sub_b) < 40)
    out[:150, 295:505, 3][is_bar] = 0
    for x0, x1 in ((0, 260), (540, out.shape[1])):
        sr, sg, sb = r[:160, x0:x1], g[:160, x0:x1], b[:160, x0:x1]
        stub = ((sr - sb) < 48) & ((sg - sb) < 44)
        out[:160, x0:x1, 3][stub] = 0
    fg = keep_largest_cc(out[:, :, 3] > 0)
    out[:, :, 3] = fg.astype(np.uint8) * 255
    return decontaminate_edges(out, iters=4)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--qa-dir", default="")
    args = parser.parse_args()

    sheet = np.array(Image.open(SHEET_PATH).convert("RGB"))
    h, w, _ = sheet.shape
    mh, mw = h // 2, w // 2
    quads = {
        "peek_left": sheet[0:mh, 0:mw],
        "peek_right": sheet[0:mh, mw:w],
        "hang": sheet[mh:h, 0:mw],
        "sit_edge": sheet[mh:h, mw:w],
    }

    os.makedirs(MASCOT_OUT, exist_ok=True)
    results = {}
    for name, q in quads.items():
        rgba = extract_frog_rgba(q)
        if name == "hang":
            rgba = clean_hang_bar_sliver(rgba, q)
        elif name == "peek_left":
            rgba = clean_peek_wall_shadow(rgba, "left")
        elif name == "peek_right":
            rgba = clean_peek_wall_shadow(rgba, "right")
        elif name == "sit_edge":
            rgba = clean_sit_ledge_shadow(rgba, q)
        final_im = place_on_canvas(rgba, name)
        out_path = os.path.join(MASCOT_OUT, f"{name}.webp")
        final_im.save(out_path, format="WEBP", quality=88, alpha_quality=95, method=6)
        results[name] = final_im
        arr = np.array(final_im)
        ys, xs = np.where(arr[:, :, 3] > 10)
        print(f"WROTE {out_path} ({os.path.getsize(out_path)} B, bbox=x[{xs.min()}..{xs.max()}] y[{ys.min()}..{ys.max()}])")
        if name == "sit_edge":
            # Measure palm bottom line ratio (outer sides x<170 or x>340 where hands rest flat on ledge)
            palm_mask = (arr[:, :, 3] > 10)
            palm_mask[:, 175:337] = False
            pys, _ = np.where(palm_mask)
            if len(pys):
                seat_y = int(pys.max())
                print(f"SIT_EDGE_SEAT_Y={seat_y} / 512 | LEG_OVERHANG_RATIO={(512 - seat_y)/512:.3f}")

    if args.qa_dir:
        save_qa_sheets(results, args.qa_dir)


if __name__ == "__main__":
    main()
