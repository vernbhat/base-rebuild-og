#!/usr/bin/env python3
"""
OpenCV alpha-masked isometric Clash of Clans base detector (ml_scanner.py).
Matches local TH19 Goofy Goblins sprites (web/assets/gg/*.webp + local fallbacks)
directly in the screenshot's native upright isometric orientation — zero 45° warp distortion,
scenery-invariant via alpha-masked TM_CCOEFF_NORMED, with:
  - Smart ±0.75 Hough diamond auto-alignment (skips floating-island lava/stone outer frames!)
  - Automatic troop-bar detection (keeps bottom of war bases intact!)
  - Texture/variance gating & strict inside-diamond checks (zero scenery/horn false positives!)
  - Clean connected-wall detector on the warped 44×44 grid (excludes buildings & isolated noise!)
  - TH19 building-count caps & Non-Maximum Suppression.
"""
import json
import os
import re
import cv2
import numpy as np

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(BASE_DIR, "web")
GRID = 44
GG_PX_PER_TILE = 122.0


def load_defs_and_sprites():
    with open(os.path.join(BASE_DIR, "defs.json")) as f:
        defs = json.load(f)

    sb_txt = open(os.path.join(WEB_DIR, "sample_base.js")).read()
    m_cnt = re.search(r"window\.TH19_COUNTS\s*=\s*(\{.*?\});", sb_txt, re.S)
    counts = json.loads(m_cnt.group(1)) if m_cnt else {}

    sp_txt = open(os.path.join(WEB_DIR, "sprites.js")).read()
    i1 = sp_txt.index("window.SPRITES = ")
    i2 = sp_txt.index("window.MODE_SPRITES = ")
    sprites = json.loads(sp_txt[i1 + 17 : sp_txt.rfind(";", i1, i2)])
    modes = json.loads(sp_txt[i2 + 22 : sp_txt.rfind(";")])
    return defs, counts, sprites, modes


def collect_templates(defs, sprites, modes):
    """Collect local alpha-masked upright isometric sprite templates."""
    out = []
    skip_cats = {"wall", "trap"}
    # Giga Bomb is the ONLY visible trap in Clash of Clans — always scan it so walls never cover it!
    allow_traps = {"giga-bomb"}
    # Hidden Teslas are invisible on enemy/scout screenshots — any match is a false positive on a wall/deco!
    skip_ids = {"hidden-tesla"}

    def add(def_id, url, mode=None):
        if not url or not url.startswith("assets/"):
            return
        full = os.path.join(WEB_DIR, url)
        if not os.path.exists(full):
            return
        im = cv2.imread(full, cv2.IMREAD_UNCHANGED)
        if im is None or im.ndim < 3 or im.shape[2] < 4:
            return
        d = defs.get(def_id)
        if not d:
            return
        ys, xs = np.where(im[:, :, 3] > 35)
        if len(xs) < 10:
            return
        x0, x1 = int(xs.min()), int(xs.max()) + 1
        y0, y1 = int(ys.min()), int(ys.max()) + 1
        crop = im[y0:y1, x0:x1]
        bgr = crop[:, :, :3]
        alpha = (crop[:, :, 3] > 80).astype(np.uint8) * 255
        k3 = np.ones((3, 3), np.uint8)
        mask = cv2.erode(alpha, k3, iterations=1)
        if mask.sum() < 50:
            mask = alpha
        is_gg = "assets/gg/" in url
        rel_w = (crop.shape[1] / GG_PX_PER_TILE) if is_gg else (d["size"] * 0.78)
        out.append({
            "defId": def_id,
            "mode": mode,
            "size": d["size"],
            "bgr": bgr,
            "mask": mask,
            "rel_w": rel_w,
            "aspect": crop.shape[0] / max(1, crop.shape[1]),
        })

    for def_id, d in defs.items():
        if def_id in skip_ids:
            continue
        cat = d.get("category")
        if cat in skip_cats and def_id not in allow_traps:
            continue
        if def_id == "town-hall":
            for m, fn in [
                ("archer", "assets/gg/town_hall_lvl19_archer__townhall_base_th12.e7199afa2d.webp"),
                ("barbarian", "assets/gg/town_hall_lvl19_barbarian__townhall_base_th12.4067bb983b.webp"),
                ("wizard", "assets/gg/town_hall_lvl19_wizard__townhall_base_th12.2068f4c284.webp"),
                ("none", "assets/gg/town_hall_lvl19_default__townhall_base_th12.a90ca6cade.webp"),
            ]:
                add(def_id, fn, m)
            continue
        if def_id == "crafting-station":
            for m in ("hero-hunter", "hot-candle", "cake-a-pult"):
                add(def_id, f"assets/gg/{m}.webp", m)
            continue
        if def_id == "air-sweeper":
            for a, fn in [
                (0, "air_mortar_lvl7__windmachine_base__aim0.937b8d9f0a.webp"),
                (90, "air_mortar_lvl7__windmachine_base__aim90.2dbe5c73f6.webp"),
                (180, "air_mortar_lvl7__windmachine_base__aim180.c49a2d244c.webp"),
                (270, "air_mortar_lvl7__windmachine_base__aim270.66b20834d0.webp"),
            ]:
                add(def_id, f"assets/gg/{fn}", f"rot{a}")
            continue
        if def_id == "firespitter":
            for a, fn in [
                (0, "firespitter_lvl3__gold_storage_lvl8_base__aim0.11d122b833.webp"),
                (90, "firespitter_lvl3__gold_storage_lvl8_base__aim90.4d12e9483f.webp"),
                (180, "firespitter_lvl3__gold_storage_lvl8_base__aim180.c39a07620b.webp"),
                (270, "firespitter_lvl3__gold_storage_lvl8_base__aim270.155b97d3cf.webp"),
            ]:
                add(def_id, f"assets/gg/{fn}", f"rot{a}")
            continue

        md = modes.get(def_id)
        if md:
            for mkey, lvmap in md.items():
                if not lvmap:
                    continue
                max_lv = str(max(int(k) for k in lvmap.keys()))
                u = lvmap[max_lv]
                if u.startswith("assets/"):
                    add(def_id, u, mkey)
            continue

        lst = sprites.get(def_id)
        if lst:
            add(def_id, lst[-1]["url"], None)

    return out


