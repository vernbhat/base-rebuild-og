"""Inspect & automatically configure multi-state / directional Clash of Clans buildings.

Live-verified on OnePlus Nord 2 (CPH2491, 2772x1240 landscape) in Village Edit Mode:
  - Fixed two-button action bar (above the bottom tray):
      * Left button  (Remove / Select Row): (1280, 861)
      * Right button (Action):              (1490, 857)
        - x-bow:            "Air & Ground" <-> "Ground"
        - inferno-tower:    "Multiple" <-> "Single"
        - skeleton-trap:    "Air" <-> "Ground"
        - crafting-station: "Cycle Defense" (label above building: Cake-A-Pult / Hot Candle / Hero Hunter)
        - spell-tower:      "Choose Spell"  -> 4-card popup (Rage, Poison, Invisibility, Earthquake)
        - hero-banner:      current hero portrait -> 5-card hero picker popup (matched via templates_heroes/)
        - firespitter:      "Rotate" (4x90°)
        - air-sweeper:      "Rotate" (8x45°)
      * Single-button center (Remove only): (1385, 857) (e.g. normal mortar)
  - Note: CoC remembers each building's previous mode/angle. We ALWAYS read current state
    before tapping, and NEVER tap the right button if OCR reads "Remove".
"""
import json
import math
import os
import re
import subprocess
import tempfile
import time
from difflib import SequenceMatcher
from pathlib import Path

import cv2
import numpy as np

HERE = Path(__file__).parent
OCR_BIN = Path(os.environ.get("BASE_BUILD_OCR_BIN", HERE / "ocr_levels"))
GG_DIR = HERE / "web" / "assets" / "gg"
HERO_TPL_DIR = HERE / "templates_heroes"

# Reference resolution where button/popup coords were measured live (CPH2491 landscape)
REF_W, REF_H = 2772.0, 1240.0
BTN_LEFT_XY = (1280, 861)
BTN_RIGHT_XY = (1490, 857)
BTN_CENTER_XY = (1385, 857)
DESELECT_XY = (420, 300)
POPUP_CLOSE_XY = (200, 300)

# Fixed popup card centers measured live on 2772x1240
SPELL_CARDS_XY = {
    "rage": (1122, 574),
    "poison": (1365, 574),
    "invis": (1607, 574),
    "invisibility": (1607, 574),
    "quake": (1849, 574),
    "earthquake": (1849, 574),
}

MODE_ALIASES = {
    "town-hall": {
        "archer": "archer", "archer-hall": "archer",
        "barbarian": "barbarian", "barbarian-hall": "barbarian",
        "wizard": "wizard", "wizard-hall": "wizard",
        "none": "none", "default": "none", "no-troops": "none",
    },
    "crafting-station": {
        "hero-hunter": "hero hunter", "hunter": "hero hunter",
        "hot-candle": "hot candle", "candle": "hot candle",
        "cake-a-pult": "cake-a-pult", "cake": "cake-a-pult",
    },
    "inferno-tower": {"single": "single", "multi": "multiple", "multiple": "multiple"},
    "x-bow": {"both": "air & ground", "air": "air & ground", "ground": "ground"},
    "multi-gear-tower": {"long": "long", "fast": "fast"},
    "mortar": {"burst": "burst", "normal": "normal", "standard": "normal"},
    "spell-tower": {
        "rage": "rage", "poison": "poison",
        "invis": "invisibility", "invisibility": "invisibility",
        "quake": "earthquake", "earthquake": "earthquake",
    },
    "skeleton-trap": {"ground": "ground", "air": "air"},
    "hero-banner": {
        "king": "king", "barbarian-king": "king",
        "queen": "queen", "archer-queen": "queen",
        "warden": "warden", "grand-warden": "warden",
        "rc": "rc", "royal-champion": "rc",
        "prince": "prince", "minion-prince": "prince",
        "duke": "duke", "dragon-duke": "duke",
    },
    "guardian-shrine": {
        "longshot": "longshot", "smasher": "smasher", "logger": "logger",
    },
}

DIRECTIONAL_IDS = {"air-sweeper": 45, "firespitter": 90}
TOGGLE_IDS = {"x-bow", "inferno-tower", "skeleton-trap", "multi-gear-tower", "mortar"}
CONFIGURABLE_IDS = set(MODE_ALIASES.keys()) | set(DIRECTIONAL_IDS.keys())

