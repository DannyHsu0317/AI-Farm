#!/usr/bin/env python3
"""
Extract crisp transparent RGBA WebP mascot assets and 12 root UI icons from docs/mascot/.

Pure Pillow + NumPy (no heavy external deps). Generates:
  ai_dispatch/assets/naiwa/mascot/
    base.webp         <- docs/mascot/base-front.webp
    base_side.webp    <- docs/mascot/three-view.webp (top-middle side panel)
    home.webp         <- docs/mascot/outfits.webp #1 (denim overalls)
    cloud.webp        <- docs/mascot/outfits.webp #2 (white astronaut)
    screen.webp       <- docs/mascot/outfits.webp #3 (khaki trenchcoat + hat)
    alerts.webp       <- docs/mascot/outfits.webp #4 (red firefighter + helmet)
    settings.webp     <- docs/mascot/outfits.webp #5 (blue cloud pajamas)
    celebrate.webp    <- docs/mascot/outfits.webp #6 (black tuxedo + bowtie)
    night.webp        <- docs/mascot/outfits.webp #7 (navy starry bathrobe)
    melancholic.webp  <- docs/mascot/melancholic-cloud.webp (frog + headphones + plank)
  ai_dispatch/assets/naiwa/*.png (12 refreshed transparent UI icons)

Usage:
  python ai_dispatch/scripts/extract-mascot-assets.py [--preview-dir <dir>]
"""
import argparse
import os
from collections import deque
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
APP_DIR = os.path.dirname(SCRIPT_DIR)
REPO_DIR = os.path.dirname(APP_DIR)
DOCS_MASCOT = os.path.join(REPO_DIR, "docs", "mascot")
NAIWA_DIR = os.path.join(APP_DIR, "assets", "naiwa")
MASCOT_OUT = os.path.join(NAIWA_DIR, "mascot")

CANVAS_SIZE = 512
FOOT_BASELINE_Y = 484
BODY_NORM_HEIGHT = 382  # Target height (crown-to-soles) for standard non-hatted figures

# Exact head centers measured from docs/mascot/outfits.webp (2288x1088)
OUTFIT_HEAD_CENTERS = [231, 536, 838, 1141, 1439, 1737, 2046]
OUTFIT_NAMES = ["home", "cloud", "screen", "alerts", "settings", "celebrate", "night"]
SEAM_MIDS = [383, 687, 989, 1290, 1588, 1891]


def border_flood_bg(rgb, is_bg_candidate, seed_bottom=True):
    """4-connected BFS flood-fill starting from image borders to identify true background."""
    h, w = is_bg_candidate.shape
    bg = np.zeros((h, w), dtype=bool)
    q = deque()

    def push(y, x):
        if 0 <= y < h and 0 <= x < w and not bg[y, x] and is_bg_candidate[y, x]:
            bg[y, x] = True
            q.append((y, x))

    for x in range(w):
        push(0, x)
        if seed_bottom:
            push(h - 1, x)
    for y in range(h):
        push(y, 0)
        push(y, w - 1)

    while q:
        y, x = q.popleft()
        if y > 0 and not bg[y - 1, x] and is_bg_candidate[y - 1, x]:
            bg[y - 1, x] = True
            q.append((y - 1, x))
        if y + 1 < h and not bg[y + 1, x] and is_bg_candidate[y + 1, x]:
            bg[y + 1, x] = True
            q.append((y + 1, x))
        if x > 0 and not bg[y, x - 1] and is_bg_candidate[y, x - 1]:
            bg[y, x - 1] = True
            q.append((y, x - 1))
        if x + 1 < w and not bg[y, x + 1] and is_bg_candidate[y, x + 1]:
            bg[y, x + 1] = True
            q.append((y, x + 1))
    return bg


def expand_floor_shadow(rgb, bg_mask, floor_y_start):
    """Extend background mask into soft neutral-gray studio floor shadow near feet."""
    h, w = bg_mask.shape
    r = rgb[:, :, 0].astype(np.int16)
    g = rgb[:, :, 1].astype(np.int16)
    b = rgb[:, :, 2].astype(np.int16)
    mn = np.minimum(np.minimum(r, g), b)
    mx = np.maximum(np.maximum(r, g), b)
    sat = mx - mn
    rb = r - b

    # Neutral light-gray floor shadow (preserve warm olive/brown feet: R-B > 18 or mn < 175)
    shadow_cand = np.zeros((h, w), dtype=bool)
    shadow_cand[floor_y_start:, :] = (mn[floor_y_start:, :] >= 188) & (sat[floor_y_start:, :] <= 16) & (rb[floor_y_start:, :] <= 14)

    q = deque()
    # Seed from already-detected bg pixels adjacent to shadow band
    ys, xs = np.where(bg_mask[max(0, floor_y_start - 2):, :])
    y_off = max(0, floor_y_start - 2)
    for dy, x in zip(ys, xs):
        y = dy + y_off
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if floor_y_start <= ny < h and 0 <= nx < w and not bg_mask[ny, nx] and shadow_cand[ny, nx]:
                bg_mask[ny, nx] = True
                q.append((ny, nx))

    while q:
        y, x = q.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if floor_y_start <= ny < h and 0 <= nx < w and not bg_mask[ny, nx] and shadow_cand[ny, nx]:
                bg_mask[ny, nx] = True
                q.append((ny, nx))
    return bg_mask