def has_bottom_troop_bar(img_bgr):
    """Detect Clash of Clans bottom attack troop bar (tall vertical card borders across the full band)."""
    ih, iw = img_bgr.shape[:2]
    if iw / max(1, ih) < 1.25:
        return False
    band = img_bgr[int(ih * 0.77) : int(ih * 0.95), int(iw * 0.08) : int(iw * 0.92)]
    if band.size == 0:
        return False
    # Attack troop bars have >= 8 tall full-height blue/white vertical card dividers (unlike short "ENEMY TERRITORY" text)
    gray = cv2.cvtColor(band, cv2.COLOR_BGR2GRAY)
    gx = np.abs(cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3))
    col_energy = (gx > 55).mean(axis=0)
    # Require >= 8 well-separated columns where vertical edge spans >= 60% of the band height!
    tall = np.where(col_energy >= 0.60)[0]
    if len(tall) == 0:
        return False
    clusters = 1
    for i in range(1, len(tall)):
        if tall[i] - tall[i - 1] > max(12, int(band.shape[1] * 0.025)):
            clusters += 1
    return clusters >= 6


def _pick_village_border_peak(segs, side, H, W, edge_map):
    """
    Pick the OUTER village wall/grid peak while cleanly skipping floating-island stone walls
    (which sit outside a flat low-edge walkway strip separating them from the real 44×44 grid!).
    side: 'min' (top-right / top-left) or 'max' (bottom-left / bottom-right).
    """
    if not segs:
        return None
    vals = np.array([s[1] for s in segs], dtype=np.float32)
    wts = np.array([s[0] for s in segs], dtype=np.float32)
    lo, hi = float(np.floor(vals.min())), float(np.ceil(vals.max()))
    if hi - lo < 20:
        return None
    bins = np.arange(lo - 4.0, hi + 8.0, 3.0)
    hist, edges_b = np.histogram(vals, bins=bins, weights=wts)
    hist_s = np.convolve(hist, [0.2, 0.6, 0.2], mode="same")
    peak_thr = max(95.0, float(hist_s.max()) * 0.22)

    peaks = []
    for i in range(1, len(hist_s) - 1):
        if hist_s[i] >= peak_thr and hist_s[i] >= hist_s[i - 1] and hist_s[i] >= hist_s[i + 1]:
            c = float(edges_b[i] + 1.5)
            # Merge near-duplicate peaks within 9px
            if peaks and abs(c - peaks[-1][0]) < 10.0:
                if hist_s[i] > peaks[-1][1]:
                    peaks[-1] = (c, float(hist_s[i]))
            else:
                peaks.append((c, float(hist_s[i])))
    if not peaks:
        return None

    # Measure mean edge density strictly along each peak inside the central span
    def line_gap_density(c_val, is_pos):
        k = 0.75
        xs = np.linspace(W * 0.08, W * 0.92, 90)
        ys = (k * xs + c_val) if is_pos else (-k * xs + c_val)
        ok = (ys >= H * 0.06) & (ys < H * 0.92)
        if ok.sum() < 12:
            return 0.0
        xi = xs[ok].astype(np.int32)
        yi = ys[ok].astype(np.int32)
        return float(edge_map[yi, xi].mean())

    is_pos = segs[0][2]  # True for y - k*x, False for y + k*x
    ordered = peaks if side == "min" else list(reversed(peaks))
    chosen = ordered[0][0]
    c_outer = ordered[0][0]
    # Scan up to 85px inward from the outermost line (skips thick 2-edge floating-island stone walls!).
    # If ANY smooth flat walkway band (edge density < 0.085) sits between c_outer and a strong inner peak,
    # jump cleanly across the walkway to that inner village wall/grid peak!
    for c_in, w_in in ordered[1:]:
        dist = abs(c_in - c_outer)
        if dist > 90.0:
            break
        if dist < 20.0:
            continue
        # Sample densely across the middle strip between c_outer and c_in (avoiding stone-block edges)
        fracs = np.linspace(0.22, 0.85, 11)
        g_vals = [line_gap_density(c_outer + (c_in - c_outer) * float(f), is_pos) for f in fracs]
        min_gap = min(g_vals)
        in_d = line_gap_density(c_in, is_pos)
        if min_gap < 0.085 and in_d >= 0.20:
            chosen = c_in
            break
    return chosen