GG_SWEEPER = {
    0:   "air_mortar_lvl7__windmachine_base__aim0.937b8d9f0a.webp",
    45:  "air_mortar_lvl7__windmachine_base__aim45.5aea8ada06.webp",
    90:  "air_mortar_lvl7__windmachine_base__aim90.2dbe5c73f6.webp",
    135: "air_mortar_lvl7__windmachine_base__aim135.45b5e8b98e.webp",
    180: "air_mortar_lvl7__windmachine_base__aim180.c49a2d244c.webp",
    225: "air_mortar_lvl7__windmachine_base__aim225.92b6e12c66.webp",
    270: "air_mortar_lvl7__windmachine_base__aim270.66b20834d0.webp",
    315: "air_mortar_lvl7__windmachine_base__aim315.177b397103.webp",
}

GG_FIRESPITTER = {
    0:   "firespitter_lvl3__gold_storage_lvl8_base__aim0.11d122b833.webp",
    90:  "firespitter_lvl3__gold_storage_lvl8_base__aim90.4d12e9483f.webp",
    180: "firespitter_lvl3__gold_storage_lvl8_base__aim180.c39a07620b.webp",
    270: "firespitter_lvl3__gold_storage_lvl8_base__aim270.155b97d3cf.webp",
}

# Known OCR noise tokens observed on CoC's stylized display font
_OCR_WORD_FIXES = [
    (r"\b(p+n+o*u*n*d|gnound|grcund|groun[do0])\b", "ground"),
    (r"\b(herd|heao)\b", "hero"),
    (r"\b(rem[o0]ve|rernove|rnove|ove|rem)\b", "remove"),
    (r"\b(mu[lti]+ple|mult[i1]p[l1]e)\b", "multiple"),
    (r"\b(s[i1]ng[l1]e)\b", "single"),
    (r"\b(r[o0]tat[e3])\b", "rotate"),
    (r"\b([cg]yc[l1i][e3])\b", "cycle"),
    (r"\b(ch|sh)an[gy][e3]\b", "change"),
    (r"\b(ch|sh)[o0][o0]se\b", "choose"),
    (r"\b(sp[e3][l1][l1i])\b", "spell"),
    (r"\b(a[i1]r)\b", "air"),
]


def _sxy(xy, shape):
    h, w = shape[:2]
    return int(round(xy[0] * w / REF_W)), int(round(xy[1] * h / REF_H))


def _sbox(x1, y1, x2, y2, shape):
    h, w = shape[:2]
    sx, sy = w / REF_W, h / REF_H
    return (
        max(0, int(round(x1 * sx))),
        max(0, int(round(y1 * sy))),
        min(w, int(round(x2 * sx))),
        min(h, int(round(y2 * sy))),
    )


def normalize_ocr(text: str) -> str:
    t = (text or "").lower().replace("€", "&").replace("£", "&")
    t = re.sub(r"[^a-z0-9&\- ]+", " ", t)
    t = re.sub(r"\s+", " ", t).strip()
    for pat, repl in _OCR_WORD_FIXES:
        t = re.sub(pat, repl, t)
    return t


def _ocr_rows(img_bgr, upscale=1):
    if not OCR_BIN.exists() or img_bgr is None or img_bgr.size == 0:
        return []
    work = cv2.resize(img_bgr, None, fx=upscale, fy=upscale, interpolation=cv2.INTER_CUBIC) if upscale > 1 else img_bgr
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tf:
        path = tf.name
    try:
        cv2.imwrite(path, work)
        r = subprocess.run([str(OCR_BIN), path], capture_output=True, text=True, timeout=20)
        if not r.stdout.strip():
            return []
        payload = json.loads(r.stdout)
        rows = []
        for doc in payload if isinstance(payload, list) else []:
            if isinstance(doc.get("rows"), list):
                rows.extend(doc["rows"])
            elif doc.get("text"):
                rows.append({"text": doc["text"]})
        return rows
    except Exception:
        return []
    finally:
        Path(path).unlink(missing_ok=True)


def _ocr_text(img_bgr, upscale=2) -> str:
    rows = _ocr_rows(img_bgr, upscale=upscale)
    return normalize_ocr(" ".join(d.get("text", "") for d in rows))