def decontaminate_edges(rgba, iters=5):
    """
    Propagate interior opaque foreground RGB outward across semi-transparent boundary pixels
    to eliminate ANY white/light halo when composited on dark backgrounds (#1D1C19).
    """
    out = rgba.copy().astype(np.float32)
    alpha = out[:, :, 3]
    valid = alpha >= 230
    rgb = out[:, :, :3].copy()

    # Work on pixels with 0 < alpha < 230 or a 2px ring outside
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

    # Apply decontaminated RGB wherever alpha < 235
    edge = alpha < 235
    out[:, :, :3][edge] = rgb[edge]
    out[:, :, :3][alpha == 0] = 0
    return np.clip(out, 0, 255).astype(np.uint8)


def keep_largest_cc(mask, min_area_ratio=0.0):
    """Keep only the largest 4-connected foreground component (drops slivers/toes/wisps)."""
    h, w = mask.shape
    visited = np.zeros((h, w), dtype=bool)
    best_pixels = None
    best_count = 0
    ys_all, xs_all = np.where(mask)
    for sy, sx in zip(ys_all, xs_all):
        if visited[sy, sx]:
            continue
        q = deque([(int(sy), int(sx))])
        visited[sy, sx] = True
        comp = []
        while q:
            y, x = q.popleft()
            comp.append((y, x))
            if y > 0 and mask[y - 1, x] and not visited[y - 1, x]:
                visited[y - 1, x] = True; q.append((y - 1, x))
            if y + 1 < h and mask[y + 1, x] and not visited[y + 1, x]:
                visited[y + 1, x] = True; q.append((y + 1, x))
            if x > 0 and mask[y, x - 1] and not visited[y, x - 1]:
                visited[y, x - 1] = True; q.append((y, x - 1))
            if x + 1 < w and mask[y, x + 1] and not visited[y, x + 1]:
                visited[y, x + 1] = True; q.append((y, x + 1))
        if len(comp) > best_count:
            best_count = len(comp)
            best_pixels = comp
    out = np.zeros((h, w), dtype=bool)
    if best_pixels:
        for y, x in best_pixels:
            out[y, x] = True
    return out


def clear_trapped_leg_white(rgb_arr, fg_mask, is_white_suit=False):
    """Remove trapped pure-white background gaps between legs/feet (bottom 26% only)."""
    ys, xs = np.where(fg_mask)
    if len(ys) == 0:
        return fg_mask
    y_top, y_bot = int(ys.min()), int(ys.max())
    x_min, x_max = int(xs.min()), int(xs.max())
    ch = y_bot - y_top
    cw = x_max - x_min
    if ch < 20 or cw < 20:
        return fg_mask
    r = rgb_arr[:, :, 0].astype(np.int16)
    g = rgb_arr[:, :, 1].astype(np.int16)
    b = rgb_arr[:, :, 2].astype(np.int16)
    mn = np.minimum(np.minimum(r, g), b)
    mx = np.maximum(np.maximum(r, g), b)
    sat = mx - mn
    # Only target pure studio white in the bottom leg-gap region
    # (never touch white astronaut pants higher up!)
    gap_y0 = y_top + int(ch * (0.86 if is_white_suit else 0.72))
    gap_x0 = x_min + int(cw * 0.24)
    gap_x1 = x_max - int(cw * 0.24)
    is_pure_white = (mn >= 244) & (sat <= 8)
    out = fg_mask.copy()
    sub = out[gap_y0:y_bot + 1, gap_x0:gap_x1]
    sub_w = is_pure_white[gap_y0:y_bot + 1, gap_x0:gap_x1]
    sub[sub_w] = False
    return out