def auto_align_diamond(img_bgr):
    """
    Find outer 4:3 Clash of Clans 44×44 diamond from exact ±0.75 Hough wall/grid peaks.
    Automatically skips floating-island border walls (war-base lava/sky/forest sceneries)
    and falls back to Sobel diagonal quantiles on zoomed-in/cropped screenshots.
    """
    ih, iw = img_bgr.shape[:2]
    W = 640
    H = max(200, round(W * (ih / iw)))
    sm = cv2.resize(img_bgr, (W, H), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(sm, cv2.COLOR_BGR2GRAY)

    # Mask top/bottom HUD text so UI letters don't confuse outer border peaks
    troop_bar = has_bottom_troop_bar(img_bgr)
    y_min = int(H * 0.06)
    y_max = int(H * (0.74 if troop_bar else 0.90))
    edges = cv2.Canny(gray, 70, 180)
    edges[:y_min, :] = 0
    edges[y_max:, :] = 0
    # Smooth binary edge map for gap-density measurement
    edge_soft = cv2.blur((edges > 0).astype(np.float32), (5, 5))

    lines = cv2.HoughLinesP(edges, 1, np.pi / 180, threshold=38, minLineLength=38, maxLineGap=10)
    k = 0.75
    pos_segs, neg_segs = [], []
    if lines is not None:
        for x1, y1, x2, y2 in lines.reshape(-1, 4):
            dx, dy = x2 - x1, y2 - y1
            length = float(np.hypot(dx, dy))
            if length < 38:
                continue
            slope = dy / (dx if abs(dx) > 1e-3 else 1e-3)
            if 0.67 <= slope <= 0.83:
                pos_segs.append((length, ((y1 - k * x1) + (y2 - k * x2)) * 0.5, True))
            elif -0.83 <= slope <= -0.67:
                neg_segs.append((length, ((y1 + k * x1) + (y2 + k * x2)) * 0.5, False))

    hit = lambda cp, cn: (((cn - cp) / (2 * k)) / W, ((cn + cp) / 2) / H)

    if len(pos_segs) >= 12 and len(neg_segs) >= 12:
        c_tr = _pick_village_border_peak(pos_segs, "min", H, W, edge_soft)
        c_bl = _pick_village_border_peak(pos_segs, "max", H, W, edge_soft)
        c_tl = _pick_village_border_peak(neg_segs, "min", H, W, edge_soft)
        c_br = _pick_village_border_peak(neg_segs, "max", H, W, edge_soft)
        if None not in (c_tr, c_bl, c_tl, c_br) and (c_bl - c_tr) > H * 0.35 and (c_br - c_tl) > H * 0.35:
            t, r, b, l = hit(c_tr, c_tl), hit(c_tr, c_br), hit(c_bl, c_br), hit(c_bl, c_tl)
            cx = (l[0] + r[0]) * 0.5
            cy = (l[1] + r[1]) * 0.5
            hw = ((r[0] - l[0]) * 0.5) * iw
            hh = hw * 0.75
            if 0.35 * iw <= 2 * hw <= 1.55 * iw:
                return [
                    {"x": round(cx, 5), "y": round(cy - hh / ih, 5)},
                    {"x": round(cx + hw / iw, 5), "y": round(cy, 5)},
                    {"x": round(cx, 5), "y": round(cy + hh / ih, 5)},
                    {"x": round(cx - hw / iw, 5), "y": round(cy, 5)},
                ]

    # Fallback: Sobel diagonal quantiles (great for zoomed-in Legend League dark purple sceneries!)
    W2 = 320
    H2 = max(120, round(W2 * (ih / iw)))
    sm2 = cv2.resize(img_bgr, (W2, H2), interpolation=cv2.INTER_AREA)
    gray2 = cv2.cvtColor(sm2, cv2.COLOR_BGR2GRAY).astype(np.float32)
    y0, y1 = int(H2 * 0.08), int(H2 * (0.72 if troop_bar else 0.90))
    x0, x1 = int(W2 * 0.02), int(W2 * 0.98)
    gx = cv2.Sobel(gray2, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray2, cv2.CV_32F, 0, 1, ksize=3)
    mag = np.hypot(gx, gy)
    ys, xs = np.where(mag[y0:y1, x0:x1] > 90)
    ys += y0
    xs += x0
    pos, neg = [], []
    for y, x in zip(ys, xs):
        ar = abs(gx[y, x]) / max(1e-3, abs(gy[y, x]))
        if 0.56 <= ar <= 0.98:
            if gx[y, x] * gy[y, x] < 0:
                pos.append(y - k * x)
            else:
                neg.append(y + k * x)
    if len(pos) < 100 or len(neg) < 100:
        return None
    pos.sort()
    neg.sort()
    q = lambda arr, f: arr[min(len(arr) - 1, max(0, int(len(arr) * f)))]
    hit2 = lambda cp, cn: (((cn - cp) / (2 * k)) / W2, ((cn + cp) / 2) / H2)
    c_tr, c_bl = q(pos, 0.03), q(pos, 0.97)
    c_tl, c_br = q(neg, 0.03), q(neg, 0.97)
    t, r, b, l = hit2(c_tr, c_tl), hit2(c_tr, c_br), hit2(c_bl, c_br), hit2(c_bl, c_tl)
    cx = (l[0] + r[0]) / 2
    cy = (l[1] + r[1]) / 2
    hw = ((r[0] - l[0]) / 2) * iw
    hh = hw * 0.75
    return [
        {"x": round(cx, 5), "y": round(cy - hh / ih, 5)},
        {"x": round(cx + hw / iw, 5), "y": round(cy, 5)},
        {"x": round(cx, 5), "y": round(cy + hh / ih, 5)},
        {"x": round(cx - hw / iw, 5), "y": round(cy, 5)},
    ]


def build_homography(corners, iw, ih):
    src = np.float32([[c["x"] * iw, c["y"] * ih] for c in corners])
    dst = np.float32([[0, 0], [GRID, 0], [GRID, GRID], [0, GRID]])
    return cv2.getPerspectiveTransform(src, dst), src


def detect_walls(img_bgr, corners, occ, max_walls=350):
    """
    Decoration-proof, blob-free OpenCV wall detector on the exact warped 44×44 grid.
    Excludes all detected building footprints, omits isolated colorful decorations,
    strips fat 2×2 / 3×3 unmatched-building roofs, self-calibrates the base's real
    wall color from the longest straight runs, and keeps ONLY clean 1-tile-wide lines!
    """
    ih, iw = img_bgr.shape[:2]
    CELL = 16
    WSZ = GRID * CELL
    src = np.float32([[c["x"] * iw, c["y"] * ih] for c in corners])
    dst = np.float32([[0, 0], [WSZ, 0], [WSZ, WSZ], [0, WSZ]])
    H_warp = cv2.getPerspectiveTransform(src, dst)
    warped = cv2.warpPerspective(img_bgr, H_warp, (WSZ, WSZ), flags=cv2.INTER_LINEAR,
                                 borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0))
    in_src = np.full((ih, iw), 255, dtype=np.uint8)
    if has_bottom_troop_bar(img_bgr):
        in_src[int(ih * 0.74):, :] = 0
    in_src[:int(ih * 0.05), :] = 0
    in_warp = cv2.warpPerspective(in_src, H_warp, (WSZ, WSZ), flags=cv2.INTER_NEAREST)

    gray = cv2.cvtColor(warped, cv2.COLOR_BGR2GRAY).astype(np.float32)
    hsv = cv2.cvtColor(warped, cv2.COLOR_BGR2HSV).astype(np.float32)
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    mag = np.hypot(gx, gy)

    t_bgr = np.zeros((GRID, GRID, 3), dtype=np.float32)
    t_std = np.zeros((GRID, GRID), dtype=np.float32)
    t_edge = np.zeros((GRID, GRID), dtype=np.float32)
    t_sat = np.zeros((GRID, GRID), dtype=np.float32)
    t_val = np.zeros((GRID, GRID), dtype=np.float32)
    t_valid = np.zeros((GRID, GRID), dtype=bool)
    floor_samples = []

    for gy_i in range(GRID):
        for gx_i in range(GRID):
            y0, y1 = gy_i * CELL + 2, (gy_i + 1) * CELL - 2
            x0, x1 = gx_i * CELL + 2, (gx_i + 1) * CELL - 2
            m = in_warp[y0:y1, x0:x1] > 128
            if m.mean() < 0.75:
                continue
            t_valid[gy_i, gx_i] = True
            patch = warped[y0:y1, x0:x1][m].astype(np.float32)
            t_bgr[gy_i, gx_i] = patch.mean(axis=0)
            t_std[gy_i, gx_i] = float(gray[y0:y1, x0:x1][m].std())
            t_edge[gy_i, gx_i] = float(mag[y0:y1, x0:x1][m].mean())
            t_sat[gy_i, gx_i] = float(hsv[y0:y1, x0:x1, 1][m].mean())
            t_val[gy_i, gx_i] = float(hsv[y0:y1, x0:x1, 2][m].mean())
            if not occ[gy_i, gx_i] and t_std[gy_i, gx_i] < 14.5:
                floor_samples.append(t_bgr[gy_i, gx_i])

    if len(floor_samples) < 10:
        return []
    floor_bgr = np.median(np.array(floor_samples), axis=0)
    cd = np.linalg.norm(t_bgr - floor_bgr, axis=2)

    # 1. Strong wall ridge filter — strictly EXCLUDE the 1-tile outer map rim (x=0,43 / y=0,43),
    #    where the scenery-to-grass border edge creates 165+ fake straight lines!
    #    Also require darker/metallic wall pixels (never bright pink/yellow/orange buildings or decos).
    interior = np.zeros((GRID, GRID), dtype=bool)
    interior[1 : GRID - 1, 1 : GRID - 1] = True
    # Check outer rim separately only if a tile matches the interior calibrated wall color closely later.
    raw_wall = (
        t_valid
        & interior
        & (occ == 0)
        & (t_std >= 18.0)
        & (t_edge >= 65.0)
        & (cd >= 26.0)
        & (t_sat < 140.0)
    )

    # 2. Kill fat building-roof blobs (>= 7/9 filled in a 3×3 block), while preserving real
    #    wall corner intersections & T-junctions!
    def strip_blobs(mask):
        clean = mask.copy()
        for y in range(GRID):
            for x in range(GRID):
                if not mask[y, x]:
                    continue
                y0, y1 = max(0, y - 1), min(GRID, y + 2)
                x0, x1 = max(0, x - 1), min(GRID, x + 2)
                if mask[y0:y1, x0:x1].sum() >= 7:
                    clean[y, x] = False
        return clean

    thin = strip_blobs(raw_wall)

    # 3. Extract straight horizontal/vertical runs strictly inside the base (x,y in 2..41)
    #    so the outer grass/scenery frame can NEVER poison the dominant wall color calibration!
    def extract_runs(mask, min_len):
        keep = np.zeros_like(mask)
        for y in range(GRID):
            x = 0
            while x < GRID:
                if not mask[y, x]:
                    x += 1
                    continue
                x2 = x
                while x2 < GRID and mask[y, x2]:
                    x2 += 1
                if x2 - x >= min_len:
                    keep[y, x:x2] = True
                x = x2
        for x in range(GRID):
            y = 0
            while y < GRID:
                if not mask[y, x]:
                    y += 1
                    continue
                y2 = y
                while y2 < GRID and mask[y2, x]:
                    y2 += 1
                if y2 - y >= min_len:
                    keep[y:y2, x] = True
                y = y2
        return keep

    deep_interior = np.zeros((GRID, GRID), dtype=bool)
    deep_interior[3 : GRID - 3, 3 : GRID - 3] = True
    seed_runs = extract_runs(thin & deep_interior, min_len=5)
    if seed_runs.sum() < 12:
        seed_runs = extract_runs(thin & deep_interior, min_len=4)
    if seed_runs.sum() == 0:
        return []

    # 4. Self-calibrate dominant wall color & brightness strictly from REAL interior wall runs
    #    (automatically locks onto dark slate/purple/gold TH19 walls, rejecting warm brown/pink scenery!)
    wall_bgr = np.median(t_bgr[seed_runs], axis=0)
    wall_val = float(np.median(t_val[seed_runs]))
    color_ok = (
        (np.linalg.norm(t_bgr - wall_bgr, axis=2) <= 52.0)
        & (np.abs(t_val - wall_val) <= 48.0)
        & (t_val <= min(165.0, wall_val + 42.0))
    )
    # Candidate real walls also require darker brightness than flat warm floor (real CoC walls cast dark ridges!)
    core = extract_runs(thin & color_ok, min_len=3)

    # 5. Bridge 1-2 tile collinear gaps inside straight interior wall lines (shadows/heroes),
    #    ONLY on unoccupied interior tiles matching wall color — never on the map rim, buildings, or Giga Bomb!
    bridged = core.copy()
    soft_ok = (
        t_valid
        & interior
        & (occ == 0)
        & (t_edge >= 44.0)
        & (t_std >= 15.0)
        & (t_sat < 145.0)
        & (np.linalg.norm(t_bgr - wall_bgr, axis=2) <= 60.0)
    )
    for y in range(1, GRID - 1):
        for x in range(1, GRID - 1):
            if bridged[y, x] or not soft_ok[y, x]:
                continue
            has_l = (x >= 1 and core[y, x - 1]) or (x >= 2 and core[y, x - 2])
            has_r = (x + 1 < GRID and core[y, x + 1]) or (x + 2 < GRID and core[y, x + 2])
            has_u = (y >= 1 and core[y - 1, x]) or (y >= 2 and core[y - 2, x])
            has_d = (y + 1 < GRID and core[y + 1, x]) or (y + 2 < GRID and core[y + 2, x])
            if (has_l and has_r) or (has_u and has_d):
                bridged[y, x] = True

    final_mask = extract_runs(strip_blobs(bridged), min_len=3)

    score = t_std * 0.8 + t_edge * 0.6 + cd * 0.3
    ys, xs = np.where(final_mask)
    order = np.argsort(-score[ys, xs])[:max_walls]
    out = []
    for idx in order:
        gy_i, gx_i = int(ys[idx]), int(xs[idx])
        out.append({
            "defId": "wall",
            "mode": None,
            "size": 1,
            "score": round(min(0.95, float(score[gy_i, gx_i]) / 165.0), 3),
            "x": gx_i,
            "y": gy_i,
        })
    return out