def _read_action_buttons(img_bgr):
    """Return normalized (left_label, right_label) from the two-button action bar."""
    lx1, ly1, lx2, ly2 = _sbox(1185, 880, 1385, 985, img_bgr.shape)
    rx1, ry1, rx2, ry2 = _sbox(1390, 880, 1600, 985, img_bgr.shape)
    left = _ocr_text(img_bgr[ly1:ly2, lx1:lx2], upscale=2)
    right = _ocr_text(img_bgr[ry1:ry2, rx1:rx2], upscale=2)
    return left, right


def _is_wall_bar(left: str, right: str) -> bool:
    return ("select" in left and "remove" in right) or (right == "remove")


def _match_choice(ocr_str: str, candidates):
    """Fuzzy-match ocr_str against candidate strings; returns (best_key, score)."""
    if not ocr_str:
        return None, 0.0
    best_k, best_s = None, 0.0
    for c in candidates:
        if c in ocr_str:
            return c, 1.0
        # Special case for "air & ground" vs "ground"
        if c == "air & ground" and "air" in ocr_str and "ground" in ocr_str:
            return c, 1.0
        s = SequenceMatcher(None, ocr_str, c).ratio()
        if s > best_s:
            best_k, best_s = c, s
    return best_k, best_s


def build_configure_plan(layout: dict) -> list:
    """Extract all multi-state and directional buildings with their desired target state."""
    plan = []
    for it in layout.get("items", []):
        d = it.get("defId")
        if d not in CONFIGURABLE_IDS:
            continue
        mode = it.get("mode")
        if d in DIRECTIONAL_IDS:
            step = DIRECTIONAL_IDS[d]
            facing = None
            for candidate in (it.get("facing"), it.get("rotation")):
                try:
                    value = float(candidate)
                except (TypeError, ValueError):
                    continue
                if math.isfinite(value):
                    facing = value
                    break
            if facing is None:
                continue
            angle = int(round((facing % 360) / step) * step) % 360
            plan.append({
                "defId": d, "name": it.get("name", d),
                "x": it["x"], "y": it["y"], "cx": it["cx"], "cy": it["cy"], "size": it["size"],
                "kind": "direction", "target": f"{angle}°", "angle": angle, "step": step,
            })
        elif mode is not None:
            raw = str(mode).lower().strip()
            canon = MODE_ALIASES.get(d, {}).get(raw, raw)
            plan.append({
                "defId": d, "name": it.get("name", d),
                "x": it["x"], "y": it["y"], "cx": it["cx"], "cy": it["cy"], "size": it["size"],
                "kind": "mode", "target": canon, "mode": raw,
            })
    return plan


def print_configure_plan(plan: list):
    if not plan:
        print("No mode/angle overrides found in layout.json.")
        return
    print(f"\nPost-build mode & angle checklist ({len(plan)} building(s)):")
    for p in plan:
        tag = f"angle -> {p['target']}" if p["kind"] == "direction" else f"mode  -> {p['target']}"
        print(f"  {p['name']:<20} ({p['x']:2d},{p['y']:2d})  {tag}")