def soft_matte_white_bg(rgb_arr, tight_white=True, floor_frac=0.075, erode_fringe=True,
                        largest_cc=True, leg_gap=False, is_white_suit=False):
    """
    Clean white-background cutout with optional floor shadow removal, largest-CC filtering,
    trapped leg-gap clearing, smooth AA alpha, and RGB edge decontamination.
    """
    h, w, _ = rgb_arr.shape
    r = rgb_arr[:, :, 0].astype(np.int16)
    g = rgb_arr[:, :, 1].astype(np.int16)
    b = rgb_arr[:, :, 2].astype(np.int16)
    mn = np.minimum(np.minimum(r, g), b)
    mx = np.maximum(np.maximum(r, g), b)
    sat = mx - mn

    if tight_white:
        cand = (mn >= 245) & (sat <= 9)
    else:
        cand = (mn >= 236) & (sat <= 14)

    bg = border_flood_bg(rgb_arr, cand, seed_bottom=True)
    if floor_frac > 0:
        ys_fg = np.where((~bg).sum(axis=1) > 10)[0]
        if len(ys_fg) > 0:
            y_bot = int(ys_fg[-1])
            y_top = int(ys_fg[0])
            floor_y = max(y_top, int(y_bot - (y_bot - y_top) * floor_frac))
            bg = expand_floor_shadow(rgb_arr, bg, floor_y)

    fg = ~bg
    if leg_gap:
        fg = clear_trapped_leg_white(rgb_arr, fg, is_white_suit=is_white_suit)
    if largest_cc:
        fg = keep_largest_cc(fg)
    alpha = (fg.astype(np.uint8)) * 255

    # Soften white anti-aliased fringe pixels right on the exterior edge
    if erode_fringe:
        a_img = Image.fromarray(alpha, mode="L")
        # Detect pixels adjacent to background
        eroded = np.array(a_img.filter(ImageFilter.MinFilter(3)))
        boundary = (alpha > 0) & (eroded == 0)
        # Attenuate pure/near-white AA fringe pixels on the boundary
        whiteness = np.clip((mn.astype(np.float32) - 185.0) / 62.0, 0.0, 1.0)
        neutral = (sat.astype(np.float32) <= 22.0)
        alpha_f = alpha.astype(np.float32)
        if tight_white:
            # Gentle fade so white astronaut suit outline stays solid!
            fringe_mask = boundary & neutral & (mn >= 228)
            alpha_f[fringe_mask] *= (1.0 - whiteness[fringe_mask] * 0.85)
        else:
            fringe_mask = boundary & neutral & (mn >= 210)
            alpha_f[fringe_mask] *= (1.0 - whiteness[fringe_mask] * 0.90)
        # Tiny Gaussian blur strictly on alpha for silky curves (0.6px)
        a_soft = np.array(Image.fromarray(np.clip(alpha_f, 0, 255).astype(np.uint8), mode="L").filter(ImageFilter.GaussianBlur(0.55)), dtype=np.float32)
        # Keep interior solidly opaque
        a_soft[eroded == 255] = 255.0
        # Zero out exterior far from fg
        dilated = np.array(a_img.filter(ImageFilter.MaxFilter(3)))
        a_soft[dilated == 0] = 0.0
        alpha = np.clip(a_soft, 0, 255).astype(np.uint8)

    rgba = np.dstack([rgb_arr, alpha])
    return decontaminate_edges(rgba, iters=6)