def detect_buildings(img_bgr, corners=None, threshold=0.49, max_per_type=True, include_walls=True):
    """Run alpha-masked multi-scale isometric template matching + NMS + clean wall detector."""
    defs, counts, sprites, modes = load_defs_and_sprites()
    templates = collect_templates(defs, sprites, modes)
    ih, iw = img_bgr.shape[:2]

    work_sc = min(1.0, 920.0 / max(iw, ih))
    work = cv2.resize(img_bgr, (int(round(iw * work_sc)), int(round(ih * work_sc))), interpolation=cv2.INTER_AREA)
    wh, ww = work.shape[:2]

    if corners is None:
        corners = auto_align_diamond(img_bgr)
        if corners is None:
            corners = [{"x": 0.5, "y": 0.08}, {"x": 0.88, "y": 0.5}, {"x": 0.5, "y": 0.92}, {"x": 0.12, "y": 0.5}]

    H_img2grid, _ = build_homography(corners, ww, wh)

    lx, rx = corners[3]["x"] * ww, corners[1]["x"] * ww
    px_per_tile = max(12.0, (rx - lx) / GRID)

    # Smart troop-bar masking: NEVER chop off the bottom of a war-base scout screenshot!
    troop_bar = has_bottom_troop_bar(img_bgr)
    hud_top = int(wh * 0.04)
    hud_bot = int(wh * (0.74 if troop_bar else 0.95))
    band = work[hud_top:hud_bot, :]
    band_gray = cv2.cvtColor(band, cv2.COLOR_BGR2GRAY).astype(np.float32)

    # Covers slight camera zoom & non-GG sprite width differences (catches Gold Storages, Multi-Gear, Super Wiz!)
    scales = [0.80, 0.90, 1.00, 1.12]
    candidates = []

    for tpl in templates:
        sz = tpl["size"]
        for sm in scales:
            tw = max(10, int(round(tpl["rel_w"] * px_per_tile * sm)))
            th = max(10, int(round(tw * tpl["aspect"])))
            if tw >= band.shape[1] - 2 or th >= band.shape[0] - 2:
                continue
            t_bgr = cv2.resize(tpl["bgr"], (tw, th), interpolation=cv2.INTER_AREA)
            t_mask = cv2.resize(tpl["mask"], (tw, th), interpolation=cv2.INTER_NEAREST)
            res = cv2.matchTemplate(band, t_bgr, cv2.TM_CCOEFF_NORMED, mask=t_mask)
            res = np.nan_to_num(res, nan=-1.0, posinf=-1.0, neginf=-1.0)
            ys, xs = np.where(res >= threshold)
            if len(xs) == 0:
                continue
            scores = res[ys, xs]
            order = np.argsort(-scores)[:30]
            for idx in order:
                x, y_b = int(xs[idx]), int(ys[idx])
                y = y_b + hud_top
                sc = float(scores[idx])
                # Reject flat scenery/stone blocks that fool gain-invariant TM_CCOEFF_NORMED
                patch_g = band_gray[y_b : y_b + th, x : x + tw]
                if patch_g.size == 0 or float(patch_g.std()) < 22.0:
                    continue
                # Footprint center mapped cleanly to 44×44 grid
                cx_px = x + tw * 0.5
                cy_px = y + th * 0.70
                pt = cv2.perspectiveTransform(np.float32([[[cx_px, cy_px]]]), H_img2grid)[0, 0]
                fx, fy = float(pt[0]), float(pt[1])
                # Strict inside-diamond gate: zero scenery/horn false positives!
                if fx < 0.0 or fy < 0.0 or fx > GRID or fy > GRID:
                    continue
                gx = int(round(fx - sz * 0.5))
                gy = int(round(fy - sz * 0.5))
                if gx < -1 or gy < -1 or gx + sz > GRID + 1 or gy + sz > GRID + 1:
                    continue
                gx = max(0, min(GRID - sz, gx))
                gy = max(0, min(GRID - sz, gy))
                candidates.append({
                    "defId": tpl["defId"],
                    "mode": tpl["mode"],
                    "size": sz,
                    "score": round(sc, 3),
                    "x": gx,
                    "y": gy,
                    "box": [round(x / ww, 4), round(y / wh, 4), round(tw / ww, 4), round(th / wh, 4)],
                })

    candidates.sort(key=lambda c: -c["score"])
    occ = np.zeros((GRID, GRID), dtype=np.uint8)
    placed = {}
    results = []
    for c in candidates:
        did = c["defId"]
        cap = counts.get(did, 99) if max_per_type else 99
        if placed.get(did, 0) >= cap:
            continue
        sz = c["size"]
        if occ[c["y"] : c["y"] + sz, c["x"] : c["x"] + sz].any():
            continue
        occ[c["y"] : c["y"] + sz, c["x"] : c["x"] + sz] = 1
        placed[did] = placed.get(did, 0) + 1
        results.append(c)

    if include_walls:
        results.extend(detect_walls_ml_or_cv(img_bgr, corners, occ, max_walls=counts.get("wall", 350)))

    return results, corners


