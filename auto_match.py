"""Auto-download official CoC level sprites and auto-identify centered tray cards.

Combines:
  - Exact card-border detection (zero split/half-cut icons!)
  - Native macOS Apple Vision OCR (`./ocr_levels`) to read "Level N" off each card
  - Alpha-masked BGR correlation + foreground IoU + HSV histogram matching
    against 391 cached official CoC level sprites in ref_sprites/
"""
import concurrent.futures
import json
import re
import subprocess
import tempfile
from pathlib import Path

import cv2
import numpy as np
import requests

HERE = Path(__file__).parent
WEB_DIR = HERE / "web"
REF_DIR = HERE / "ref_sprites"
OCR_BIN = HERE / "ocr_levels"
UA = {"User-Agent": "Mozilla/5.0 coc-rebuild"}


def parse_sprites_js():
    txt = (WEB_DIR / "sprites.js").read_text()
    i1 = txt.index("window.SPRITES = ")
    i2 = txt.index("window.MODE_SPRITES = ")
    sprites = json.loads(txt[i1 + 17 : txt.rfind(";", i1, i2)])
    modes = json.loads(txt[i2 + 22 : txt.rfind(";")])
    return sprites, modes


def collect_sprite_entries(top_k_levels=8):
    sprites, modes = parse_sprites_js()
    defs = json.loads((HERE / "defs.json").read_text())
    entries, seen = [], set()

    def add(def_id, tag, src):
        if not src or (def_id, src) in seen:
            return
        seen.add((def_id, src))
        entries.append((def_id, tag, src))

    for def_id, lst in sprites.items():
        if def_id not in defs:
            continue
        cat = defs[def_id].get("category", "")
        k = max(top_k_levels, 10) if cat in ("wall", "trap") else top_k_levels
        for item in lst[-k:]:
            add(def_id, f"lv{item['lv']}", item["url"])

    for def_id, mmap in modes.items():
        if def_id not in defs:
            continue
        for mname, lvmap in mmap.items():
            if not lvmap:
                continue
            for lv in sorted(lvmap.keys(), key=lambda s: int(s))[-3:]:
                add(def_id, f"{mname}_lv{lv}", lvmap[lv])
    return entries


def _download_one(args):
    def_id, tag, src = args
    if src.startswith("assets/"):
        p = WEB_DIR / src
        return (def_id, tag, str(p)) if p.exists() else None
    if not src.startswith("http"):
        return None
    ext = ".webp" if ".webp" in src.lower() else ".png"
    safe_tag = re.sub(r"[^a-zA-Z0-9_-]", "_", tag)
    out = REF_DIR / def_id / f"{safe_tag}{ext}"
    if out.exists() and out.stat().st_size > 200:
        return (def_id, tag, str(out))
    out.parent.mkdir(parents=True, exist_ok=True)
    try:
        r = requests.get(src, headers=UA, timeout=15)
        if r.status_code == 200 and len(r.content) > 200:
            out.write_bytes(r.content)
            return (def_id, tag, str(out))
    except Exception:
        pass
    return None


def ensure_ref_sprites(top_k_levels=8, workers=16):
    entries = collect_sprite_entries(top_k_levels=top_k_levels)
    REF_DIR.mkdir(exist_ok=True)
    out = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
        for res in ex.map(_download_one, entries):
            if res is not None:
                out.append(res)
    return out


def _tag_level(tag: str):
    m = re.search(r"lv(\d+)", tag)
    return int(m.group(1)) if m else None