def compute_dp_seam(arr, seam_idx, mid_x, half_w=56, y_start=200, y_end=930):
    """
    Minimum-cost smooth vertical DP seam separating two adjacent outfits in outfits.webp.
    Free through pure white bg; uses color-signature difference where sleeves touch.
    """
    h, w, _ = arr.shape
    x0 = max(0, mid_x - half_w)
    x1 = min(w, mid_x + half_w)
    sw = x1 - x0
    sub = arr[y_start:y_end, x0:x1, :].astype(np.int16)
    r, g, b = sub[:, :, 0], sub[:, :, 1], sub[:, :, 2]
    mn = np.minimum(np.minimum(r, g), b)
    mx = np.maximum(np.maximum(r, g), b)
    sat = mx - mn
    is_white = (mn >= 242) & (sat <= 12)

    # Belongs-to-left vs belongs-to-right color classifier for each seam
    if seam_idx == 0:
        # home (yellow arm R-B > 50) vs cloud (white/gray suit)
        left_like = (r - b) > 45
        right_like = ((r - b) <= 32) & (mn > 130)
    elif seam_idx == 1:
        # cloud (white/gray) vs screen (khaki/tan trenchcoat)
        left_like = ((r - b) < 25) & (b > 150)
        right_like = ((r - b) >= 25) | (b <= 150)
    elif seam_idx == 2:
        # screen (khaki/tan) vs alerts (red/reflective yellow firefighter)
        left_like = (r - g) < 42
        right_like = ((r - g) >= 42) | ((r > 175) & (g > 165) & (b < 110))
    elif seam_idx == 3:
        # alerts (red/yellow firefighter) vs settings (pastel-blue cloud pajamas)
        left_like = (r >= b + 10)
        right_like = (b > r + 5)
    elif seam_idx == 4:
        # settings (blue/white pajamas) vs celebrate (black tuxedo)
        left_like = (mx > 112)
        right_like = (mx <= 112)
    else:
        # celebrate (neutral black tuxedo) vs night (navy blue starry robe)
        left_like = ((b - r) < 15) & (mx < 120)
        right_like = ((b - r) >= 15) | ((r > 165) & (g > 145) & (b < 115))

    # Build per-pixel cost for placing the seam between left and right at x:
    # Ideal boundary has left_like to its left and right_like to its right (or is pure white).
    sh = y_end - y_start
    cost = np.zeros((sh, sw), dtype=np.float32)

    # Strong reward (zero cost) for passing through pure white background
    # Moderate cost inside uncertain shadow/gray; high penalty for putting wrong color on wrong side
    # Compute cumulative mismatches using simple prefix sums!
    l_err = right_like.astype(np.float32)  # wrong to be on left side
    r_err = left_like.astype(np.float32)   # wrong to be on right side
    l_cum = np.cumsum(l_err, axis=1)
    r_cum = np.cumsum(r_err[:, ::-1], axis=1)[:, ::-1]
    # Shift so x splits strictly left [0:x] vs right [x:sw]
    split_err = np.zeros((sh, sw), dtype=np.float32)
    split_err[:, 1:] += l_cum[:, :-1]
    split_err[:, :-1] += r_cum[:, 1:]

    # Local foreground edge bonus (gradient magnitude)
    gx = np.abs(np.diff(sub.astype(np.float32), axis=1, prepend=sub[:, :1, :].astype(np.float32))).sum(axis=2)
    edge_bonus = np.clip(gx / 80.0, 0.0, 1.0) * 1.6

    # Combine cost: pure white is super cheap; split_err enforces clean color separation
    cost = split_err * 3.0 + (~is_white).astype(np.float32) * 2.5 - edge_bonus
    # Slight bias toward window center when pure white across whole gap
    xs_grid = np.arange(sw, dtype=np.float32)
    cost += ((xs_grid - sw * 0.5) / float(sw)) ** 2 * 1.2

    # Smooth DP (|dx| <= 2)
    dp = np.zeros((sh, sw), dtype=np.float32)
    back = np.zeros((sh, sw), dtype=np.int16)
    dp[0] = cost[0]
    smooth_pen = {0: 0.0, -1: 0.8, 1: 0.8, -2: 2.6, 2: 2.6}
    for y in range(1, sh):
        best = np.full(sw, np.inf, dtype=np.float32)
        b_idx = np.zeros(sw, dtype=np.int16)
        for dx, pen in smooth_pen.items():
            if dx == 0:
                cand = dp[y - 1] + pen
                m = cand < best
                best[m] = cand[m]
                b_idx[m] = np.arange(sw)[m]
            elif dx < 0:
                k = -dx
                cand = dp[y - 1, :-k] + pen
                m = cand < best[k:]
                best[k:][m] = cand[m]
                b_idx[k:][m] = np.arange(sw - k)[m]
            else:
                k = dx
                cand = dp[y - 1, k:] + pen
                m = cand < best[:-k]
                best[:-k][m] = cand[m]
                b_idx[:-k][m] = np.arange(k, sw)[m]
        dp[y] = cost[y] + best
        back[y] = b_idx

    path = np.zeros(sh, dtype=np.int32)
    path[-1] = int(np.argmin(dp[-1]))
    for y in range(sh - 2, -1, -1):
        path[y] = int(back[y + 1, path[y + 1]])
    return x0 + path