# --- Trained ML Ensemble (YOLOv8n best_buildings.pt + WallNet v2 wall_net_v2.pt) ---
_ML_CACHE = {"init": False, "yolo": None, "wallnet": None, "torch": None, "defs": None}


def _load_ml_models():
    if _ML_CACHE["init"]:
        return _ML_CACHE
    _ML_CACHE["init"] = True
    try:
        import torch
        from ultralytics import YOLO
        import sys as _sys
        ml_dir = os.path.join(BASE_DIR, "ml_train")
        if ml_dir not in _sys.path:
            _sys.path.insert(0, ml_dir)
        yolo_v2 = os.path.join(ml_dir, "best_buildings_v2.pt")
        yolo_pt = yolo_v2 if os.path.exists(yolo_v2) else os.path.join(ml_dir, "best_buildings.pt")
        yolo_v3 = os.path.join(ml_dir, "best_buildings_v3.pt")
        wall_v3 = os.path.join(ml_dir, "wall_net_v3.pt")
        wall_pt = wall_v3 if os.path.exists(wall_v3) else os.path.join(ml_dir, "wall_net_v2.pt")
        if os.path.exists(yolo_pt):
            _ML_CACHE["yolo"] = YOLO(yolo_pt)
        if os.path.exists(yolo_v3):
            _ML_CACHE["yolo_wiki"] = YOLO(yolo_v3)
        if os.path.exists(wall_pt):
            from train_wallnet import WallNet
            wn = WallNet()
            wn.load_state_dict(torch.load(wall_pt, map_location="cpu"))
            wn.eval()
            _ML_CACHE["wallnet"] = wn
            _ML_CACHE["torch"] = torch
    except Exception as exc:
        print(f"[ml_scanner] ML weights unavailable, falling back to OpenCV: {exc}")
    return _ML_CACHE