def _detect_facing_angle(img_bgr, center_xy, tile_px, def_id):
    """Estimate current facing angle of Air Sweeper / Firespitter via GG alpha sprites."""
    table = GG_SWEEPER if def_id == "air-sweeper" else GG_FIRESPITTER
    cx, cy = int(center_xy[0]), int(center_xy[1])
    rad = max(24, int(tile_px * (2.2 if def_id == "air-sweeper" else 2.6)))
    h, w = img_bgr.shape[:2]
    roi = img_bgr[max(0, cy - rad) : min(h, cy + rad), max(0, cx - rad) : min(w, cx + rad)]
    if roi.shape[0] < 24 or roi.shape[1] < 24:
        return None, 0.0

    best_angle, best_score = None, -1.0
    for angle, fn in table.items():
        fp = GG_DIR / fn
        if not fp.exists():
            continue
        sp = cv2.imread(str(fp), cv2.IMREAD_UNCHANGED)
        if sp is None or sp.ndim < 3 or sp.shape[2] < 4:
            continue
        ys, xs = np.where(sp[:, :, 3] > 60)
        if len(xs) < 12:
            continue
        crop = sp[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
        target_w = int(tile_px * (2.0 if def_id == "air-sweeper" else 2.7))
        sc = target_w / max(1, crop.shape[1])
        tw, th = max(12, int(crop.shape[1] * sc)), max(12, int(crop.shape[0] * sc))
        if tw >= roi.shape[1] or th >= roi.shape[0]:
            continue
        r = cv2.resize(crop, (tw, th), interpolation=cv2.INTER_AREA)
        mask = (r[:, :, 3] > 110).astype(np.uint8) * 255
        if int(mask.sum()) < 255 * 20:
            continue
        res = cv2.matchTemplate(roi, r[:, :, :3], cv2.TM_CCOEFF_NORMED, mask=mask)
        val = float(np.nan_to_num(res, nan=-1.0).max())
        if val > best_score:
            best_score = val
            best_angle = angle
    return best_angle, best_score


def _load_hero_templates():
    out = {}
    if not HERO_TPL_DIR.exists():
        return out
    for name in ("king", "queen", "warden", "rc", "prince", "duke"):
        fp = HERO_TPL_DIR / f"{name}_face.png"
        if fp.exists():
            im = cv2.imread(str(fp))
            if im is not None:
                out[name] = im
    return out


def _inner_face(bgr):
    """Tight center-upper crop excluding borders, level badge, shield icon, and swap arrows."""
    h, w = bgr.shape[:2]
    return bgr[int(h * 0.04) : int(h * 0.72), int(w * 0.14) : int(w * 0.86)]


def _match_hero_in_roi(roi_bgr, templates):
    """Multi-scale inner-face match returning (hero_name, score, center_xy_in_roi)."""
    best = (None, -1.0, None)
    rh, rw = roi_bgr.shape[:2]
    for name, tpl in templates.items():
        base = _inner_face(tpl)
        bh, bw = base.shape[:2]
        for sc in (0.72, 0.80, 0.88, 0.96, 1.04):
            tw, th = int(bw * sc), int(bh * sc)
            if tw < 24 or th < 24 or tw > rw or th > rh:
                continue
            t = cv2.resize(base, (tw, th), interpolation=cv2.INTER_AREA if sc < 1 else cv2.INTER_CUBIC)
            res = cv2.matchTemplate(roi_bgr, t, cv2.TM_CCOEFF_NORMED)
            _, maxv, _, maxloc = cv2.minMaxLoc(res)
            if maxv > best[1]:
                cx = maxloc[0] + tw // 2
                cy = maxloc[1] + th // 2
                best = (name, float(maxv), (cx, cy))
    return best


def _tap_deselect(dev, shape):
    dx, dy = _sxy(DESELECT_XY, shape)
    dev.tap(dx, dy, settle_ms=140)


def _configure_toggle(dev, shape, target, entry):
    """Handle 2-state switches: x-bow, inferno-tower, skeleton-trap, multi-gear-tower, mortar."""
    img = dev.screenshot()
    left, right = _read_action_buttons(img)
    entry["bar_before"] = {"left": left, "right": right}
    if _is_wall_bar(left, right):
        entry["status"] = "no_switch" if (entry["defId"] == "mortar" and "select" not in left) else "skipped_wall"
        return
    if not right:
        entry["status"] = "no_switch"
        return
    # Canonical target matching
    cands = sorted(set(MODE_ALIASES.get(entry["defId"], {}).values()))
    if target not in cands:
        cands.append(target)
    cur, sc = _match_choice(right, cands)
    entry["seen_before"] = cur
    entry["ocr_score"] = round(sc, 2)
    if sc >= 0.55 and cur == target:
        entry["status"] = "ok"
        return
    # Special safety for x-bow: "air" alone shouldn't confuse with "ground"
    bx, by = _sxy(BTN_RIGHT_XY, shape)
    dev.tap(bx, by, settle_ms=320)
    img2 = dev.screenshot()
    _, right2 = _read_action_buttons(img2)
    cur2, sc2 = _match_choice(right2, cands)
    entry["bar_after"] = right2
    entry["seen_after"] = cur2
    if sc2 >= 0.55 and cur2 == target:
        entry["status"] = "switched"
    else:
        entry["status"] = "manual_check"


def _configure_spell_tower(dev, shape, target, entry):
    img = dev.screenshot()
    left, right = _read_action_buttons(img)
    entry["bar_before"] = {"left": left, "right": right}
    if _is_wall_bar(left, right) or ("choose" not in right and "spell" not in right):
        entry["status"] = "skipped_wall" if _is_wall_bar(left, right) else "manual_check"
        return
    bx, by = _sxy(BTN_RIGHT_XY, shape)
    dev.tap(bx, by, settle_ms=420)
    dlg = dev.screenshot()
    # Try exact OCR location inside popup first; fall back to live-measured card coords
    px1, py1, px2, py2 = _sbox(960, 350, 2020, 750, dlg.shape)
    rows = _ocr_rows(dlg[py1:py2, px1:px2], upscale=1)
    tap_xy = None
    for row in rows:
        txt = normalize_ocr(row.get("text", ""))
        if target[:5] in txt and "choose" not in txt:
            bb = row.get("bbox")
            if bb and len(bb) == 4:
                # Row bbox is normalized [x, y, w, h] or pixel depending on ocr_levels
                if max(bb) <= 1.5:
                    cx = px1 + int((bb[0] + bb[2] * 0.5) * (px2 - px1))
                    cy = py1 + int((bb[1] + bb[3] * 0.5) * (py2 - py1)) + int(65 * shape[0] / REF_H)
                else:
                    cx = px1 + int(bb[0] + bb[2] * 0.5)
                    cy = py1 + int(bb[1] + bb[3] * 0.5) + int(65 * shape[0] / REF_H)
                tap_xy = (cx, cy)
                break
    if tap_xy is None and target in SPELL_CARDS_XY:
        tap_xy = _sxy(SPELL_CARDS_XY[target], shape)
    if tap_xy is None:
        cx, cy = _sxy(POPUP_CLOSE_XY, shape)
        dev.tap(cx, cy, settle_ms=200)
        entry["status"] = "manual_check"
        return
    dev.tap(tap_xy[0], tap_xy[1], settle_ms=300)
    entry["picked_xy"] = list(tap_xy)
    entry["status"] = "picked"


def _configure_crafting_station(dev, shape, pt, target, entry):
    img = dev.screenshot()
    left, right = _read_action_buttons(img)
    entry["bar_before"] = {"left": left, "right": right}
    if _is_wall_bar(left, right) or ("cycle" not in right and "defense" not in right):
        entry["status"] = "skipped_wall" if _is_wall_bar(left, right) else "manual_check"
        return
    cands = ["cake-a-pult", "hot candle", "hero hunter"]
    bx, by = _sxy(BTN_RIGHT_XY, shape)
    h, w = shape[:2]
    tx, ty = int(pt[0]), int(pt[1])
    for step in range(4):
        cur_img = img if step == 0 else dev.screenshot()
        lbl = cur_img[max(0, ty - 145) : max(0, ty - 15), max(0, tx - 145) : min(w, tx + 145)]
        txt = _ocr_text(lbl, upscale=2)
        seen, sc = _match_choice(txt, cands)
        if seen == target and sc >= 0.45:
            entry["seen"] = seen
            entry["cycles"] = step
            entry["status"] = "ok" if step == 0 else "cycled"
            return
        if step < 3:
            dev.tap(bx, by, settle_ms=380)
    entry["status"] = "manual_check"


def _configure_guardian_shrine(dev, shape, pt, target, entry):
    img = dev.screenshot()
    left, right = _read_action_buttons(img)
    entry["bar_before"] = {"left": left, "right": right}
    if _is_wall_bar(left, right) or not any(word in right for word in ("change", "weapon", "cycle")):
        entry["status"] = "manual_check"
        entry["reason"] = "Guardian Shrine mode action was not detected"
        return
    bx, by = _sxy(BTN_RIGHT_XY, shape)
    h, w = shape[:2]
    tx, ty = int(pt[0]), int(pt[1])
    candidates = ["longshot", "smasher", "logger"]
    for step in range(len(candidates)):
        cur_img = img if step == 0 else dev.screenshot()
        lbl = cur_img[max(0, ty - 160) : max(0, ty - 15), max(0, tx - 160) : min(w, tx + 160)]
        txt = _ocr_text(lbl, upscale=2)
        seen, score = _match_choice(txt, candidates)
        if seen == target and score >= 0.45:
            entry["seen"] = seen
            entry["cycles"] = step
            entry["status"] = "ok" if step == 0 else "cycled"
            return
        if step + 1 < len(candidates):
            dev.tap(bx, by, settle_ms=380)
    entry["status"] = "manual_check"
    entry["reason"] = "Guardian Shrine mode label did not match a known option"


def _configure_hero_banner(dev, shape, target, hero_tpls, entry):
    if not hero_tpls or target not in hero_tpls:
        entry["status"] = "manual_check"
        entry["reason"] = "missing hero template"
        return
    img = dev.screenshot()
    left, right = _read_action_buttons(img)
    if _is_wall_bar(left, right):
        entry["status"] = "no_switch" if (entry["defId"] == "mortar" and "select" not in left) else "skipped_wall"
        return
    # Check face currently shown on the right action button
    x1, y1, x2, y2 = _sbox(1404, 776, 1580, 898, img.shape)
    cur_hero, cur_sc, _ = _match_hero_in_roi(img[y1:y2, x1:x2], hero_tpls)
    entry["seen_before"] = cur_hero
    entry["match_score"] = round(cur_sc, 3)
    if cur_hero == target and cur_sc >= 0.50:
        entry["status"] = "ok"
        return
    # Open 5-card hero picker popup
    bx, by = _sxy(BTN_RIGHT_XY, shape)
    dev.tap(bx, by, settle_ms=420)
    dlg = dev.screenshot()
    px1, py1, px2, py2 = _sbox(940, 460, 2040, 710, dlg.shape)
    found, sc, rel_xy = _match_hero_in_roi(dlg[py1:py2, px1:px2], {target: hero_tpls[target]})
    entry["popup_score"] = round(sc, 3)
    if found == target and rel_xy is not None and sc >= 0.60:
        tx, ty = px1 + rel_xy[0], py1 + rel_xy[1]
        dev.tap(tx, ty, settle_ms=320)
        entry["picked_xy"] = [tx, ty]
        entry["status"] = "picked"
    else:
        cx, cy = _sxy(POPUP_CLOSE_XY, shape)
        dev.tap(cx, cy, settle_ms=200)
        entry["status"] = "manual_check"


def _town_hall_choice_rows(rows, target):
    aliases = {
        "archer": ("archer",),
        "barbarian": ("barbarian",),
        "wizard": ("wizard",),
        "none": ("no troops", "default", "none"),
    }
    terms = aliases.get(target, (target,))
    for row in rows:
        text = normalize_ocr(row.get("text", ""))
        if any(term in text for term in terms):
            return row, text
    return None, ""


def _ocr_row_center(row, origin, size):
    bbox = row.get("bbox")
    if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
        return None
    try:
        x, y, width, height = (float(v) for v in bbox)
    except (TypeError, ValueError):
        return None
    if not all(math.isfinite(v) for v in (x, y, width, height)) or width <= 0 or height <= 0:
        return None
    if max(abs(x), abs(y), abs(width), abs(height)) <= 1.5:
        x = origin[0] + (x + width / 2) * size[0]
        y = origin[1] + (y + height / 2) * size[1]
    else:
        x = origin[0] + x + width / 2
        y = origin[1] + y + height / 2
    return int(round(x)), int(round(y))


def _configure_town_hall(dev, shape, target, entry):
    """Choose a Town Hall troop style only when OCR locates the requested popup label."""
    img = dev.screenshot()
    left, right = _read_action_buttons(img)
    entry["bar_before"] = {"left": left, "right": right}
    if _is_wall_bar(left, right) or ("change" not in right and "troop" not in right):
        entry["status"] = "manual_check"
        entry["reason"] = "Change Troop action was not detected"
        return

    bx, by = _sxy(BTN_RIGHT_XY, shape)
    dev.tap(bx, by, settle_ms=420)
    dlg = dev.screenshot()
    px1, py1, px2, py2 = _sbox(900, 340, 2070, 770, dlg.shape)
    rows = _ocr_rows(dlg[py1:py2, px1:px2], upscale=2)
    row, label = _town_hall_choice_rows(rows, target)
    tap_xy = _ocr_row_center(row, (px1, py1), (px2 - px1, py2 - py1)) if row else None
    if tap_xy is None:
        cx, cy = _sxy(POPUP_CLOSE_XY, shape)
        dev.tap(cx, cy, settle_ms=200)
        entry["status"] = "manual_check"
        entry["reason"] = "Town Hall choice label or its position was not readable"
        return

    dev.tap(*tap_xy, settle_ms=360)
    entry["choice_text"] = label
    entry["picked_xy"] = list(tap_xy)
    entry["status"] = "selected"


def _target_screen_unit(g, cx, cy, angle_deg):
    """Exact screen unit vector corresponding to Goofy Goblins facing angle_deg.

    Verified from gg_ref_firespitter.png & gg_ref_air-sweeper.png:
      0° -> grid (+1, 0) = down-right (↘)   180° -> grid (-1, 0) = up-left (↖)
     90° -> grid (0, +1) = down-left  (↙)   270° -> grid (0, -1) = up-right (↗)
     45° -> down (↓), 135° -> left (←), 225° -> up (↑), 315° -> right (→)
    """
    rad = math.radians(angle_deg)
    gu, gv = math.cos(rad), math.sin(rad)
    v = g.to_screen(cx + gu, cy + gv) - g.to_screen(cx, cy)
    n = float(np.linalg.norm(v))
    return (v / n) if n > 1e-6 else np.array([1.0, 0.0])


def _measure_cone_dir(unselected_bgr, selected_bgr, center_xy, tile_px):
    """Measure exact facing unit vector of the live CoC selection range cone.

    Uses 16-wedge (22.5°) angular brightness histogram on (selected - unselected)
    in an outer annulus (r_in = 3.8 tiles clears the bright white building title label!).
    A 360° range ring cancels equally across all wedges, isolating only the directional cone.
    """
    h, w = selected_bgr.shape[:2]
    cx, cy = float(center_xy[0]), float(center_xy[1])
    u_g = cv2.cvtColor(unselected_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    s_g = cv2.cvtColor(selected_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    diff = s_g - u_g
    # Start outside the building body + floating "Firespitter Level 3" label directly above (270°)
    r_in = max(52.0, tile_px * 3.8)
    r_out = max(130.0, tile_px * 13.5)

    x1, x2 = max(0, int(cx - r_out)), min(int(w * 0.78), int(cx + r_out))
    y1, y2 = max(0, int(cy - r_out)), min(int(h * 0.62), int(cy + r_out))
    if x2 - x1 < 40 or y2 - y1 < 40:
        return None, 0

    ys, xs = np.mgrid[y1:y2, x1:x2]
    dx, dy = xs - cx, ys - cy
    dist = np.hypot(dx, dy)
    roi_d = diff[y1:y2, x1:x2]
    mask = (dist >= r_in) & (dist <= r_out) & (roi_d >= 10.0) & (roi_d <= 95.0)
    cnt = int(mask.sum())
    if cnt < 120:
        return None, cnt

    # 16 angular wedges (22.5° each): smooth with circular ±1 kernel to lock onto cone center
    n_bins = 16
    angs = (np.degrees(np.arctan2(dy[mask], dx[mask])) + 360.0) % 360.0
    bins = np.floor(angs / (360.0 / n_bins)).astype(int) % n_bins
    hist = np.bincount(bins, weights=roi_d[mask], minlength=n_bins).astype(np.float64)
    # Subtract baseline (360° ring / ambient glow) and smooth across wide cone sector (±2 bins = ~112°)
    baseline = float(np.percentile(hist, 25))
    excess = np.maximum(0.0, hist - baseline)
    smooth = np.array([
        excess[(i - 2) % n_bins] * 0.5 + excess[(i - 1) % n_bins]
        + excess[i] * 1.2
        + excess[(i + 1) % n_bins] + excess[(i + 2) % n_bins] * 0.5
        for i in range(n_bins)
    ])
    peak = float(smooth.max())
    med = float(np.median(smooth))
    if peak < 1.0 or (med > 0 and peak / med < 1.45):
        return None, cnt
    best_i = int(np.argmax(smooth))
    peak_deg = (best_i + 0.5) * (360.0 / n_bins)
    rad = math.radians(peak_deg)
    return np.array([math.cos(rad), math.sin(rad)], float), cnt


def _configure_direction(dev, g, shape, pt, tile_px, p, entry):
    """Rotate Air Sweeper / Firespitter using live selection range-cone tracking.

    Taps Rotate up to max_steps times until the live cone aligns with the target GG vector,
    avoiding unreliable sprite matching and regardless of CW vs CCW rotation order.
    """
    _tap_deselect(dev, shape)
    unselected = dev.screenshot()
    dev.tap(int(pt[0]), int(pt[1]), settle_ms=300)
    sel = dev.screenshot()
    left, right = _read_action_buttons(sel)
    entry["bar_before"] = {"left": left, "right": right}
    if _is_wall_bar(left, right) or "rotate" not in right:
        entry["status"] = "skipped_wall" if _is_wall_bar(left, right) else "manual_check"
        _tap_deselect(dev, shape)
        return

    target_u = _target_screen_unit(g, p["cx"], p["cy"], p["angle"])
    max_steps = 8 if p["defId"] == "air-sweeper" else 4
    # Alignment threshold: cos(20°)≈0.94 for 45° sweeper steps, cos(30°)≈0.87 for 90° firespitter
    align_thr = 0.94 if p["step"] == 45 else 0.87
    bx, by = _sxy(BTN_RIGHT_XY, shape)

    best_cos = -2.0
    best_deg = None
    for step in range(max_steps + 1):
        cur_img = sel if step == 0 else dev.screenshot()
        cone_u, px_cnt = _measure_cone_dir(unselected, cur_img, pt, tile_px)
        entry["cone_px"] = px_cnt
        if cone_u is None:
            # No directional cone detected — stop safely rather than spinning blindly
            entry["status"] = "manual_check"
            entry["reason"] = f"selection cone not detected (px={px_cnt})"
            _tap_deselect(dev, shape)
            return
        cos_sim = float(np.dot(cone_u, target_u))
        cone_deg = round((math.degrees(math.atan2(cone_u[1], cone_u[0])) + 360) % 360, 1)
        if step == 0:
            entry["cone_deg_before"] = cone_deg
            entry["cos_before"] = round(cos_sim, 3)
        if cos_sim > best_cos:
            best_cos = cos_sim
            best_deg = cone_deg
        if cos_sim >= align_thr:
            entry["cone_deg_after"] = cone_deg
            entry["cos_after"] = round(cos_sim, 3)
            entry["taps"] = step
            entry["status"] = "ok" if step == 0 else "rotated"
            _tap_deselect(dev, shape)
            return
        if step < max_steps:
            dev.tap(bx, by, settle_ms=260)

    entry["best_cos"] = round(best_cos, 3)
    entry["best_deg"] = best_deg
    entry["status"] = "manual_check"
    entry["reason"] = f"did not lock within {max_steps} rotations (best cos={best_cos:.2f})"
    _tap_deselect(dev, shape)


def configure_on_device(dev, cfg, g, layout, dry_run=False):
    """Configure all multi-state & directional buildings on a connected device.

    Saves detailed results to configure_report.json.
    """
    plan = build_configure_plan(layout)
    print_configure_plan(plan)
    if dry_run or not plan:
        return plan

    hero_tpls = _load_hero_templates()
    probe = dev.screenshot()
    shape = probe.shape
    report = []
    counts = {}

    for p in plan:
        pt = g.to_screen(p["cx"], p["cy"])
        entry = dict(p)
        if p["kind"] == "direction":
            _configure_direction(dev, g, shape, pt, g.tile_px, p, entry)
        else:
            _tap_deselect(dev, shape)
            dev.tap(int(pt[0]), int(pt[1]), settle_ms=280)
            d = p["defId"]
            if d == "town-hall":
                _configure_town_hall(dev, shape, p["target"], entry)
            elif d in TOGGLE_IDS:
                _configure_toggle(dev, shape, p["target"], entry)
            elif d == "spell-tower":
                _configure_spell_tower(dev, shape, p["target"], entry)
            elif d == "crafting-station":
                _configure_crafting_station(dev, shape, pt, p["target"], entry)
            elif d == "guardian-shrine":
                _configure_guardian_shrine(dev, shape, pt, p["target"], entry)
            elif d == "hero-banner":
                _configure_hero_banner(dev, shape, p["target"], hero_tpls, entry)
            _tap_deselect(dev, shape)

        st = entry.get("status", "manual_check")
        counts[st] = counts.get(st, 0) + 1
        extra = ""
        if "seen_before" in entry:
            extra += f" seen={entry['seen_before']}"
        if "cone_deg_after" in entry:
            extra += f" cone={entry['cone_deg_after']}°(cos={entry.get('cos_after', 0):.2f},taps={entry.get('taps', 0)})"
        elif "cone_deg_before" in entry:
            extra += f" cone={entry['cone_deg_before']}°(cos={entry.get('cos_before', 0):.2f})"
        print(f"  [{st:<12}] {p['name']:<18} ({p['x']:2d},{p['y']:2d}) want={p['target']}{extra}")
        report.append(entry)

    out_path = HERE / "configure_report.json"
    out_path.write_text(json.dumps(report, indent=1))
    summary = ", ".join(f"{k}={v}" for k, v in sorted(counts.items()))
    print(f"\nConfigure finished ({summary}) -> {out_path.name}")
    return report