def extract_outfits(outfits_path):
    """
    Extract all 7 outfits cleanly from docs/mascot/outfits.webp using verified
    color-guided seam polylines between adjacent touching elbows/sleeves.
    """
    im = Image.open(outfits_path).convert("RGB")
    arr = np.array(im)
    h, w, _ = arr.shape
    y_start, y_end = 190, 940
    sh = y_end - y_start

    # Exact polyline knots (world_y, world_x) verified from outfits.webp seam color map:
    # Tightened on overlapping neighbors so zero wrong-color slivers leak in.
    seam_knots = [
        # 0: home (yellow arm) | cloud (white astronaut w/ US flag patch)
        [(190, 383), (470, 383), (500, 376), (560, 360), (620, 368), (675, 378), (940, 378)],
        # 1: cloud (white astronaut) | screen (khaki detective trenchcoat)
        [(190, 682), (465, 678), (500, 650), (560, 646), (620, 656), (675, 684), (760, 668), (940, 684)],
        # 2: screen (khaki detective) | alerts (red firefighter)
        [(190, 984), (465, 976), (500, 966), (560, 960), (620, 972), (675, 990), (760, 1006), (940, 992)],
        # 3: alerts (red firefighter) | settings (pastel-blue cloud pajamas)
        [(190, 1296), (465, 1296), (500, 1300), (560, 1322), (620, 1310), (675, 1292), (940, 1292)],
        # 4: settings (blue pajamas) | celebrate (black tuxedo)
        [(190, 1598), (465, 1598), (500, 1596), (560, 1618), (620, 1610), (675, 1592), (940, 1592)],
        # 5: celebrate (black tuxedo) | night (navy starry bathrobe)
        [(190, 1894), (465, 1896), (500, 1906), (560, 1934), (620, 1916), (675, 1884), (760, 1878), (940, 1884)],
    ]

    ys_full = np.arange(y_start, y_end, dtype=np.float32)
    seams = []
    for knots in seam_knots:
        ky = np.array([k[0] for k in knots], dtype=np.float32)
        kx = np.array([k[1] for k in knots], dtype=np.float32)
        seams.append(np.round(np.interp(ys_full, ky, kx)).astype(np.int32))

    # Symmetric arm-silhouette restoration (ONLY where a neighbor occludes an outer elbow!)
    # Every outfit in outfits.webp is dead front-facing, so mirroring ONLY the outer arm/sleeve
    # region fills the occluded vertical cut cleanly while keeping chest badges/patches intact.
    def mirror_outer_arm(rgba_arr, head_x, source_side, y_min_frac=0.36, y_max_frac=0.72, x_offset_px=72):
        out = rgba_arr.copy()
        oh, ow, _ = out.shape
        y0 = int(oh * y_min_frac)
        y1 = int(oh * y_max_frac)
        hx = int(round(head_x))
        for y in range(y0, y1):
            for d in range(x_offset_px, min(hx, ow - hx)):
                sx = hx - d if source_side == "left" else hx + d
                tx = hx + d if source_side == "left" else hx - d
                if 0 <= sx < ow and 0 <= tx < ow:
                    if out[y, tx, 3] < 40 and out[y, sx, 3] >= 40:
                        out[y, tx] = out[y, sx]
        return out

    # Trim tiny neighbor slivers right outside symmetric outer-arm span
    def trim_neighbor_sliver(rgba_arr, head_x, side, max_radius_px, y_min_frac=0.34, y_max_frac=0.76):
        out = rgba_arr.copy()
        oh, ow, _ = out.shape
        y0 = int(oh * y_min_frac)
        y1 = int(oh * y_max_frac)
        hx = int(round(head_x))
        if side == "left":
            x_cut = max(0, hx - max_radius_px)
            out[y0:y1, :x_cut, 3] = 0
        else:
            x_cut = min(ow, hx + max_radius_px)
            out[y0:y1, x_cut:, 3] = 0
        return out

    results = {}
    for idx, name in enumerate(OUTFIT_NAMES):
        left_seam = seams[idx - 1] if idx > 0 else np.full(sh, 0, dtype=np.int32)
        right_seam = seams[idx] if idx < 6 else np.full(sh, w, dtype=np.int32)

        crop_x0 = max(0, int(left_seam.min()) - 48)
        crop_x1 = min(w, int(right_seam.max()) + 48)

        sub = np.full((sh, crop_x1 - crop_x0, 3), 255, dtype=np.uint8)
        raw_slice = arr[y_start:y_end, crop_x0:crop_x1, :]
        xs = np.arange(crop_x0, crop_x1)[None, :]
        keep = (xs >= left_seam[:, None]) & (xs < right_seam[:, None])
        sub[keep] = raw_slice[keep]

        # Pad top/bottom white margin so flood fill wraps completely around
        padded = np.full((sub.shape[0] + 24, sub.shape[1] + 24, 3), 255, dtype=np.uint8)
        padded[12:12 + sub.shape[0], 12:12 + sub.shape[1]] = sub

        tight = name in ("cloud", "celebrate", "settings")
        rgba = soft_matte_white_bg(
            padded,
            tight_white=tight,
            floor_frac=0.08,
            erode_fringe=True,
            largest_cc=True,
            leg_gap=True,
            is_white_suit=(name == "cloud"),
        )
        head_x_in_padded = OUTFIT_HEAD_CENTERS[idx] - crop_x0 + 12

        # Restore occluded outer arm silhouettes symmetrically where neighbors overlapped
        if name == "home":
            rgba = mirror_outer_arm(rgba, head_x_in_padded, source_side="left", y_min_frac=0.35, y_max_frac=0.72, x_offset_px=76)
        elif name == "cloud":
            rgba = mirror_outer_arm(rgba, head_x_in_padded, source_side="left", y_min_frac=0.35, y_max_frac=0.72, x_offset_px=96)
        elif name == "screen":
            rgba = trim_neighbor_sliver(rgba, head_x_in_padded, side="left", max_radius_px=152)
            rgba = mirror_outer_arm(rgba, head_x_in_padded, source_side="left", y_min_frac=0.38, y_max_frac=0.72, x_offset_px=92)
        elif name == "alerts":
            rgba = trim_neighbor_sliver(rgba, head_x_in_padded, side="left", max_radius_px=164)
            rgba = trim_neighbor_sliver(rgba, head_x_in_padded, side="right", max_radius_px=164)
        elif name == "settings":
            rgba = mirror_outer_arm(rgba, head_x_in_padded, source_side="right", y_min_frac=0.35, y_max_frac=0.72, x_offset_px=92)
        elif name == "celebrate":
            rgba = mirror_outer_arm(rgba, head_x_in_padded, source_side="right", y_min_frac=0.35, y_max_frac=0.72, x_offset_px=96)
        elif name == "night":
            rgba = mirror_outer_arm(rgba, head_x_in_padded, source_side="right", y_min_frac=0.35, y_max_frac=0.72, x_offset_px=100)

        # Clean up outer edges after symmetric restore
        rgba = decontaminate_edges(rgba, iters=3)
        results[name] = (rgba, head_x_in_padded)

    return results