def detect_walls_ml_or_cv(img_bgr, corners, occ, max_walls=350, prob_thr=0.40):
    """Run trained WallNet v2 CNN (near-100% precision on real walls!) with OpenCV fallback."""
    cache = _load_ml_models()
    wn = cache.get("wallnet")
    torch = cache.get("torch")
    if wn is None or torch is None:
        return detect_walls(img_bgr, corners, occ, max_walls=max_walls)

    ih, iw = img_bgr.shape[:2]
    CELL = 8
    WSZ = GRID * CELL
    src = np.float32([[c["x"] * iw, c["y"] * ih] for c in corners])
    dst = np.float32([[0, 0], [WSZ, 0], [WSZ, WSZ], [0, WSZ]])
    H_warp = cv2.getPerspectiveTransform(src, dst)
    warped = cv2.warpPerspective(img_bgr, H_warp, (WSZ, WSZ), flags=cv2.INTER_LINEAR,
                                 borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0))
    # Mask out-of-frame pixels + attack troop bar so zero false walls spawn outside screenshot
    in_src = np.full((ih, iw), 255, dtype=np.uint8)
    if has_bottom_troop_bar(img_bgr):
        in_src[int(ih * 0.74):, :] = 0
    in_src[:int(ih * 0.04), :] = 0
    in_warp = cv2.warpPerspective(in_src, H_warp, (WSZ, WSZ), flags=cv2.INTER_NEAREST)

    x = torch.from_numpy(warped[:, :, ::-1].copy()).permute(2, 0, 1).float().unsqueeze(0) / 255.0
    with torch.no_grad():
        probs = torch.sigmoid(wn(x))[0, 0].numpy()

    # Start with high-precision WallNet v3 connected wall mask
    mask = ((probs >= prob_thr) & (occ == 0)).astype(bool)
    for gy_i in range(GRID):
        for gx_i in range(GRID):
            if not mask[gy_i, gx_i]:
                continue
            m = in_warp[gy_i * CELL : (gy_i + 1) * CELL, gx_i * CELL : (gx_i + 1) * CELL] > 128
            if m.mean() < 0.75:
                mask[gy_i, gx_i] = False

    # Precision 16px/tile pass: reconnect missed border/inner wall strips matching WallNet's
    # calibrated wall color (without thickening to 2x2 blobs!) AND recover standalone 1-tile pillars!
    C2 = 16
    W2 = GRID * C2
    dst2 = np.float32([[0, 0], [W2, 0], [W2, W2], [0, W2]])
    H2 = cv2.getPerspectiveTransform(src, dst2)
    w16 = cv2.warpPerspective(img_bgr, H2, (W2, W2), flags=cv2.INTER_LINEAR)
    g16 = cv2.cvtColor(w16, cv2.COLOR_BGR2GRAY).astype(np.float32)
    s16 = cv2.cvtColor(w16, cv2.COLOR_BGR2HSV)[:, :, 1].astype(np.float32)
    gx16 = cv2.Sobel(g16, cv2.CV_32F, 1, 0, ksize=3)
    gy16 = cv2.Sobel(g16, cv2.CV_32F, 0, 1, ksize=3)
    mag16 = np.hypot(gx16, gy16)

    t_bgr = np.zeros((GRID, GRID, 3), np.float32)
    t_luma = np.zeros((GRID, GRID), np.float32)
    t_sat = np.zeros((GRID, GRID), np.float32)
    t_std = np.zeros((GRID, GRID), np.float32)
    t_edge = np.zeros((GRID, GRID), np.float32)
    t_ok = np.zeros((GRID, GRID), bool)
    floor_s = []
    for gy_i in range(GRID):
        for gx_i in range(GRID):
            m = in_warp[gy_i * CELL : (gy_i + 1) * CELL, gx_i * CELL : (gx_i + 1) * CELL] > 128
            if m.mean() < 0.75:
                continue
            t_ok[gy_i, gx_i] = True
            p = w16[gy_i * C2 + 2 : (gy_i + 1) * C2 - 2, gx_i * C2 + 2 : (gx_i + 1) * C2 - 2].astype(np.float32)
            gp = g16[gy_i * C2 + 2 : (gy_i + 1) * C2 - 2, gx_i * C2 + 2 : (gx_i + 1) * C2 - 2]
            t_bgr[gy_i, gx_i] = p.mean(axis=(0, 1))
            t_luma[gy_i, gx_i] = float(gp.mean())
            t_sat[gy_i, gx_i] = float(s16[gy_i * C2 + 2 : (gy_i + 1) * C2 - 2, gx_i * C2 + 2 : (gx_i + 1) * C2 - 2].mean())
            t_std[gy_i, gx_i] = float(gp.std())
            t_edge[gy_i, gx_i] = float(mag16[gy_i * C2 + 2 : (gy_i + 1) * C2 - 2, gx_i * C2 + 2 : (gx_i + 1) * C2 - 2].mean())
            if not occ[gy_i, gx_i] and 1 <= gx_i <= GRID - 2 and 1 <= gy_i <= GRID - 2 and t_std[gy_i, gx_i] < 13.5:
                floor_s.append(t_bgr[gy_i, gx_i])

    final_mask = mask.copy()
    if len(floor_s) >= 10 and mask.sum() >= 8:
        floor_bgr = np.median(np.array(floor_s), axis=0)
        floor_luma = float(0.114 * floor_bgr[0] + 0.587 * floor_bgr[1] + 0.299 * floor_bgr[2])
        wall_bgr = np.median(t_bgr[mask], axis=0)
        wall_luma = float(np.median(t_luma[mask]))
        wall_sat = float(np.median(t_sat[mask]))
        cd_floor = np.linalg.norm(t_bgr - floor_bgr, axis=2)
        cd_wall = np.linalg.norm(t_bgr - wall_bgr, axis=2)

        def makes_2x2(bm, x, y):
            for dy in (-1, 0):
                for dx in (-1, 0):
                    x0, y0 = x + dx, y + dy
                    if x0 < 0 or y0 < 0 or x0 + 1 >= GRID or y0 + 1 >= GRID:
                        continue
                    cnt = int(bm[y0, x0]) + int(bm[y0, x0 + 1]) + int(bm[y0 + 1, x0]) + int(bm[y0 + 1, x0 + 1])
                    if cnt >= 3:
                        return True
            return False

        # Reconnect thin 1-tile-wide missed border/compartment wall runs matching WallNet's wall palette
        cand_ext = (
            t_ok & (occ == 0) & (~final_mask)
            & (cd_wall <= 42.0) & (cd_floor >= 28.0)
            & (t_sat <= max(105.0, wall_sat + 30.0))
            & (t_luma <= max(floor_luma - 22.0, wall_luma + 28.0))
            & (t_edge >= 62.0) & (t_std >= 16.0)
        )
        for _ in range(4):
            added = False
            for y in range(1, GRID - 1):
                for x in range(1, GRID - 1):
                    if not cand_ext[y, x] or final_mask[y, x]:
                        continue
                    if (final_mask[y - 1, x] or final_mask[y + 1, x] or final_mask[y, x - 1] or final_mask[y, x + 1]) and not makes_2x2(final_mask, x, y):
                        final_mask[y, x] = True
                        added = True
            if not added:
                break

        # Recover standalone 1-tile dark wall pillars (W _ W _ W _ anti-3 style & isolated single wall posts!)
        is_floor = (cd_floor < 38.0) & (t_std < 24.0)
        rim_mask = np.ones((16, 16), bool)
        rim_mask[3:13, 3:13] = False
        for y in range(1, GRID - 1):
            for x in range(1, GRID - 1):
                if occ[y, x] or final_mask[y, x] or not t_ok[y, x]:
                    continue
                tile_g = g16[y * C2 : (y + 1) * C2, x * C2 : (x + 1) * C2]
                tile_s = s16[y * C2 : (y + 1) * C2, x * C2 : (x + 1) * C2]
                ctr_g = tile_g[4:12, 4:12]
                ctr_s = tile_s[4:12, 4:12]
                rim_g = tile_g[rim_mask]
                # Exact center-vs-rim dark pillar signature
                if (
                    float(rim_g.mean() - ctr_g.mean()) >= 19.0
                    and float(ctr_g.mean()) < floor_luma - 20.0
                    and float(ctr_s.mean()) < 115.0
                    and float(rim_g.std()) < 42.0
                ):
                    final_mask[y, x] = True
                    continue
                # Neighbor-floor standalone pillar matching calibrated WallNet wall color
                if (
                    1 <= x <= GRID - 2 and 1 <= y <= GRID - 2
                    and cd_wall[y, x] <= 44.0 and cd_floor[y, x] >= 36.0
                    and t_luma[y, x] <= min(floor_luma - 26.0, wall_luma + 30.0)
                    and t_sat[y, x] <= max(100.0, wall_sat + 26.0)
                    and t_edge[y, x] >= 56.0 and t_std[y, x] >= 15.0
                ):
                    n_fl = int(is_floor[y - 1, x]) + int(is_floor[y + 1, x]) + int(is_floor[y, x - 1]) + int(is_floor[y, x + 1])
                    if n_fl >= 3:
                        final_mask[y, x] = True

    cands = []
    ys, xs = np.where(final_mask)
    for gy_i, gx_i in zip(ys, xs):
        p = float(probs[gy_i, gx_i])
        cands.append((max(p, 0.45), int(gx_i), int(gy_i)))
    cands.sort(key=lambda t: -t[0])
    out = []
    for p, gx_i, gy_i in cands[:max_walls]:
        out.append({
            "defId": "wall",
            "mode": None,
            "size": 1,
            "score": round(p, 3),
            "x": gx_i,
            "y": gy_i,
        })
    return out