def load_ref_templates(entries=None):
    """Load cropped alpha-masked reference sprites + parsed level numbers."""
    if entries is None:
        entries = ensure_ref_sprites()
    out = []
    for def_id, tag, path in entries:
        im = cv2.imread(path, cv2.IMREAD_UNCHANGED)
        if im is None or im.ndim < 3 or im.shape[2] < 4:
            continue
        ys, xs = np.where(im[:, :, 3] > 50)
        if len(xs) < 12:
            continue
        crop = im[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
        h, w = crop.shape[:2]
        max_dim = max(h, w)
        if max_dim > 150:
            sc = 150.0 / max_dim
            crop = cv2.resize(crop, (max(8, int(w * sc)), max(8, int(h * sc))), interpolation=cv2.INTER_AREA)
        out.append((def_id, tag, _tag_level(tag), crop))
    return out


def ocr_card_levels(cards_bgr):
    """Read 'Level N' text from the bottom strip of each card using native macOS Vision OCR."""
    if not cards_bgr or not OCR_BIN.exists():
        return [None] * len(cards_bgr)
    levels = []
    with tempfile.TemporaryDirectory() as td:
        paths = []
        for idx, card in enumerate(cards_bgr):
            h, w = card.shape[:2]
            strip = card[int(h * 0.72) : int(h * 0.96), int(w * 0.05) : int(w * 0.95)]
            # Upscale slightly so crisp white outline text reads cleanly
            strip = cv2.resize(strip, None, fx=2.0, fy=2.0, interpolation=cv2.INTER_CUBIC)
            p = str(Path(td) / f"c_{idx:03d}.png")
            cv2.imwrite(p, strip)
            paths.append(p)
        try:
            r = subprocess.run([str(OCR_BIN)] + paths, capture_output=True, text=True, timeout=60)
            rows = json.loads(r.stdout)
            text_by_path = {row["path"]: row["text"] for row in rows}
        except Exception:
            text_by_path = {}
        for p in paths:
            txt = text_by_path.get(p, "")
            # Handle occasional "Leve1 17" / "Lvl 17" / bare "17"
            m = re.search(r"(\d{1,2})", txt)
            levels.append(int(m.group(1)) if m else None)
    return levels


def card_icon_crop(card_bgr):
    """Clean inner icon region excluding xN badge, Level N text, and card borders."""
    h, w = card_bgr.shape[:2]
    return card_bgr[int(h * 0.22) : int(h * 0.78), int(w * 0.11) : int(w * 0.89)]


def match_card(card_bgr, ref_templates, level_hint=None, allowed_ids=None, top_n=3):
    """Identify a centered CoC tray card using sprite correlation + IoU + HSV color + OCR level."""
    ch, cw = card_bgr.shape[:2]
    mid = card_bgr[int(ch * 0.14) : int(ch * 0.84), int(cw * 0.06) : int(cw * 0.94)]
    mid = cv2.resize(mid, (72, 60), interpolation=cv2.INTER_AREA)
    hsv = cv2.cvtColor(mid, cv2.COLOR_BGR2HSV)
    bg = (hsv[:, :, 0] >= 92) & (hsv[:, :, 0] <= 112) & (hsv[:, :, 1] >= 40) & (hsv[:, :, 2] >= 120)
    fg = (~bg).astype(np.uint8) * 255

    # Two-pass: when OCR gave a level, strongly prefer sprites matching that exact level!
    candidates = ref_templates
    if level_hint is not None:
        exact = [r for r in ref_templates if r[2] == level_hint]
        if exact:
            candidates = exact

    def _score(pool):
        best = {}
        for def_id, tag, lv, sp in pool:
            if allowed_ids is not None and def_id not in allowed_ids:
                continue
            sh, sw = sp.shape[:2]
            s = min(72 * 0.90 / sw, 60 * 0.90 / sh)
            tw, th = max(10, int(sw * s)), max(10, int(sh * s))
            if tw >= 72 or th >= 60:
                continue
            r = cv2.resize(sp, (tw, th), interpolation=cv2.INTER_AREA)
            mask = (r[:, :, 3] > 120).astype(np.uint8) * 255
            if int(mask.sum()) < 255 * 220:
                continue
            res = cv2.matchTemplate(mid, r[:, :, :3], cv2.TM_CCOEFF_NORMED, mask=mask)
            res = np.nan_to_num(res, nan=-1.0, posinf=-1.0, neginf=-1.0)
            _, val, _, loc = cv2.minMaxLoc(res)
            mx, my = loc
            fg_patch = fg[my : my + th, mx : mx + tw]
            inter = int(np.logical_and(fg_patch > 0, mask > 0).sum())
            union = int(np.logical_or(fg_patch > 0, mask > 0).sum())
            iou = inter / max(1, union)
            sp_h = cv2.calcHist([cv2.cvtColor(r[:, :, :3], cv2.COLOR_BGR2HSV)], [0, 1], mask, [18, 8], [0, 180, 0, 256])
            cd_h = cv2.calcHist([hsv[my : my + th, mx : mx + tw]], [0, 1], mask, [18, 8], [0, 180, 0, 256])
            cv2.normalize(sp_h, sp_h)
            cv2.normalize(cd_h, cd_h)
            hc = max(0.0, float(cv2.compareHist(sp_h, cd_h, cv2.HISTCMP_CORREL)))
            comb = 0.50 * max(0.0, val) + 0.30 * iou + 0.20 * hc
            prev = best.get(def_id)
            if prev is None or comb > prev[0]:
                best[def_id] = (comb, tag)
        return sorted(((sc, d, tag) for d, (sc, tag) in best.items()), reverse=True)

    ranked = _score(candidates)
    # Fallback to all levels if exact-level filter returned nothing or very weak score
    if (not ranked or ranked[0][0] < 0.32) and candidates is not ref_templates:
        ranked = _score(ref_templates)
    return ranked[:top_n]


def find_full_cards(img_bgr, tray_rect):
    """Detect exact centered full card (x1, y1, x2, y2) boxes in the CoC tray bar."""
    y1, y2 = int(min(tray_rect[1], tray_rect[3])), int(max(tray_rect[1], tray_rect[3]))
    strip = img_bgr[max(0, y1) : min(img_bgr.shape[0], y2), :]
    band = cv2.cvtColor(strip[int(strip.shape[0] * 0.12) : int(strip.shape[0] * 0.88), :], cv2.COLOR_BGR2HSV)
    is_gap = np.mean(band[:, :, 2] < 85, axis=0) > 0.55
    is_card = ~is_gap
    runs, in_r, s = [], False, 0
    for x, val in enumerate(is_card):
        if val and not in_r:
            in_r, s = True, x
        elif not val and in_r:
            in_r = False
            if 195 <= x - s <= 238:
                runs.append((s, x))
    if in_r and 195 <= len(is_card) - s <= 238:
        runs.append((s, len(is_card)))
    if not runs:
        return []

    cw = float(np.median([b - a for a, b in runs]))
    centers = [0.5 * (a + b) for a, b in runs]
    diffs = [centers[i + 1] - centers[i] for i in range(len(centers) - 1) if 220 <= centers[i + 1] - centers[i] <= 245]
    pitch = float(np.median(diffs)) if diffs else (cw + 15.0)
    anchor = centers[0]
    W = strip.shape[1]
    k_lo = -int(anchor // pitch)
    k_hi = int((W - anchor) // pitch)
    out = []
    for k in range(k_lo, k_hi + 1):
        cx = anchor + k * pitch
        x1 = int(round(cx - cw / 2))
        x2 = int(round(cx + cw / 2))
        if x1 >= 0 and x2 <= W:
            out.append((x1, y1, x2, y2))
    return out


if __name__ == "__main__":
    print("Downloading/caching official CoC level sprites...")
    entries = ensure_ref_sprites(top_k_levels=8)
    print(f"Cached {len(entries)} sprites in {REF_DIR}")