def place_on_canvas(rgba, foot_baseline=FOOT_BASELINE_Y, body_scale_ref=None, center_x_hint=None):
    """Crop tightly to alpha>12 bbox, scale cleanly, and place on 512x512 transparent canvas."""
    a = rgba[:, :, 3]
    ys, xs = np.where(a > 12)
    if len(ys) == 0:
        return Image.new("RGBA", (CANVAS_SIZE, CANVAS_SIZE), (0, 0, 0, 0))
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    cropped = Image.fromarray(rgba[y0:y1, x0:x1], mode="RGBA")
    cw, ch = cropped.size

    if body_scale_ref is not None:
        scale = body_scale_ref
    else:
        scale = min(BODY_NORM_HEIGHT / float(ch), 460.0 / float(cw))

    nw = max(1, int(round(cw * scale)))
    nh = max(1, int(round(ch * scale)))
    # Clamp if tall hat/wide coat exceeds canvas
    if nw > CANVAS_SIZE - 16:
        s2 = (CANVAS_SIZE - 16) / float(nw)
        nw = int(round(nw * s2))
        nh = int(round(nh * s2))
    if nh > foot_baseline - 12:
        s2 = (foot_baseline - 12) / float(nh)
        nw = int(round(nw * s2))
        nh = int(round(nh * s2))

    resized = cropped.resize((nw, nh), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", (CANVAS_SIZE, CANVAS_SIZE), (0, 0, 0, 0))

    if center_x_hint is not None:
        # Align head center nicely near canvas center while keeping inside bounds
        rel_hx = (center_x_hint - x0) * (nw / float(cw))
        px = int(round(CANVAS_SIZE * 0.5 - rel_hx))
        px = max(6, min(CANVAS_SIZE - nw - 6, px))
    else:
        px = (CANVAS_SIZE - nw) // 2

    py = foot_baseline - nh
    canvas.alpha_composite(resized, (px, py))
    return canvas


def extract_melancholic(path):
    """
    Extract frog + headphones + wooden plank from melancholic-cloud.webp (1600x1600).
    Flood-fills away blue sky & white-gray clouds from top/right/bottom borders while keeping
    the yellow frog, cream belly, black headphones, olive limbs, and warm brown wooden plank.
    Applies a gentle horizontal fade on the far-left edge of the wooden plank.
    """
    im = Image.open(path).convert("RGB")
    arr = np.array(im)
    # Crop around frog + headphones + wooden plank
    x0, y0, x1, y1 = 0, 740, 880, 1450
    sub = arr[y0:y1, x0:x1, :]
    h, w, _ = sub.shape
    r = sub[:, :, 0].astype(np.int16)
    g = sub[:, :, 1].astype(np.int16)
    b = sub[:, :, 2].astype(np.int16)
    mn = np.minimum(np.minimum(r, g), b)
    mx = np.maximum(np.maximum(r, g), b)
    rb = r - b
    br = b - r

    # Foreground heuristics for melancholic scene:
    # - Frog yellow skin: R > 165 & G > 125 & (R - B) > 55
    # - Cream belly: R > 175 & G > 155 & B > 110 & (R - B) > 22
    # - Headphones / dark shadows on plank: mx < 78 (cool blue sky is always brighter)
    # - Wooden plank: warm brown/tan (R - B > 18 & mx < 200 & y >= 435)
    # - Olive limbs / sprout leaf: (G > B + 12) & (mn < 175)
    # So background sky/cloud candidates are everything clearly BLUE or cool-white cloud outside frog/plank:
    is_blue_sky = (br >= 1) | ((b >= r - 2) & (b >= 115) & (r < 215))
    is_cool_cloud = (mn >= 118) & (rb <= 24) & (mx >= 135)
    # Protect belly region strictly inside the frog silhouette (approx x in [390,615], y in [225,440])
    yy, xx = np.mgrid[0:h, 0:w]
    in_belly_core = ((xx - 505) / 118.0) ** 2 + ((yy - 320) / 120.0) ** 2 <= 1.0
    in_plank_core = (yy >= 442) & (yy <= 558) & (xx <= 810) & (rb >= 16)
    # Protect dark headphones
    in_headphones = (xx >= 325) & (xx <= 595) & (yy >= 30) & (yy <= 235) & (mx < 95)

    bg_cand = (is_blue_sky | is_cool_cloud) & (~in_belly_core) & (~in_plank_core) & (~in_headphones)

    # Flood fill strictly from top, right, and bottom borders (not left where plank extends!)
    bg = np.zeros((h, w), dtype=bool)
    q = deque()

    def push(y, x):
        if 0 <= y < h and 0 <= x < w and not bg[y, x] and bg_cand[y, x]:
            bg[y, x] = True
            q.append((y, x))

    for x in range(w):
        push(0, x)
        push(h - 1, x)
    for y in range(h):
        push(y, w - 1)
        if y < 435 or y > 585:
            push(y, 0)

    while q:
        y, x = q.popleft()
        if y > 0 and not bg[y - 1, x] and bg_cand[y - 1, x]:
            bg[y - 1, x] = True
            q.append((y - 1, x))
        if y + 1 < h and not bg[y + 1, x] and bg_cand[y + 1, x]:
            bg[y + 1, x] = True
            q.append((y + 1, x))
        if x > 0 and not bg[y, x - 1] and bg_cand[y, x - 1]:
            bg[y, x - 1] = True
            q.append((y, x - 1))
        if x + 1 < w and not bg[y, x + 1] and bg_cand[y, x + 1]:
            bg[y, x + 1] = True
            q.append((y, x + 1))

    # Also remove any trapped bright-blue sky gap directly between the two dangling legs
    leg_gap = (xx >= 475) & (xx <= 595) & (yy >= 490) & (yy <= 625) & (is_blue_sky | is_cool_cloud)
    bg = bg | leg_gap

    # Keep only the single largest connected foreground (frog + headphones + plank) — drops floating clouds!
    fg = keep_largest_cc(~bg)
    alpha = (fg.astype(np.uint8)) * 255
    a_img = Image.fromarray(alpha, mode="L")
    alpha = np.array(a_img.filter(ImageFilter.GaussianBlur(0.65)), dtype=np.float32)

    # Gentle horizontal alpha fade on far-left plank edge (0..64px) so it floats naturally
    fade_w = 72
    fade = np.linspace(0.0, 1.0, fade_w, dtype=np.float32)
    alpha[:, :fade_w] *= fade[None, :]

    # Keep interior of frog cleanly opaque
    eroded = np.array(a_img.filter(ImageFilter.MinFilter(3)))
    core = (eroded == 255) & (xx >= fade_w)
    alpha[core] = 255.0

    rgba = np.dstack([sub, np.clip(alpha, 0, 255).astype(np.uint8)])
    rgba = decontaminate_edges(rgba, iters=6)

    # Fit cleanly onto 512x512 canvas centered
    ys, xs = np.where(rgba[:, :, 3] > 12)
    cropped = Image.fromarray(rgba[int(ys.min()):int(ys.max()) + 1, int(xs.min()):int(xs.max()) + 1], mode="RGBA")
    cropped.thumbnail((488, 448), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", (CANVAS_SIZE, CANVAS_SIZE), (0, 0, 0, 0))
    px = (CANVAS_SIZE - cropped.width) // 2
    py = FOOT_BASELINE_Y - cropped.height - 6
    canvas.alpha_composite(cropped, (px, max(16, py)))
    return canvas


def save_webp(img, path, quality=86):
    img.save(path, "WEBP", quality=quality, method=4, minimize_size=True)
    return os.path.getsize(path)


def save_ui_icons(assets_map):
    """Refresh all 12 root transparent UI PNG icons from clean extracted cutouts."""
    icon_specs = [
        ("app_icon",  "base",        512),
        ("compact",   "base",        512),
        ("hero",      "base",        512),
        ("dashboard", "home",        256),
        ("dispatch",  "home",        256),
        ("running",   "screen",      256),
        ("review",    "celebrate",   256),
        ("settings",  "settings",    256),
        ("members",   "base",        256),
        ("history",   "melancholic", 256),
        ("mcp",       "cloud",       256),
        ("library",   "alerts",      256),
    ]
    total = 0
    for out_name, src_key, sz in icon_specs:
        im = assets_map[src_key]
        if sz != CANVAS_SIZE:
            im = im.resize((sz, sz), Image.Resampling.LANCZOS)
        out_p = os.path.join(NAIWA_DIR, f"{out_name}.png")
        im.save(out_p, "PNG", optimize=True)
        total += os.path.getsize(out_p)
    print(f"UI ICONS refreshed: 12 PNGs, {total} B total")


def make_contact_sheet(assets_map, out_path, dark=False):
    cols, rows = 5, 2
    cell_w, cell_h = 250, 275
    W, H = cols * cell_w + 40, rows * cell_h + 50
    bg_col = (29, 28, 25, 255) if dark else (253, 251, 246, 255)
    txt_col = (232, 229, 220, 235) if dark else (55, 52, 46, 235)
    canvas = Image.new("RGBA", (W, H), bg_col)
    draw = ImageDraw.Draw(canvas)

    order = [
        ("base", "base (idle)"),
        ("base_side", "base_side"),
        ("home", "home (overalls)"),
        ("cloud", "cloud (astronaut)"),
        ("screen", "screen (detective)"),
        ("alerts", "alerts (firefighter)"),
        ("settings", "settings (pajamas)"),
        ("celebrate", "celebrate (tuxedo)"),
        ("night", "night (starry robe)"),
        ("melancholic", "melancholic (cloud)"),
    ]
    for i, (k, label) in enumerate(order):
        r_i, c_i = divmod(i, cols)
        cx = 20 + c_i * cell_w + cell_w // 2
        cy = 22 + r_i * cell_h + 122
        im = assets_map[k].copy()
        im.thumbnail((224, 224), Image.Resampling.LANCZOS)
        x = cx - im.width // 2
        y = cy - im.height // 2
        if dark:
            # Preview exact dark-mode warm soft-glow (--mascot-filter)
            alpha = im.split()[3]
            halo = Image.new("RGBA", im.size, (255, 244, 210, 0))
            halo.putalpha(alpha.point(lambda a: int(a * 0.40)))
            pad = 16
            tmp = Image.new("RGBA", (im.width + pad * 2, im.height + pad * 2), (0, 0, 0, 0))
            tmp.alpha_composite(halo, (pad, pad))
            tmp = tmp.filter(ImageFilter.GaussianBlur(7))
            canvas.alpha_composite(tmp, (x - pad, y - pad))
        canvas.alpha_composite(im, (x, y))
        draw.text((cx - 58, 22 + r_i * cell_h + 240), label, fill=txt_col)

    canvas.convert("RGB").save(out_path, "PNG")
    print(f"PREVIEW {os.path.basename(out_path)}: {os.path.getsize(out_path)} B")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--preview-dir", default="")
    args = parser.parse_args()

    os.makedirs(MASCOT_OUT, exist_ok=True)
    assets = {}

    # 1. base.webp from docs/mascot/base-front.webp
    base_rgb = np.array(Image.open(os.path.join(DOCS_MASCOT, "base-front.webp")).convert("RGB"))
    base_rgba = soft_matte_white_bg(base_rgb, tight_white=False, floor_frac=0.075, erode_fringe=True, largest_cc=True, leg_gap=True)
    assets["base"] = place_on_canvas(base_rgba, foot_baseline=FOOT_BASELINE_Y)

    # 2. base_side.webp from docs/mascot/three-view.webp (top-middle panel, tight crop + largest CC)
    tv = Image.open(os.path.join(DOCS_MASCOT, "three-view.webp")).convert("RGB")
    tv_side = np.array(tv.crop((670, 60, 1110, 910)))
    side_rgba = soft_matte_white_bg(tv_side, tight_white=False, floor_frac=0.075, erode_fringe=True, largest_cc=True, leg_gap=False)
    assets["base_side"] = place_on_canvas(side_rgba, foot_baseline=FOOT_BASELINE_Y)

    # 3. 7 outfits from docs/mascot/outfits.webp with DP color-aware seam separation
    raw_outfits = extract_outfits(os.path.join(DOCS_MASCOT, "outfits.webp"))
    # Measure consistent scale from non-hatted outfits (home=1, settings=5, celebrate=6)
    scales = []
    for ref_name in ("home", "settings", "celebrate"):
        arr_r, _ = raw_outfits[ref_name]
        ys = np.where(arr_r[:, :, 3] > 12)[0]
        if len(ys) > 0:
            scales.append(BODY_NORM_HEIGHT / float(int(ys[-1]) - int(ys[0]) + 1))
    shared_scale = float(np.median(scales)) if scales else None
    print(f"Shared outfit body scale: {shared_scale:.4f}")

    for name in OUTFIT_NAMES:
        arr_o, head_x = raw_outfits[name]
        assets[name] = place_on_canvas(arr_o, foot_baseline=FOOT_BASELINE_Y, body_scale_ref=shared_scale, center_x_hint=head_x)

    # 4. melancholic.webp from docs/mascot/melancholic-cloud.webp
    assets["melancholic"] = extract_melancholic(os.path.join(DOCS_MASCOT, "melancholic-cloud.webp"))

    # Save all 10 WebPs
    total_bytes = 0
    for name, img in assets.items():
        sz = save_webp(img, os.path.join(MASCOT_OUT, f"{name}.webp"), quality=86)
        total_bytes += sz
        print(f"WEBP {name}.webp: {sz:6d} B")
    print(f"TOTAL MASCOT WEBP: {len(assets)} files, {total_bytes} B ({total_bytes / 1024:.1f} KB / {total_bytes / (1024 * 1024):.3f} MB)")

    # Refresh 12 root transparent UI icons
    save_ui_icons(assets)

    if args.preview_dir:
        os.makedirs(args.preview_dir, exist_ok=True)
        make_contact_sheet(assets, os.path.join(args.preview_dir, "mascot-cutouts-light.png"), dark=False)
        make_contact_sheet(assets, os.path.join(args.preview_dir, "mascot-cutouts-dark.png"), dark=True)


if __name__ == "__main__":
    main()