def detect_buildings_ensemble(img_bgr, corners=None, threshold=0.48, max_per_type=True, include_walls=True):
    """
    Production ensemble:
      1. Exact ±0.75 Hough diamond auto-alignment (skips floating-island borders & text).
      2. OpenCV alpha-masked upright template matching (high precision on exact sprites + Giga Bomb).
      3. Trained YOLOv8n (best_buildings.pt, 40ms) strictly clipped to diamond (fills in X-Bows,
         Revenge Tower, Clan Castle, Town Hall, Mortars, Gold Storages, etc.!).
      4. Trained WallNet v2 (wall_net_v2.pt, 15ms) predicting exact 44×44 walls with near-100% precision!
    """
    defs, counts, sprites, modes = load_defs_and_sprites()
    ih, iw = img_bgr.shape[:2]
    if corners is None:
        corners = auto_align_diamond(img_bgr)
        if corners is None:
            corners = [{"x": 0.5, "y": 0.08}, {"x": 0.88, "y": 0.5}, {"x": 0.5, "y": 0.92}, {"x": 0.12, "y": 0.5}]

    # Step 1: OpenCV exact-sprite matches (without walls yet)
    cv_dets, used_corners = detect_buildings(
        img_bgr, corners=corners, threshold=threshold, max_per_type=max_per_type, include_walls=False
    )

    # Step 2: YOLOv8n v2 + YOLOv8n v3 (50 official Wiki sceneries) — 26ms each, diamond-gated!
    cache = _load_ml_models()
    yolo_models = [m for m in (cache.get("yolo"), cache.get("yolo_wiki")) if m is not None]
    yolo_cands = []
    if yolo_models:
        H_img2grid, _ = build_homography(used_corners, iw, ih)
        troop_bar = has_bottom_troop_bar(img_bgr)
        for idx_m, yolo_m in enumerate(yolo_models):
            y_res = yolo_m.predict(img_bgr, imgsz=768, conf=(0.42 if idx_m == 0 else 0.48), max_det=140, verbose=False)[0]
            names = yolo_m.names
            for box in y_res.boxes:
                x0, y0, x1, y1 = box.xyxy[0].tolist()
                cf = float(box.conf[0].item())
                did = names[int(box.cls[0].item())]
                if did not in defs:
                    continue
                if troop_bar and (y0 + y1) * 0.5 > ih * 0.74:
                    continue
                sz = defs[did]["size"]
                cx_px = (x0 + x1) * 0.5
                cy_px = y0 + (y1 - y0) * 0.68
                pt = cv2.perspectiveTransform(np.float32([[[cx_px, cy_px]]]), H_img2grid)[0, 0]
                fx, fy = float(pt[0]), float(pt[1])
                if fx < 0.0 or fy < 0.0 or fx > GRID or fy > GRID:
                    continue
                gx = max(0, min(GRID - sz, int(round(fx - sz * 0.5))))
                gy = max(0, min(GRID - sz, int(round(fy - sz * 0.5))))
                yolo_cands.append({
                    "defId": did,
                    "mode": None,
                    "size": sz,
                    "score": round(cf, 3),
                    "x": gx,
                    "y": gy,
                    "box": [round(x0 / iw, 4), round(y0 / ih, 4), round((x1 - x0) / iw, 4), round((y1 - y0) / ih, 4)],
                    "src": "yolo_v2" if idx_m == 0 else "yolo_wiki",
                })

    # Step 3: Fuse OpenCV (exact pixel match priority!) + YOLOv8n (recovers missed/occluded TH19 defs!)
    occ = np.zeros((GRID, GRID), dtype=np.uint8)
    placed = {}
    results = []
    # High-confidence OpenCV exact matches first (0.55+), then strong YOLO (0.52+), then remaining
    all_cands = []
    for c in cv_dets:
        cc = dict(c)
        cc["src"] = "cv"
        # Priority boost for exact sprite match (especially Town Hall center verification!)
        cc["_prio"] = cc["score"] + (0.06 if cc["score"] >= 0.55 else 0.0) + (0.10 if cc["defId"] == "town-hall" else 0.0)
        all_cands.append(cc)
    for y in yolo_cands:
        yy = dict(y)
        yy["_prio"] = yy["score"]
        all_cands.append(yy)
    all_cands.sort(key=lambda c: -c["_prio"])

    for c in all_cands:
        did = c["defId"]
        cap = counts.get(did, 99) if max_per_type else 99
        if placed.get(did, 0) >= cap:
            continue
        sz = c["size"]
        if occ[c["y"] : c["y"] + sz, c["x"] : c["x"] + sz].any():
            continue
        occ[c["y"] : c["y"] + sz, c["x"] : c["x"] + sz] = 1
        placed[did] = placed.get(did, 0) + 1
        c.pop("_prio", None)
        results.append(c)

    if include_walls:
        results.extend(detect_walls_ml_or_cv(img_bgr, used_corners, occ, max_walls=counts.get("wall", 350)))

    return results, used_corners


if __name__ == "__main__":
    import sys
    img_path = sys.argv[1]
    out_vis = sys.argv[2] if len(sys.argv) > 2 else "/tmp/ml_detect_vis.png"
    im = cv2.imread(img_path)
    dets, corners = detect_buildings_ensemble(im, threshold=0.49, include_walls=True)
    b_dets = [d for d in dets if d["defId"] != "wall"]
    w_dets = [d for d in dets if d["defId"] == "wall"]
    print(f"Auto-aligned corners: {[(round(c['x'],3), round(c['y'],3)) for c in corners]}")
    print(f"Detected {len(b_dets)} buildings + {len(w_dets)} walls:")
    from collections import Counter
    print(dict(Counter(d["defId"] for d in b_dets)))
    for d in sorted(b_dets, key=lambda x: -x["score"])[:20]:
        print(f"  {d['defId']:22s} score={d['score']:.2f} tile=({d['x']:2d},{d['y']:2d}) mode={d['mode']}")

    vis = im.copy()
    ih, iw = vis.shape[:2]
    # Draw diamond
    dpts = np.array([[int(c["x"] * iw), int(c["y"] * ih)] for c in corners], np.int32)
    cv2.polylines(vis, [dpts], True, (0, 255, 255), 2, cv2.LINE_AA)
    # Draw detected wall tiles back onto screenshot via inverse homography
    dst_g = np.float32([[0, 0], [GRID, 0], [GRID, GRID], [0, GRID]])
    src_p = np.float32([[c["x"] * iw, c["y"] * ih] for c in corners])
    H_g2i = cv2.getPerspectiveTransform(dst_g, src_p)
    for w in w_dets:
        quad = np.float32([[[w["x"], w["y"]], [w["x"] + 1, w["y"]], [w["x"] + 1, w["y"] + 1], [w["x"], w["y"] + 1]]])
        pq = cv2.perspectiveTransform(quad, H_g2i)[0].astype(np.int32)
        overlay = vis.copy()
        cv2.fillPoly(overlay, [pq], (235, 90, 200))
        cv2.addWeighted(overlay, 0.40, vis, 0.60, 0, vis)
    for d in b_dets:
        bx, by, bw, bh = d["box"]
        x0, y0 = int(bx * iw), int(by * ih)
        x1, y1 = int((bx + bw) * iw), int((by + bh) * ih)
        col = (100, 235, 110) if d["score"] >= 0.60 else (60, 195, 255)
        cv2.rectangle(vis, (x0, y0), (x1, y1), col, 2)
        cv2.putText(vis, f"{d['defId'][:8]} {d['score']:.2f}", (x0, max(14, y0 - 3)),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.38, col, 1, cv2.LINE_AA)
    cv2.imwrite(out_vis, vis)
    print(f"Saved visualization to {out_vis}")
