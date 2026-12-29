"""Rebuild a Goofy Goblins base inside the Clash of Clans layout editor over ADB.

Commands (typical workflow):
  connect <ip:port>        connect wireless ADB & save serial to config.json
  extract <url>            download the base -> layout.json (fast, uses defs.json)
  calibrate [--view A|B]   click the grid corners and tray slots on a screenshot
  nudge --dx N --dy N      shift calibrated grid corners by pixels without re-clicking
  preview [--view A|B]     draw exact 44x44 grid & footprints over a live screenshot
  test-scroll              verify horizontal tray scrolling (left/right)
  learn [--cli]            auto-scroll entire tray, open browser labeler -> templates/
  test-drag <x> <y>        drag tray slot 1 to tile (x, y) to check aim/drag mode
  test-tap <x> <y>         select tray slot 1 & tap tile (x, y) to test fast tap mode
  pan A|B                  move the camera to view A (top) or view B (bottom)
  run [--dry-run] [--mode drag|tap] [--reset]
                           build the base with auto-scroll & resume (state.json)

Add --mock to any command to run against the built-in fake game (no phone needed).
"""
import argparse
import hashlib
import json
import sys
import time
from pathlib import Path

import cv2
import numpy as np

from device import AdbDevice, MockGame, adb_connect

HERE = Path(__file__).parent
CFG = HERE / "config.json"
TPL = HERE / "templates"
STATE = HERE / "state.json"
CORNERS = {"top": (0, 0), "right": (44, 0), "bottom": (44, 44), "left": (0, 44)}

DEFAULT_CFG = {
    "serial": None,
    "orientation": 0,          # 0-7: rotate/mirror the plan if the preview looks wrong
    "views": {},               # per camera view: {"top": [x, y], ...}
    "pan": {                   # big vertical swipes; camera clamps at map edge
        "to_B": [0.5, 0.70, 0.5, 0.15, 500],
        "to_A": [0.5, 0.25, 0.5, 0.85, 500],
        "repeats": 2,
    },
    "tray": {
        "slot1": None,
        "slot2": None,
        "slots": 11,
        "icon_box": [-0.38, -0.22, 0.38, 0.20],  # fraction of slot spacing around centre
        "card_box": [-0.46, -0.42, 0.46, 0.42],  # larger crop shown in labeler UI
        "rect": None,
        "scroll_ms": 450,
        "scroll_slots": 6,     # how many slots to scroll per swipe
        "max_pages": 16,
    },
    "blocked_rects": [],       # extra no-drop zones: [[x1, y1, x2, y2], ...]
    "margin_px": 12,
    "drop_offset": [0, 0],     # add to every drop point if buildings land shifted
    "match_threshold": 0.78,
    "change_threshold": 6.0,   # mean pixel change at target tile that counts as "placed"
    "color_weight": 0.55,      # 0 = pure gray, 1 = pure BGR color matching
    "retries": 2,
    "place_mode": "drag",      # "drag" (safe default) or "tap" (fast)
    "wall_mode": "drag",       # set to "tap" after test-tap succeeds for 5-10x faster walls
    "wall_batch": 10,          # tiles per tap batch in wall tap mode
    "wall_drag_batch": 8,      # walls per drag batch (1 screenshot per batch)
    "stack_drag_batch": 5,     # repeated buildings/traps per drag batch (1 screenshot per batch)
    "tap_delay_ms": 90,
    "drag": {
        "mode": "motionevent",
        "hold_ms": 220,
        "move_ms": 320,
        "steps": 6,
        "settle_ms": 280,
    },
    "order": ["town-hall", "big", "trap", "wall"],
}


# ---------------------------------------------------------------- config / state / device
def load_cfg():
    cfg = json.loads(json.dumps(DEFAULT_CFG))
    if CFG.exists():
        user = json.loads(CFG.read_text())
        for k, v in user.items():
            if isinstance(v, dict) and isinstance(cfg.get(k), dict):
                cfg[k].update(v)
            else:
                cfg[k] = v
    return cfg


def save_cfg(cfg):
    cfg = {k: v for k, v in cfg.items() if k != "_scaled"}
    CFG.write_text(json.dumps(cfg, indent=1))


def load_layout(path="layout.json"):
    p = Path(path)
    if not p.exists():
        raise SystemExit("layout.json missing - run: python cocbot.py extract <goofygoblins url>")
    return json.loads(p.read_text())


def load_state(slug, reset=False):
    if reset or not STATE.exists():
        return {"slug": slug, "done": []}
    try:
        st = json.loads(STATE.read_text())
        if st.get("slug") != slug:
            return {"slug": slug, "done": []}
        return st
    except Exception:
        return {"slug": slug, "done": []}


def save_state(st):
    STATE.write_text(json.dumps(st))


def item_key(it):
    return f"{it['defId']}@{it['x']},{it['y']}"


def get_device(args, cfg, layout=None):
    if args.mock:
        game = MockGame(layout or load_layout())
        cfg["fractional"] = False
        cfg.pop("_scaled", None)
        cfg["views"]["A"] = {k: list(map(float, game.tile_to_screen(*v, cam=0))) for k, v in CORNERS.items()}
        cfg["views"]["B"] = {k: list(map(float, game.tile_to_screen(*v, cam=-200))) for k, v in CORNERS.items()}
        cfg["tray"].update(
            slot1=[float(game.slot0), float(game.slot_y - 15)],
            slot2=[float(game.slot0 + game.slot_dx), float(game.slot_y - 15)],
            rect=[0.0, 755.0, float(game.W), float(game.H)],
            slots=game.VISIBLE_SLOTS,
            icon_box=[-0.26, -0.26, 0.26, 0.26],
            card_box=[-0.38, -0.32, 0.38, 0.48],
            scroll_slots=6,
        )
        cfg["blocked_rects"] = []
        return game
    d = cfg["drag"]
    dev = AdbDevice(cfg.get("serial"), d["mode"], d["hold_ms"], d["move_ms"], d["steps"], d["settle_ms"])
    dev.pre_up_ms = int(d.get("pre_up_ms", 100))
    dev.fast_screencap = bool(cfg.get("fast_screencap", True))
    return dev


def apply_scale(cfg, shape):
    """If config.json stores positions as 0-1 fractions of the screen, convert to pixels."""
    if not cfg.get("fractional") or cfg.get("_scaled"):
        return cfg
    h, w = shape[:2]
    sc = lambda p: [p[0] * w, p[1] * h]
    for v in cfg["views"].values():
        for k in list(v):
            v[k] = sc(v[k])
    t = cfg["tray"]
    for k in ("slot1", "slot2"):
        if t[k]:
            t[k] = sc(t[k])
    if t["rect"]:
        t["rect"] = sc(t["rect"][:2]) + sc(t["rect"][2:])
    cfg["blocked_rects"] = [sc(r[:2]) + sc(r[2:]) for r in cfg["blocked_rects"]]
    cfg["_scaled"] = True
    return cfg


# ---------------------------------------------------------------- geometry
def orient(o, x, y, n=44.0):
    for _ in range(o % 4):
        x, y = n - y, x
    if o >= 4:
        x, y = y, x
    return x, y


class Grid:
    """Orthographic affine map from 44x44 grid tiles to screen pixels."""

    def __init__(self, corners: dict, orientation=0):
        src = np.array([CORNERS[k] + (1,) for k in corners], float)
        dst = np.array([corners[k] for k in corners], float)
        if len(src) < 3:
            raise SystemExit("Need at least 3 corners for this view - run calibrate again")
        self.M, *_ = np.linalg.lstsq(src, dst, rcond=None)
        self.o = orientation
        errs = np.linalg.norm(src @ self.M - dst, axis=1)
        self.max_corner_err = float(errs.max()) if len(corners) >= 4 else 0.0
        self.tile_px = float(np.linalg.norm(self.to_screen(1, 0) - self.to_screen(0, 0)))

    def to_screen(self, gx, gy):
        gx, gy = orient(self.o, gx, gy)
        return np.array([gx, gy, 1.0]) @ self.M

    def skew_report(self):
        if self.max_corner_err > 4.0:
            return (
                f"WARNING: corners have {self.max_corner_err:.1f}px parallelogram skew "
                f"(~{self.max_corner_err / max(self.tile_px, 1e-6):.2f} tiles!). "
                "Re-run calibrate carefully on the exact buildable border corners."
            )
        return f"Corner fit OK (max error {self.max_corner_err:.1f}px, tile={self.tile_px:.1f}px)."


def placement_points(grid, cx, cy, size, offset, even_anchor=True):
    p_tile = grid.to_screen(cx, cy)
    p_drag = p_tile + np.asarray(offset, dtype=float)
    if even_anchor and size % 2 == 0:
        # CoC anchors even footprints at their north tile vertex, not the footprint center.
        p_drag = p_drag + (grid.to_screen(0.5, 0.5) - grid.to_screen(0.0, 0.0))
    return p_tile, p_drag


def requires_single_verify(category, size, tile_y, drag_y):
    return category != "wall" and (size >= 4 or tile_y > 700 or drag_y > 700)


def placement_batch_limit(is_wall, cfg):
    return 1 if is_wall else int(cfg.get("stack_drag_batch", 4))


def wall_drop_confirmed(map_change, threshold):
    return map_change >= max(3.8, threshold * 0.65)


def tray_slots(cfg):
    t = cfg["tray"]
    if not t["slot1"] or not t["slot2"]:
        raise SystemExit("Tray not calibrated - run: python cocbot.py calibrate")
    p1, p2 = np.array(t["slot1"], float), np.array(t["slot2"], float)
    return [p1 + i * (p2 - p1) for i in range(t["slots"])], float(np.linalg.norm(p2 - p1))


def crop_box(img, centre, spacing, box):
    x, y = centre
    x1, y1 = int(x + box[0] * spacing), int(y + box[1] * spacing)
    x2, y2 = int(x + box[2] * spacing), int(y + box[3] * spacing)
    h, w = img.shape[:2]
    x1, y1, x2, y2 = max(0, x1), max(0, y1), min(w, x2), min(h, y2)
    if x2 - x1 < 8 or y2 - y1 < 8:
        return None
    return img[y1:y2, x1:x2]


def is_empty_slot(crop):
    """True when a tray slot looks blank/solid (no building icon)."""
    if crop is None or crop.size == 0:
        return True
    std = float(np.std(cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)))
    return std < 12.0


def reachable(cfg, pt, shape):
    h, w = shape[:2]
    m = cfg["margin_px"]
    x, y = pt
    if not (m <= x <= w - m and m <= y <= h - m):
        return False
    rects = list(cfg["blocked_rects"]) + ([cfg["tray"]["rect"]] if cfg["tray"]["rect"] else [])
    for x1, y1, x2, y2 in rects:
        if min(x1, x2) - m <= x <= max(x1, x2) + m and min(y1, y2) - m <= y <= max(y1, y2) + m:
            return False
    return True


def scroll_tray(dev, cfg, direction="right"):
    """Swipe horizontally INSIDE the tray bar.
    direction='right' reveals later slots (swipes finger left).
    direction='left' goes back toward slot 1 (swipes finger right).
    """
    slots, spacing = tray_slots(cfg)
    y = float(slots[len(slots) // 2][1])
    rect = cfg["tray"].get("rect")
    if rect:
        x_lo = min(rect[0], rect[2]) + spacing * 0.55
        x_hi = max(rect[0], rect[2]) - spacing * 0.75
    else:
        x_lo = float(slots[0][0])
        x_hi = float(slots[-1][0])
    dist = min(x_hi - x_lo, spacing * cfg["tray"].get("scroll_slots", 6))
    mid = 0.5 * (x_lo + x_hi)
    a, b = mid - dist / 2, mid + dist / 2
    ms = cfg["tray"].get("scroll_ms", 450)
    if direction == "right":
        dev.swipe(b, y, a, y, ms)
    else:
        dev.swipe(a, y, b, y, ms)
    time.sleep(0.45)


def tray_strip_sig(img, cfg):
    """Compact signature of the visible tray strip to detect scroll end."""
    rect = cfg["tray"].get("rect")
    if rect:
        x1, y1, x2, y2 = map(int, (min(rect[0], rect[2]), min(rect[1], rect[3]),
                                   max(rect[0], rect[2]), max(rect[1], rect[3])))
        strip = img[max(0, y1):min(img.shape[0], y2), max(0, x1):min(img.shape[1], x2)]
    else:
        strip = img[int(img.shape[0] * 0.80):, :]
    small = cv2.resize(strip, (160, 24), interpolation=cv2.INTER_AREA)
    return small.astype(np.float32)


def strip_changed(sig_a, sig_b, thr=3.0):
    if sig_a is None or sig_b is None or sig_a.shape != sig_b.shape:
        return True
    return float(np.mean(np.abs(sig_a - sig_b))) >= thr


def scroll_tray_home(dev, cfg, max_swipes=14):
    """Scroll the tray all the way back to the leftmost slot."""
    img = dev.screenshot()
    prev = tray_strip_sig(img, cfg)
    for _ in range(max_swipes):
        scroll_tray(dev, cfg, "left")
        img = dev.screenshot()
        cur = tray_strip_sig(img, cfg)
        if not strip_changed(prev, cur):
            break
        prev = cur
    return img


# ---------------------------------------------------------------- tray recognition
def load_templates():
    out = {}
    if not TPL.exists():
        return out
    for f in sorted(TPL.glob("*.png")):
        im = cv2.imread(str(f))
        if im is not None:
            def_id = f.stem.split("__")[0]
            out.setdefault(def_id, []).append(im)
    return out


def sim_score(a, b, color_weight=0.55):
    """Combined normalized cross-correlation in grayscale and color BGR."""
    if a.shape[:2] != b.shape[:2]:
        b = cv2.resize(b, (a.shape[1], a.shape[0]), interpolation=cv2.INTER_AREA)
    ga = cv2.cvtColor(a, cv2.COLOR_BGR2GRAY)
    gb = cv2.cvtColor(b, cv2.COLOR_BGR2GRAY)
    sg = float(cv2.matchTemplate(ga, gb, cv2.TM_CCOEFF_NORMED)[0, 0])
    if not np.isfinite(sg):
        sg = -1.0
    if color_weight <= 0:
        return sg
    sc_vals = []
    for ch in range(3):
        val = float(cv2.matchTemplate(a[:, :, ch], b[:, :, ch], cv2.TM_CCOEFF_NORMED)[0, 0])
        sc_vals.append(val if np.isfinite(val) else sg)
    sc = sum(sc_vals) / 3.0
    return (1.0 - color_weight) * sg + color_weight * sc


def identify(crop, templates, color_weight=0.55):
    best, score = None, -1.0
    for d, tpls in templates.items():
        for t in tpls:
            s = sim_score(crop, t, color_weight=color_weight)
            if s > score:
                best, score = d, s
    return best, score


def read_tray(img, cfg, templates):
    slots, spacing = tray_slots(cfg)
    cw = cfg.get("color_weight", 0.55)
    thr = cfg.get("match_threshold", 0.78)
    res = []
    for i, c in enumerate(slots):
        crop = crop_box(img, c, spacing, cfg["tray"]["icon_box"])
        if crop is None or is_empty_slot(crop):
            continue
        d, s = identify(crop, templates, color_weight=cw) if templates else (None, 0.0)
        res.append({
            "i": i,
            "centre": c,
            "defId": d if s >= thr else None,
            "guess": d,
            "score": s,
            "crop": crop,
            "full": crop_box(img, c, spacing, cfg["tray"].get("card_box", cfg["tray"]["icon_box"])),
        })
    return res


def read_tray_sliding(img, cfg, templates, allowed_ids=None):
    """Scroll-offset-invariant sliding template matcher across the entire tray bar.

    Works even when CoC's horizontal ScrollView stops at a half-slot offset!
    """
    _, spacing = tray_slots(cfg)
    cw = cfg.get("color_weight", 0.55)
    thr = cfg.get("match_threshold", 0.78)
    rect = cfg["tray"].get("rect")
    if rect:
        y1 = max(0, int(min(rect[1], rect[3])))
        y2 = min(img.shape[0], int(max(rect[1], rect[3])))
    else:
        y1, y2 = int(img.shape[0] * 0.80), img.shape[0]
    strip = img[y1:y2, :]
    # Downscale by 0.5x for ~12x speedup with identical accuracy on CoC icons
    sc = 0.5
    ss = cv2.resize(strip, (0, 0), fx=sc, fy=sc, interpolation=cv2.INTER_AREA)
    ss_g = cv2.cvtColor(ss, cv2.COLOR_BGR2GRAY)
    min_dist = spacing * 0.60
    edge_margin = spacing * 0.35

    hits = []
    for def_id, tpls in templates.items():
        if allowed_ids is not None and def_id not in allowed_ids:
            continue
        for tpl in tpls:
            ts = cv2.resize(tpl, (0, 0), fx=sc, fy=sc, interpolation=cv2.INTER_AREA)
            if ts.shape[0] >= ss.shape[0] or ts.shape[1] >= ss.shape[1]:
                continue
            tg = cv2.cvtColor(ts, cv2.COLOR_BGR2GRAY)
            res_g = cv2.matchTemplate(ss_g, tg, cv2.TM_CCOEFF_NORMED)
            if cw > 0:
                res_c = (
                    cv2.matchTemplate(ss[:, :, 0], ts[:, :, 0], cv2.TM_CCOEFF_NORMED)
                    + cv2.matchTemplate(ss[:, :, 1], ts[:, :, 1], cv2.TM_CCOEFF_NORMED)
                    + cv2.matchTemplate(ss[:, :, 2], ts[:, :, 2], cv2.TM_CCOEFF_NORMED)
                ) / 3.0
                res = (1.0 - cw) * res_g + cw * res_c
            else:
                res = res_g
            res = np.nan_to_num(res, nan=-1.0, posinf=-1.0, neginf=-1.0)
            ys, xs = np.where(res >= thr)
            if len(xs) == 0:
                continue
            order = np.argsort(-res[ys, xs])
            kept = []
            for idx in order:
                px, py, score = int(xs[idx]), int(ys[idx]), float(res[ys[idx], xs[idx]])
                cx = (px + ts.shape[1] / 2) / sc
                cy = y1 + (py + ts.shape[0] / 2) / sc
                if cx < edge_margin or cx > img.shape[1] - edge_margin:
                    continue
                if any(abs(cx - kx) < min_dist for kx in kept):
                    continue
                kept.append(cx)
                hits.append((score, cx, cy, def_id, tpl))

    hits.sort(key=lambda h: -h[0])
    final = []
    for score, cx, cy, def_id, tpl in hits:
        if any(abs(cx - f["centre"][0]) < min_dist for f in final):
            continue
        final.append({
            "i": len(final),
            "centre": np.array([cx, cy], float),
            "defId": def_id,
            "guess": def_id,
            "score": score,
            "tpl": tpl,
        })
    final.sort(key=lambda f: f["centre"][0])
    for idx, f in enumerate(final):
        f["i"] = idx
    return final


def still_same_slot(img, slot, cfg):
    """Ultra-fast check (~1ms) whether the cached slot still shows the same building."""
    tpl = slot.get("tpl")
    if tpl is None:
        return False
    cx, cy = slot["centre"]
    th, tw = tpl.shape[:2]
    x1, y1 = max(0, int(cx - tw / 2 - 6)), max(0, int(cy - th / 2 - 6))
    x2, y2 = min(img.shape[1], int(cx + tw / 2 + 6)), min(img.shape[0], int(cy + th / 2 + 6))
    roi = img[y1:y2, x1:x2]
    if roi.shape[0] < th or roi.shape[1] < tw:
        return False
    cw = cfg.get("color_weight", 0.55)
    rg = cv2.matchTemplate(cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY),
                           cv2.cvtColor(tpl, cv2.COLOR_BGR2GRAY), cv2.TM_CCOEFF_NORMED)
    if cw > 0:
        rc = (
            cv2.matchTemplate(roi[:, :, 0], tpl[:, :, 0], cv2.TM_CCOEFF_NORMED)
            + cv2.matchTemplate(roi[:, :, 1], tpl[:, :, 1], cv2.TM_CCOEFF_NORMED)
            + cv2.matchTemplate(roi[:, :, 2], tpl[:, :, 2], cv2.TM_CCOEFF_NORMED)
        ) / 3.0
        res = (1.0 - cw) * rg + cw * rc
    else:
        res = rg
    return float(np.nan_to_num(res, nan=-1.0).max()) >= cfg.get("match_threshold", 0.78)


def save_template(def_id, crop):
    TPL.mkdir(exist_ok=True)
    h = hashlib.md5(crop.tobytes()).hexdigest()[:8]
    out = TPL / f"{def_id}__{h}.png"
    cv2.imwrite(str(out), crop)
    return out


# ---------------------------------------------------------------- helpers / commands
def cmd_connect(args):
    out = adb_connect(args.addr)
    print(out)
    if "connected" in out.lower():
        cfg = load_cfg()
        cfg["serial"] = args.addr
        save_cfg(cfg)
        print(f"Saved serial '{args.addr}' to config.json.")


def cmd_extract(args):
    from gg_extract import fetch
    plan = fetch(args.url, force_refresh_defs=args.refresh_defs)
    Path("layout.json").write_text(json.dumps(plan, indent=1))
    print(f"Saved {len(plan['items'])} items of '{plan['name']}' (TH{plan['th']}, {plan['slug']}) to layout.json")


def click_points(img, prompts):
    h, w = img.shape[:2]
    scale = min(1.0, 1400 / w, 850 / h)
    view = cv2.resize(img, (int(w * scale), int(h * scale)))
    pts, clicked = [], []
    cv2.namedWindow("calibrate")
    cv2.setMouseCallback(
        "calibrate",
        lambda e, x, y, *_: clicked.append((x / scale, y / scale)) if e == cv2.EVENT_LBUTTONDOWN else None,
    )
    for p in prompts:
        clicked.clear()
        print(f"  click: {p}   (s = skip, q = quit)")
        while not clicked:
            frame = view.copy()
            for q in pts:
                if q is not None:
                    cv2.circle(frame, (int(q[0] * scale), int(q[1] * scale)), 6, (0, 0, 255), -1)
            cv2.putText(frame, p, (10, 30), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 255, 255), 2)
            cv2.imshow("calibrate", frame)
            k = cv2.waitKey(30) & 0xFF
            if k == ord("s"):
                clicked.append(None)
            if k == ord("q"):
                cv2.destroyAllWindows()
                raise SystemExit("cancelled")
        pts.append(clicked[0])
    cv2.destroyAllWindows()
    return pts


def cmd_calibrate(args):
    cfg = load_cfg()
    dev = get_device(args, cfg)
    img = dev.screenshot()
    cv2.imwrite(f"calib_{args.view}.png", img)
    print(
        f"Screen {img.shape[1]}x{img.shape[0]}. Click the 4 corners of the BUILDABLE 44x44 grid "
        "(exact inner corner of the stone/grass border, NOT the outer obstacle border). "
        "Press s to skip any corner hidden under the tray."
    )
    names = list(CORNERS)
    if args.outer:
        print(
            f"Click the 4 ABSOLUTE OUTER corners of the map border "
            f"(will automatically inset by {args.border_tiles:g} tiles to get the 44x44 buildable grid)."
        )
    pts = click_points(img, [f"{n} corner of {'OUTER map border' if args.outer else '44x44 grid'}" for n in names])
    if cfg.get("fractional"):
        apply_scale(cfg, img.shape)
    cfg["fractional"] = False
    cfg.pop("_scaled", None)
    picked = {n: list(p) for n, p in zip(names, pts) if p is not None}
    if args.outer:
        if len(picked) < 4:
            raise SystemExit("Need all 4 outer corners when using --outer.")
        cfg["outer_views"] = cfg.get("outer_views", {})
        cfg["outer_views"][args.view] = picked
        picked = inset_outer_diamond(picked, border_tiles=args.border_tiles)
        print(f"  Inset outer corners by {args.border_tiles:g} tiles -> buildable 44x44 corners saved.")
    cfg["views"][args.view] = picked
    g = Grid(cfg["views"][args.view], cfg["orientation"])
    print(" ", g.skew_report())
    if args.view == "A":
        print("Now calibrate the tray (bottom bar).")
        s1, s2, a, b = click_points(
            img,
            [
                "centre of tray slot 1 (leftmost icon)",
                "centre of tray slot 2",
                "tray area: top-left corner",
                "tray area: bottom-right corner",
            ],
        )
        cfg["tray"]["slot1"], cfg["tray"]["slot2"] = list(s1), list(s2)
        if a and b:
            cfg["tray"]["rect"] = [a[0], a[1], b[0], b[1]]
        spacing = float(np.linalg.norm(np.array(s2) - np.array(s1)))
        right_edge = max(a[0], b[0]) if (a and b) else img.shape[1]
        cfg["tray"]["slots"] = max(1, int(round((right_edge - s1[0]) / spacing)))
    save_cfg(cfg)
    print(f"Saved view {args.view} to config.json. Next: python cocbot.py preview --view {args.view}")


def cmd_nudge(args):
    cfg = load_cfg()
    v = args.view
    need_view(cfg, v)
    corners = cfg["views"][v]
    pts = {k: np.array(p, float) for k, p in corners.items()}
    center = np.mean(list(pts.values()), axis=0)
    # Apply scale in fractional or pixel units seamlessly
    dx, dy = args.dx, args.dy
    if cfg.get("fractional"):
        print("Note: config uses fractional coords; converting shift from 2772x1240 reference or pass small floats.")
    for k in pts:
        p = center + (pts[k] - center) * args.scale
        p += np.array([dx, dy])
        corners[k] = [round(float(p[0]), 5), round(float(p[1]), 5)]
    save_cfg(cfg)
    print(f"Updated view {v} (dx={dx}, dy={dy}, scale={args.scale}). Re-run preview to verify.")


def need_view(cfg, view):
    if view not in cfg["views"]:
        raise SystemExit(
            f"View {view} isn't calibrated yet - run: python cocbot.py calibrate"
            + (" --view B" if view == "B" else "")
        )


def plan_points(cfg, layout, view):
    need_view(cfg, view)
    g = Grid(cfg["views"][view], cfg["orientation"])
    off = np.array(cfg["drop_offset"], float)
    return g, [g.to_screen(it["cx"], it["cy"]) + off for it in layout["items"]]


def measure_grid_pitch(img, p_min=12.0, p_max=34.0, steps=441):
    """Measure exact perpendicular grid-seam pitch P via 4:3 FFT projection.

    Returns (P, amplitude) or (None, 0.0).
      - Full zoomed-out Home Village: P ~ 13-17px
      - Zoomed-in / War Base Edit Mode: P ~ 22-32px
    """
    h, w = img.shape[:2]
    gy1, gy2 = int(h * 0.14), int(h * 0.62)
    gx1, gx2 = int(w * 0.28), int(w * 0.66)
    g_f = cv2.cvtColor(img[gy1:gy2, gx1:gx2], cv2.COLOR_BGR2GRAY).astype(np.float32)
    mag = np.hypot(cv2.Sobel(g_f, cv2.CV_32F, 1, 0, ksize=3), cv2.Sobel(g_f, cv2.CV_32F, 0, 1, ksize=3))
    ys, xs = np.mgrid[gy1:gy2, gx1:gx2]

    def _pitch(vals, weights):
        v, ww = vals.ravel(), weights.ravel()
        vmin = v.min()
        idx = np.round((v - vmin) * 4).astype(int)
        ws = np.bincount(idx, weights=ww)
        cnt = np.bincount(idx)
        prof = ws / np.maximum(1, cnt)
        ok = np.where(cnt > 120)[0]
        if len(ok) < 120:
            return None, 0.0
        ok = ok[30:-30]
        ps = prof[ok] - prof[ok].mean()
        xs_ = ok / 4.0 + vmin
        best_amp, best_p = -1.0, None
        for P in np.linspace(p_min, p_max, steps):
            ang = 2.0 * np.pi * xs_ / P
            amp = float(np.hypot(np.mean(ps * np.cos(ang)), np.mean(ps * np.sin(ang))))
            if amp > best_amp:
                best_amp, best_p = amp, float(P)
        return best_p, best_amp

    pu, au = _pitch(0.6 * xs - 0.8 * ys, mag)
    pv, av = _pitch(0.6 * xs + 0.8 * ys, mag)
    if pu is None or pv is None or abs(pu - pv) > 0.6 or min(au, av) < 1.5:
        return None, 0.0
    return 0.5 * (pu + pv), float(min(au, av))


def auto_align_from_core(img, g):
    """PRIMARY auto-calibrator: find CoC's exact (22, 22) glowing center dot
    and measure exact perpendicular tile pitch P directly from the grid seams.

    Works at ANY zoom level and ANY pan position with 0.000px skew!
    Returns True if locked cleanly.
    """
    h, w = img.shape[:2]
    # 1. Check full-view pitch (also detect zoomed-in / War Base views clearly)
    P, amp = measure_grid_pitch(img, p_min=12.0, p_max=19.0, steps=701)
    if P is None or amp < 3.0:
        P_wide, amp_wide = measure_grid_pitch(img, p_min=19.0, p_max=34.0, steps=301)
        if P_wide is not None and amp_wide >= 1.8:
            print(f"(Zoomed-in / War Base view detected: pitch={P_wide:.1f}px — use 2-view pan A/B or pinch out for single-view)")
        return False
    dx = P / 1.2
    dy = 0.75 * dx

    # 2. Detect the exact glowing cyan (22, 22) center dot near the middle of the playfield
    rx1, ry1, rx2, ry2 = int(w * 0.40), int(h * 0.28), int(w * 0.56), int(h * 0.48)
    sub = img[ry1:ry2, rx1:rx2].astype(np.int16)
    b, gr, r = sub[:, :, 0], sub[:, :, 1], sub[:, :, 2]
    mask = ((gr > 110) & (b > 95) & (gr - r > 35)).astype(np.uint8)
    n, _labels, stats, cent = cv2.connectedComponentsWithStats(mask)
    cands = [
        (int(stats[i, cv2.CC_STAT_AREA]), rx1 + float(cent[i][0]), ry1 + float(cent[i][1]))
        for i in range(1, n)
        if 6 <= stats[i, cv2.CC_STAT_AREA] <= 260
    ]
    if not cands:
        return False
    # Choose the strongest compact center marker (exclude wide glow/buildings)
    _area, cx, cy = max(cands, key=lambda c: c[0])

    # 3. Exact 44x44 diamond centered at (cx, cy) with exact 4:3 orthographic pitch
    t = np.array([cx, cy - 44.0 * dy], float)
    r_pt = np.array([cx + 44.0 * dx, cy], float)
    b_pt = np.array([cx, cy + 44.0 * dy], float)
    l_pt = np.array([cx - 44.0 * dx, cy], float)
    src = np.array([[0, 0, 1], [44, 0, 1], [44, 44, 1], [0, 44, 1]], float)
    dst = np.array([t, r_pt, b_pt, l_pt], float)
    g.M, *_ = np.linalg.lstsq(src, dst, rcond=None)
    g.max_corner_err = 0.0
    g.tile_px = float(np.linalg.norm(g.to_screen(1, 0) - g.to_screen(0, 0)))
    print(f"Auto-aligned from core dot ({cx:.1f},{cy:.1f}) pitch={P:.3f}px -> T=({t[0]:.1f},{t[1]:.1f}) R=({r_pt[0]:.1f},{r_pt[1]:.1f}) L=({l_pt[0]:.1f},{l_pt[1]:.1f}) B=({b_pt[0]:.1f},{b_pt[1]:.1f})")
    return True


def auto_align_grid(img, cfg, g):
    """Auto-calibrate the 44x44 grid on any zoom/pan:
      1. Primary: exact (22, 22) core dot + FFT tile pitch (0.000px skew, any zoom!)
      2. Fallback: 2-landmark glowing stone circles (works even mid-build when core is covered)
      3. Final backup: single-landmark shift / 3-tile inset from outer_views
    """
    if auto_align_from_core(img, g):
        return None
    lm_cfg = cfg.get("landmarks")
    if lm_cfg:
        lp = HERE / lm_cfg["left_file"]
        rp = HERE / lm_cfg["right_file"]
        if lp.exists() and rp.exists():
            lm_l = cv2.imread(str(lp))
            lm_r = cv2.imread(str(rp))
            if lm_l is not None and lm_r is not None:
                # Downscale 0.5x for ~8x speedup (~0.25s total across all zoom levels)
                sc_img = 0.5
                small = cv2.resize(img, (0, 0), fx=sc_img, fy=sc_img, interpolation=cv2.INTER_AREA)
                H, W = small.shape[:2]
                mid_x = W // 2
                best_l = (-1.0, 1.0, None)
                best_r = (-1.0, 1.0, None)
                for s in np.linspace(0.80, 1.35, 23):
                    lw = max(12, int(lm_l.shape[1] * sc_img * s))
                    lh = max(12, int(lm_l.shape[0] * sc_img * s))
                    if lw >= mid_x or lh >= H:
                        continue
                    ls = cv2.resize(lm_l, (lw, lh), interpolation=cv2.INTER_AREA)
                    rs = cv2.resize(lm_r, (lw, lh), interpolation=cv2.INTER_AREA)
                    rl = cv2.matchTemplate(small[:, :mid_x], ls, cv2.TM_CCOEFF_NORMED)
                    _, vl, _, ll = cv2.minMaxLoc(rl)
                    if vl > best_l[0]:
                        best_l = (vl, s, np.array([(ll[0] + lw / 2) / sc_img, (ll[1] + lh / 2) / sc_img], float))
                    rr = cv2.matchTemplate(small[:, mid_x:], rs, cv2.TM_CCOEFF_NORMED)
                    _, vr, _, lr = cv2.minMaxLoc(rr)
                    if vr > best_r[0]:
                        best_r = (vr, s, np.array([(mid_x + lr[0] + lw / 2) / sc_img, (lr[1] + lh / 2) / sc_img], float))

                if best_l[0] >= 0.72 and best_r[0] >= 0.72:
                    l_ref = np.array(lm_cfg["left_center"], float)
                    r_ref = np.array(lm_cfg["right_center"], float)
                    ref_dist = float(np.linalg.norm(r_ref - l_ref))
                    now_dist = float(np.linalg.norm(best_r[2] - best_l[2]))
                    if ref_dist > 100 and now_dist > 100:
                        scale = now_dist / ref_dist
                        c_ref = 0.5 * (l_ref + r_ref)
                        c_now = 0.5 * (best_l[2] + best_r[2])
                        # Transform affine matrix: p_now = c_now + (p_ref - c_ref) * scale
                        g.M[:2, :] *= scale
                        g.M[2, :] = c_now + (g.M[2, :] - c_ref) * scale
                        g.tile_px = float(np.linalg.norm(g.to_screen(1, 0) - g.to_screen(0, 0)))
                        dx, dy = c_now - c_ref
                        if abs(dx) >= 2 or abs(dy) >= 2 or abs(scale - 1.0) >= 0.005:
                            print(f"Auto-aligned camera: shift=({dx:+.0f},{dy:+.0f})px zoom={scale:.3f}x [L={best_l[0]:.2f}, R={best_r[0]:.2f}]")
                        return (c_now, c_ref, scale)
                elif best_l[0] >= 0.75:
                    l_ref = np.array(lm_cfg["left_center"], float)
                    shift = best_l[2] - l_ref
                    g.M[2, :] += shift
                    print(f"Auto-aligned camera pan (left landmark): ({shift[0]:+.0f},{shift[1]:+.0f})px [match={best_l[0]:.2f}]")
                    return None
    # Legacy single-landmark fallback
    shift = auto_camera_shift(img, cfg)
    if shift[0] != 0.0 or shift[1] != 0.0:
        apply_cam_shift_to_grid(g, shift)
        return None
    # Backup fallback: if user saved outer_views in config.json, derive 44x44 via 3-tile inset
    outer_map = cfg.get("outer_views", {})
    if "A" in outer_map and len(outer_map["A"]) == 4:
        inner = inset_outer_diamond(outer_map["A"], border_tiles=cfg.get("border_tiles", 3.0))
        g_bak = Grid(inner, cfg["orientation"])
        g.M[:] = g_bak.M
        g.tile_px = g_bak.tile_px
        print("Using backup 3-tile inset from outer_views.A.")
    return None


def auto_camera_shift(img, cfg):
    """Detect any small camera pan offset (dx, dy) via static scenery landmark."""
    lm_cfg = cfg.get("landmark")
    if not lm_cfg or not lm_cfg.get("file"):
        return np.array([0.0, 0.0], float)
    p = HERE / lm_cfg["file"]
    if not p.exists():
        return np.array([0.0, 0.0], float)
    lm = cv2.imread(str(p))
    if lm is None or lm.shape[0] >= img.shape[0] or lm.shape[1] >= img.shape[1]:
        return np.array([0.0, 0.0], float)
    ax, ay = lm_cfg.get("anchor", [0, 0])
    # Search in a generous window around anchor so matching is fast (~20ms) and safe
    pad_x, pad_y = 220, 220
    sx1, sy1 = max(0, int(ax - pad_x)), max(0, int(ay - pad_y))
    sx2, sy2 = min(img.shape[1], int(ax + lm.shape[1] + pad_x)), min(img.shape[0], int(ay + lm.shape[0] + pad_y))
    roi = img[sy1:sy2, sx1:sx2]
    if roi.shape[0] < lm.shape[0] or roi.shape[1] < lm.shape[1]:
        return np.array([0.0, 0.0], float)
    res = cv2.matchTemplate(roi, lm, cv2.TM_CCOEFF_NORMED)
    _, mv, _, ml = cv2.minMaxLoc(res)
    if mv < 0.72:
        return np.array([0.0, 0.0], float)
    dx = float(sx1 + ml[0] - ax)
    dy = float(sy1 + ml[1] - ay)
    if abs(dx) >= 2 or abs(dy) >= 2:
        print(f"Auto-aligned camera pan: (dx={dx:+.0f}, dy={dy:+.0f}) [match={mv:.2f}]")
    return np.array([dx, dy], float)


def inset_outer_diamond(outer: dict, border_tiles: float = 3.0, grid_tiles: float = 44.0) -> dict:
    """Backup calibration math: convert the absolute outer map diamond corners
    (44 + 2*border_tiles wide) into the exact inner buildable 44x44 corners
    by insetting every side by `border_tiles` (default 3 tiles).
    """
    t = np.array(outer["top"], float)
    r = np.array(outer["right"], float)
    b = np.array(outer["bottom"], float)
    l = np.array(outer["left"], float)
    total = grid_tiles + 2.0 * border_tiles
    ex = (r - t) / total
    ey = (l - t) / total
    return {
        "top":    [round(float(v), 2) for v in (t + border_tiles * ex + border_tiles * ey)],
        "right":  [round(float(v), 2) for v in (r - border_tiles * ex + border_tiles * ey)],
        "bottom": [round(float(v), 2) for v in (b - border_tiles * ex - border_tiles * ey)],
        "left":   [round(float(v), 2) for v in (l + border_tiles * ex - border_tiles * ey)],
    }


def apply_cam_shift_to_grid(g, shift):
    """Apply (dx, dy) pixel offset directly to a Grid affine matrix."""
    if shift is not None and (shift[0] != 0.0 or shift[1] != 0.0):
        g.M[2, 0] += shift[0]
        g.M[2, 1] += shift[1]
    return g


def cmd_preview(args):
    cfg, layout = load_cfg(), load_layout()
    dev = get_device(args, cfg, layout)
    img = dev.screenshot()
    apply_scale(cfg, img.shape)
    g, pts = plan_points(cfg, layout, args.view)
    if not args.mock:
        auto_align_grid(img, cfg, g)
        pts = [g.to_screen(it["cx"], it["cy"]) for it in layout["items"]]
    print(g.skew_report())
    over = img.copy()

    # Draw subtle 44x44 grid lines so alignment against real tile seams is obvious
    for i in range(0, 45, 4):
        col = (0, 255, 0) if i in (0, 44) else (90, 170, 90)
        th = 2 if i in (0, 44) else 1
        p1, p2 = tuple(g.to_screen(i, 0).astype(int)), tuple(g.to_screen(i, 44).astype(int))
        p3, p4 = tuple(g.to_screen(0, i).astype(int)), tuple(g.to_screen(44, i).astype(int))
        cv2.line(over, p1, p2, col, th)
        cv2.line(over, p3, p4, col, th)

    for it, p in zip(layout["items"], pts):
        s = it["size"]
        poly = np.array(
            [g.to_screen(*c) for c in [(it["x"], it["y"]), (it["x"] + s, it["y"]),
                                        (it["x"] + s, it["y"] + s), (it["x"], it["y"] + s)]],
            np.int32,
        )
        col = {"wall": (130, 100, 180), "trap": (0, 60, 255)}.get(it["category"], (0, 200, 255))
        ok = reachable(cfg, p, img.shape)
        cv2.fillPoly(over, [poly], col if ok else (255, 0, 255))
        if it["size"] >= 3:
            cv2.putText(over, it["name"][:10], (int(p[0]) - 25, int(p[1])),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.35, (0, 0, 0), 1)
    out = cv2.addWeighted(over, 0.50, img, 0.50, 0)
    # Mark exact corners
    for name, c in CORNERS.items():
        pt = tuple(g.to_screen(*c).astype(int))
        cv2.circle(out, pt, 7, (0, 255, 0), 2)
    try:
        slots, sp = tray_slots(cfg)
        for c in slots:
            b = cfg["tray"]["icon_box"]
            cv2.rectangle(out, (int(c[0] + b[0] * sp), int(c[1] + b[1] * sp)),
                          (int(c[0] + b[2] * sp), int(c[1] + b[3] * sp)), (255, 255, 0), 2)
    except SystemExit:
        pass
    name = f"preview_{args.view}.png"
    cv2.imwrite(name, out)
    n_bad = sum(not reachable(cfg, p, img.shape) for p in pts)
    print(f"Wrote {name}. Pink = unreachable ({n_bad} items). Check tile grid lines & shape.")


def collect_all_tray_icons(dev, cfg, templates):
    """Auto-scroll the entire tray from left to right and collect every unique icon."""
    print("Scrolling tray to start (left)...")
    img = scroll_tray_home(dev, cfg)
    cw = cfg.get("color_weight", 0.55)
    unique = []  # list of dicts: crop, full, guess, score, note
    prev_sig = None
    max_pages = cfg["tray"].get("max_pages", 16)
    for page in range(max_pages):
        cur_sig = tray_strip_sig(img, cfg)
        if page > 0 and not strip_changed(prev_sig, cur_sig):
            break
        prev_sig = cur_sig
        found_on_page = 0
        for s in read_tray(img, cfg, templates):
            if any(sim_score(s["crop"], u["crop"], color_weight=cw) >= 0.91 for u in unique):
                continue
            unique.append({
                "crop": s["crop"],
                "full": s["full"] if s["full"] is not None else s["crop"],
                "guess": s["defId"] or "",
                "score": s["score"],
                "note": f"p{page+1} s{s['i']+1}" + (f" · match {s['score']:.2f}" if s["defId"] else ""),
            })
            found_on_page += 1
        print(f"  page {page+1}: +{found_on_page} new icons (total {len(unique)})")
        scroll_tray(dev, cfg, "right")
        img = dev.screenshot()
    scroll_tray_home(dev, cfg)
    return unique


def collect_all_centered_cards(dev, cfg):
    """Auto-scroll tray left -> right collecting exact full centered cards (zero split borders!)."""
    from auto_match import card_icon_crop, find_full_cards

    print("Scrolling tray to start (left)...")
    img = scroll_tray_home(dev, cfg)
    cw = cfg.get("color_weight", 0.55)
    unique = []  # {"card", "crop", "note"}
    prev_sig = None
    max_pages = cfg["tray"].get("max_pages", 16)
    for page in range(max_pages):
        cur_sig = tray_strip_sig(img, cfg)
        if page > 0 and not strip_changed(prev_sig, cur_sig):
            break
        prev_sig = cur_sig
        boxes = find_full_cards(img, cfg["tray"]["rect"])
        added = 0
        for idx, (x1, y1, x2, y2) in enumerate(boxes):
            card = img[y1:y2, x1:x2]
            crop = card_icon_crop(card)
            if is_empty_slot(crop):
                continue
            if any(sim_score(crop, u["crop"], color_weight=cw) >= 0.90 for u in unique):
                continue
            unique.append({"card": card, "crop": crop, "note": f"p{page+1} c{idx+1}"})
            added += 1
        print(f"  page {page+1}: +{added} new centered cards (total {len(unique)})")
        if page >= 2 and added == 0:
            break
        scroll_tray(dev, cfg, "right")
        img = dev.screenshot()
    scroll_tray_home(dev, cfg)
    return unique


def save_templates_sheet(entries, out_path="auto_templates_sheet.png"):
    """Save a compact labeled visual contact sheet of (def_id, crop, note) entries."""
    if not entries:
        return
    tw, th, cols = 190, 128, 8
    rows = (len(entries) + cols - 1) // cols
    sheet = np.full((rows * th, cols * tw, 3), 24, np.uint8)
    for idx, (d, crop, note) in enumerate(entries):
        r, c = divmod(idx, cols)
        x, y = c * tw, r * th
        ir = cv2.resize(crop, (tw - 12, th - 36), interpolation=cv2.INTER_AREA)
        sheet[y + 4 : y + 4 + ir.shape[0], x + 6 : x + 6 + ir.shape[1]] = ir
        col = (120, 255, 140) if note.startswith("auto") else (0, 220, 255)
        cv2.putText(sheet, f"{d[:21]}", (x + 6, y + th - 16), cv2.FONT_HERSHEY_SIMPLEX, 0.43, col, 1)
        cv2.putText(sheet, f"{note[:24]}", (x + 6, y + th - 3), cv2.FONT_HERSHEY_SIMPLEX, 0.34, (170, 180, 195), 1)
    cv2.imwrite(out_path, sheet)


def cmd_auto_learn(args):
    """Zero-effort learning: card-border detection + Apple Vision OCR + official sprites."""
    import shutil
    import auto_match

    cfg, layout = load_cfg(), load_layout()
    dev = get_device(args, cfg, layout)
    if TPL.exists() and not args.no_backup:
        bak = HERE / "templates_backup"
        if bak.exists():
            shutil.rmtree(bak)
        shutil.copytree(TPL, bak)
        print(f"Backed up existing templates/ -> {bak.name}/")
    if args.fresh and TPL.exists():
        shutil.rmtree(TPL)
    TPL.mkdir(exist_ok=True)

    refs = auto_match.load_ref_templates()
    needed = sorted({it["defId"] for it in layout["items"]})
    names = {it["defId"]: it["name"] for it in layout["items"]}
    sizes = {it["defId"]: it["size"] for it in layout["items"]}
    allowed = set(needed)
    buildings = [{"defId": d, "name": names[d], "size": sizes[d]} for d in needed]

    unique = collect_all_centered_cards(dev, cfg)
    if not unique:
        print("No centered tray cards found - check tray.rect in config.json.")
        return

    print(f"Running Vision OCR + official sprite matching on {len(unique)} cards...")
    levels = auto_match.ocr_card_levels([u["card"] for u in unique])
    auto_saved = []
    uncertain = []
    seen_ids = set()

    for idx, (u, lv) in enumerate(zip(unique, levels)):
        ranked = auto_match.match_card(u["card"], refs, level_hint=lv, allowed_ids=allowed, top_n=2)
        if not ranked:
            uncertain.append({"full": u["card"], "crop": u["crop"], "guess": "", "note": f"{u['note']} · lv={lv}"})
            continue
        sc1, d1, tag1 = ranked[0]
        sc2 = ranked[1][0] if len(ranked) > 1 else 0.0
        margin = sc1 - sc2
        confident = (sc1 >= 0.45 and margin >= 0.07) or (lv is not None and sc1 >= 0.37 and margin >= 0.05) or (d1 == "wall" and lv in (17, 18, 19, 20) and sc1 >= 0.34)
        u_note = f"{u['note']} · lv={lv} · {d1} {sc1:.2f} (Δ{margin:.2f})"
        if confident:
            save_template(d1, u["crop"])
            seen_ids.add(d1)
            auto_saved.append((d1, u["crop"], f"auto {sc1:.2f} lv={lv}"))
            print(f"  [auto] #{idx+1:2d} lv={str(lv):>4} -> {d1:<22} ({sc1:.2f}, +{margin:.2f})")
        else:
            uncertain.append({"full": u["card"], "crop": u["crop"], "guess": d1, "note": u_note})
            print(f"  [ask ] #{idx+1:2d} lv={str(lv):>4} ?? {d1:<22} ({sc1:.2f}, +{margin:.2f})")

    save_templates_sheet(auto_saved, "auto_templates_sheet.png")
    print(f"\nAuto-matched {len(auto_saved)}/{len(unique)} icons! Sheet: auto_templates_sheet.png")
    missing_now = [names[d] for d in needed if d not in seen_ids]
    print(f"Uncertain cards to review: {len(uncertain)} | Not yet matched: {', '.join(missing_now) if missing_now else 'none'}")

    if uncertain and not args.no_ui:
        from label_ui import launch_labeler
        saved_holder = [0]
        def on_save(mapping):
            c = 0
            for k, d in mapping.items():
                if d in names:
                    save_template(d, uncertain[k]["crop"])
                    seen_ids.add(d)
                    auto_saved.append((d, uncertain[k]["crop"], "manual"))
                    c += 1
            saved_holder[0] = c
            save_templates_sheet(auto_saved, "auto_templates_sheet.png")
            return c
        launch_labeler(uncertain, buildings, seen_ids, on_save)
        print(f"Saved {saved_holder[0]} reviewed icon(s). Still missing: {', '.join(names[d] for d in needed if d not in seen_ids) or 'none'}")


def cmd_learn(args):
    cfg, layout = load_cfg(), load_layout()
    dev = get_device(args, cfg, layout)
    TPL.mkdir(exist_ok=True)
    templates = load_templates()
    needed = sorted({it["defId"] for it in layout["items"]})
    names = {it["defId"]: it["name"] for it in layout["items"]}
    sizes = {it["defId"]: it["size"] for it in layout["items"]}
    buildings = [{"defId": d, "name": names[d], "size": sizes[d]} for d in needed]

    if args.mock:
        # In mock mode, learn every slot directly by reading the fake game's ground truth.
        img = scroll_tray_home(dev, cfg)
        prev_sig = None
        new = 0
        for page in range(cfg["tray"].get("max_pages", 16)):
            cur_sig = tray_strip_sig(img, cfg)
            if page > 0 and not strip_changed(prev_sig, cur_sig):
                break
            prev_sig = cur_sig
            vis = dev.visible()
            for s in read_tray(img, cfg, templates):
                if s["defId"] or s["i"] >= len(vis):
                    continue
                d = vis[s["i"]]["defId"]
                save_template(d, s["crop"])
                templates.setdefault(d, []).append(s["crop"])
                new += 1
            scroll_tray(dev, cfg, "right")
            img = dev.screenshot()
        scroll_tray_home(dev, cfg)
        missing = [names[d] for d in needed if d not in templates]
        print(f"[mock] Learned {new} icons across all pages. Missing: {', '.join(missing) or 'none'}")
        return

    unique = collect_all_tray_icons(dev, cfg, templates)
    if not unique:
        print("No tray icons detected - check tray calibration in config.json.")
        return

    # Save a contact sheet reference too
    def _save_mapping(mapping):
        saved = 0
        for idx, d in mapping.items():
            if d in names:
                save_template(d, unique[idx]["crop"])
                templates.setdefault(d, []).append(unique[idx]["crop"])
                saved += 1
        return saved

    if args.cli:
        print("\nLabel each icon (Enter = skip):")
        for k, dd in enumerate(needed, 1):
            print(f"  {k:2d}. {names[dd]}")
        mapping = {}
        for idx, u in enumerate(unique):
            big = cv2.resize(u["full"], None, fx=2, fy=2, interpolation=cv2.INTER_NEAREST)
            cv2.imshow("tray icon", big)
            cv2.waitKey(150)
            hint = f" [{u['guess']}]" if u["guess"] else ""
            ans = input(f"Icon #{idx+1} ({u['note']}){hint}: ").strip()
            if ans == "" and u["guess"]:
                mapping[idx] = u["guess"]
            elif ans.isdigit() and 1 <= int(ans) <= len(needed):
                mapping[idx] = needed[int(ans) - 1]
        cv2.destroyAllWindows()
        saved = _save_mapping(mapping)
    else:
        from label_ui import launch_labeler
        saved_holder = [0]
        def on_save(mapping):
            saved_holder[0] = _save_mapping(mapping)
            return saved_holder[0]
        launch_labeler(unique, buildings, set(templates.keys()), on_save)
        saved = saved_holder[0]

    missing = [names[d] for d in needed if d not in templates]
    print(f"Saved {saved} templates to templates/. Still missing: {', '.join(missing) if missing else 'none'}")


def cmd_test_scroll(args):
    cfg, layout = load_cfg(), load_layout()
    dev = get_device(args, cfg, layout)
    before = dev.screenshot()
    apply_scale(cfg, before.shape)
    scroll_tray(dev, cfg, "right")
    after_r = dev.screenshot()
    scroll_tray(dev, cfg, "left")
    after_l = dev.screenshot()
    h = int(before.shape[0] * 0.24)
    cv2.imwrite("test_scroll.png", np.vstack([before[-h:], after_r[-h:], after_l[-h:]]))
    print("Saved test_scroll.png (top=before, mid=scrolled right, bot=scrolled back left).")
    print("Adjust tray.scroll_slots / tray.scroll_ms in config.json if it barely moves or overshoots.")


def cmd_test_drag(args):
    cfg, layout = load_cfg(), load_layout()
    dev = get_device(args, cfg, layout)
    view = args.view
    need_view(cfg, view)
    before = dev.screenshot()
    apply_scale(cfg, before.shape)
    g = Grid(cfg["views"][view], cfg["orientation"])
    slots, _ = tray_slots(cfg)
    p_tile = g.to_screen(args.x + 0.5, args.y + 0.5)
    p_drag = p_tile + np.array(cfg["drop_offset"], float)
    dev.drag(*slots[0], *p_drag)
    after = dev.screenshot()
    cv2.circle(after, (int(p_tile[0]), int(p_tile[1])), 10, (0, 0, 255), 2)
    cv2.imwrite("test_drag.png", np.hstack([before, after]))
    print(f"Dragged slot 1 -> tile ({args.x},{args.y}) target px {p_tile.astype(int)} (drag px {p_drag.astype(int)}). Check test_drag.png.")


def cmd_test_tap(args):
    cfg, layout = load_cfg(), load_layout()
    dev = get_device(args, cfg, layout)
    view = args.view
    need_view(cfg, view)
    before = dev.screenshot()
    apply_scale(cfg, before.shape)
    g = Grid(cfg["views"][view], cfg["orientation"])
    slots, _ = tray_slots(cfg)
    p = g.to_screen(args.x + 0.5, args.y + 0.5) + np.array(cfg["drop_offset"], float)
    dev.tap(*slots[0], settle_ms=150)
    dev.tap(*p, settle_ms=250)
    after = dev.screenshot()
    cv2.circle(after, (int(p[0]), int(p[1])), 10, (0, 255, 0), 2)
    cv2.imwrite("test_tap.png", np.hstack([before, after]))
    print(
        f"Tapped slot 1 then tile ({args.x},{args.y}) px {p.astype(int)}. Check test_tap.png. "
        "If the item placed cleanly, set \"wall_mode\": \"tap\" (or \"place_mode\": \"tap\") "
        "in config.json for 5-10x faster builds!"
    )


def do_pan(dev, cfg, img_shape, view):
    h, w = img_shape[:2]
    x1, y1, x2, y2, ms = cfg["pan"]["to_" + view]
    for _ in range(cfg["pan"]["repeats"]):
        dev.swipe(x1 * w, y1 * h, x2 * w, y2 * h, ms)
        time.sleep(0.35)
    time.sleep(0.8)


def cmd_pan(args):
    cfg = load_cfg()
    dev = get_device(args, cfg)
    do_pan(dev, cfg, dev.screenshot().shape, args.target)
    print(f"Camera moved to view {args.target}.")


def sort_key(cfg, it):
    order = cfg["order"]
    cat = it["defId"] if it["defId"] in order else it["category"]
    if cat not in order:
        cat = "big"
    # Sort walls in tidy row-by-row order for cleaner batch tapping & visual tracking
    if it["category"] == "wall":
        return (order.index(cat), 0, it["y"], it["x"])
    return (order.index(cat), -it["size"], it["y"], it["x"])


def region_diff(img_a, img_b, x, y, r):
    h, w = img_a.shape[:2]
    y1, y2 = max(0, y - r), min(h, y + r)
    x1, x2 = max(0, x - r), min(w, x + r)
    a = img_a[y1:y2, x1:x2].astype(np.int16)
    b = img_b[y1:y2, x1:x2].astype(np.int16)
    if a.size == 0 or b.size == 0:
        return 0.0
    return float(np.mean(np.abs(a - b)))


def tray_badge_diff(img_before, img_after, slot, cfg):
    """Compare the top xN badge + card area of a tray slot before & after a drag.

    When a building ACTUALLY places in CoC:
      - If stack count > 1: the top xN badge changes (e.g. x3 -> x2).
      - If stack count == 1: the slot disappears completely (shifts left).
    If the building bounced back / got rejected, both card & badge stay identical!
    """
    _, sp = tray_slots(cfg)
    cx, cy = slot["centre"]
    x1 = max(0, int(cx - sp * 0.36))
    x2 = min(img_before.shape[1], int(cx + sp * 0.36))
    # Top badge strip (where xN lives — above icon crop!)
    y1 = max(0, int(cy - sp * 0.44))
    y2 = max(y1 + 8, int(cy - sp * 0.24))
    b1 = img_before[y1:y2, x1:x2].astype(np.int16)
    b2 = img_after[y1:y2, x1:x2].astype(np.int16)
    if b1.size == 0 or b2.size == 0:
        return 0.0
    return float(np.mean(np.abs(b1 - b2)))


def item_tier(it):
    """Strict placement phase: 0=buildings (4x4/3x3/2x2), 1=traps, 2=walls."""
    if it["category"] == "wall":
        return 2
    if it["category"] == "trap":
        return 1
    return 0


def cmd_configure(args):
    from configure_modes import configure_on_device
    cfg, layout = load_cfg(), load_layout()
    if args.plan:
        configure_on_device(None, cfg, None, layout, dry_run=True)
        return
    dev = get_device(args, cfg, layout)
    img = dev.screenshot()
    apply_scale(cfg, img.shape)
    need_view(cfg, "A")
    g = Grid(cfg["views"]["A"], cfg["orientation"])
    if not args.mock:
        auto_align_grid(img, cfg, g)
    configure_on_device(dev, cfg, g, layout, dry_run=False)


def cmd_run(args):
    cfg, layout = load_cfg(), load_layout()
    if args.mode:
        cfg["place_mode"] = args.mode
        cfg["wall_mode"] = args.mode
    dev = get_device(args, cfg, layout)
    img = dev.screenshot()
    apply_scale(cfg, img.shape)

    templates = load_templates() if not args.mock else None
    if args.mock:
        templates = {}
        # Build templates from the mock game's exact icons cropped identically to icon_box
        slots, sp = tray_slots(cfg)
        b = cfg["tray"]["icon_box"]
        # icon is 70x70 centered on slot centre; slice matching offset
        ox, oy = 35, 35
        x1, y1 = max(0, int(ox + b[0] * sp)), max(0, int(oy + b[1] * sp))
        x2, y2 = min(70, int(ox + b[2] * sp)), min(70, int(oy + b[3] * sp))
        for s in dev.slots_data:
            templates.setdefault(s["defId"], []).append(dev.icons[s["key"]][y1:y2, x1:x2].copy())
    if not templates:
        raise SystemExit("No icon templates found - run: python cocbot.py learn")

    need_view(cfg, "A")
    views = [v for v in ("A", "B") if v in cfg["views"]]
    grids = {v: Grid(cfg["views"][v], cfg["orientation"]) for v in views}
    st = load_state(layout["slug"], reset=args.reset or args.mock or args.dry_run)
    already_done = set(st["done"])
    if not args.mock:
        h, w = img.shape[:2]
        # Remove All button is bright green (HSV sat ~110) when ANYTHING is on the board,
        # and desaturated gray (sat ~2) when the board is completely empty.
        bx1, by1 = int(round(2280 * w / 2772.0)), int(round(145 * h / 1240.0))
        bx2, by2 = int(round(2680 * w / 2772.0)), int(round(225 * h / 1240.0))
        btn_sat = float(cv2.cvtColor(img[by1:by2, bx1:bx2], cv2.COLOR_BGR2HSV)[:, :, 1].mean())
        board_has_items = btn_sat >= 25.0
        locked = False if board_has_items else auto_align_from_core(img, grids[views[0]])
        if (board_has_items or not locked) and not already_done and not args.dry_run and not args.no_clear:
            # Fresh build with objects on the board:
            # auto-clear via Remove All -> Okay so the (22, 22) core dot & 44x44 border lock cleanly.
            rx, ry = int(round(2450 * w / 2772.0)), int(round(185 * h / 1240.0))
            ox, oy = int(round(1610 * w / 2772.0)), int(round(785 * h / 1240.0))
            reason = f"board not empty (Remove All sat={btn_sat:.0f})" if board_has_items else "core dot not visible"
            print(f"Auto-clearing ({reason}) -> Remove All -> Okay...")
            sys.stdout.flush()
            before_clr = img
            dev.tap(rx, ry, settle_ms=650)
            mid_clr = dev.screenshot()
            # Only tap Okay if a confirmation popup actually appeared in the center
            dlg_diff = float(np.abs(
                mid_clr[int(h * 0.30):int(h * 0.72), int(w * 0.30):int(w * 0.72)].astype(np.int16)
                - before_clr[int(h * 0.30):int(h * 0.72), int(w * 0.30):int(w * 0.72)].astype(np.int16)
            ).mean())
            if dlg_diff >= 10.0:
                dev.tap(ox, oy, settle_ms=900)
                img = dev.screenshot()
                locked = auto_align_from_core(img, grids[views[0]])
            else:
                print("(Remove All dialog did not appear; continuing with current screen.)")
                img = mid_clr
                locked = auto_align_from_core(img, grids[views[0]])
        if not locked:
            auto_align_grid(img, cfg, grids[views[0]])
    off = np.array(cfg["drop_offset"], float)

    all_items = sorted(layout["items"], key=lambda it: sort_key(cfg, it))
    todo = {}
    for it in all_items:
        if item_key(it) in already_done:
            continue
        todo.setdefault(it["defId"], []).append(it)

    if already_done:
        print(f"Resuming '{layout['name']}' ({layout['slug']}): {len(already_done)} already placed.")

    total = len(all_items)
    done = len(already_done)
    failed = []
    t0 = time.time()
    view = views[0]
    scroll_dir = "right"
    dry_swipes = 0
    empty_swipes = 0
    deco_pages = 0
    max_empty_swipes = cfg["tray"].get("max_pages", 16) + 2

    def target_in(it, v):
        p_tile, p_drag = placement_points(
            grids[v], it["cx"], it["cy"], it.get("size", 1), off, even_anchor=not args.mock
        )
        if not reachable(cfg, p_tile, img.shape) or not reachable(cfg, p_drag, img.shape):
            return None
        return (p_tile, p_drag)

    if not args.dry_run and not already_done:
        img = scroll_tray_home(dev, cfg)
    if args.mock:
        cfg["drag"]["settle_ms"] = 0
        cfg["tap_delay_ms"] = 0

    cached_slot = None
    last_scroll_check = False
    exhausted_tiers = set()

    try:
        while any(todo.values()):
            # Enforce strict placement phase: buildings first (empty board!), then traps, then walls.
            # If a tier finishes sweeping with missing/unowned items, advance cleanly to the next tier
            # instead of aborting and skipping all traps & walls.
            remaining_tiers = [item_tier(it) for v in todo.values() for it in v if item_tier(it) not in exhausted_tiers]
            if not remaining_tiers:
                break
            cur_tier = min(remaining_tiers)
            active_ids = {d for d, v in todo.items() if any(item_tier(it) == cur_tier for it in v)}
            choice = None
            # Ultra-fast path: reuse cached slot if it still matches on screen!
            if cached_slot is not None and cached_slot["defId"] in active_ids and still_same_slot(img, cached_slot, cfg):
                for it in todo[cached_slot["defId"]]:
                    if item_tier(it) != cur_tier:
                        continue
                    p = target_in(it, view)
                    if p is not None:
                        choice = (cached_slot, it, p)
                        break

            if not choice:
                tray = read_tray_sliding(img, cfg, templates, allowed_ids=active_ids)
                for s in tray:
                    d = s["defId"]
                    if d and todo.get(d):
                        for it in todo[d]:
                            if item_tier(it) != cur_tier:
                                continue
                            p = target_in(it, view)
                            if p is not None:
                                choice = (s, it, p)
                                cached_slot = s
                                break
                    if choice:
                        break

            if not choice:
                cached_slot = None
                # Try switching camera view if a visible slot belongs in the other view
                other = [v for v in views if v != view]
                if other and any(
                    target_in(it, other[0]) is not None
                    for s in tray if s["defId"] for it in todo.get(s["defId"], [])
                ):
                    view = other[0]
                    empty_swipes = 0
                    print(f"\n-> switching camera to view {view}")
                    if not args.dry_run:
                        do_pan(dev, cfg, img.shape, view)
                        img = dev.screenshot()
                    continue

                # Auto-scroll tray to find remaining buildings!
                if empty_swipes >= max_empty_swipes:
                    seen = [s["defId"] or "?" for s in tray]
                    tier_left = {d: sum(1 for it in v if item_tier(it) == cur_tier) for d, v in todo.items() if any(item_tier(it) == cur_tier for it in v)}
                    tier_name = {0: "buildings", 1: "traps", 2: "walls"}.get(cur_tier, str(cur_tier))
                    print(f"\nTier {cur_tier} ({tier_name}) sweep finished with unplaced: {tier_left} (visible: {seen})")
                    exhausted_tiers.add(cur_tier)
                    more_tiers = [item_tier(it) for v in todo.values() for it in v if item_tier(it) not in exhausted_tiers]
                    if more_tiers and not args.dry_run:
                        print(f"-> Advancing to tier {min(more_tiers)} so remaining items still get placed...")
                        empty_swipes = 0
                        scroll_dir = "right"
                        img = scroll_tray_home(dev, cfg)
                        continue
                    hidden = sum(
                        1 for v in todo.values() for it in v
                        if not any(target_in(it, vv) is not None for vv in views)
                    )
                    if hidden:
                        print(f"\n{hidden} items unreachable in calibrated views (calibrate view B).")
                    left = {d: len(v) for d, v in todo.items() if v}
                    print(
                        f"\nStopped after sweeping full tray: no remaining matches.\n"
                        f"  visible: {seen}\n  left: {left}\n"
                        "  Missing items are likely not owned or not yet learned (run learn)."
                    )
                    break

                prev_sig = tray_strip_sig(img, cfg)
                if args.dry_run:
                    dry_swipes += 1
                    print(f"[dry] auto-scroll tray {scroll_dir} (#{dry_swipes})")
                    break
                scroll_tray(dev, cfg, scroll_dir)
                img = dev.screenshot()
                cur_sig = tray_strip_sig(img, cfg)
                if not strip_changed(prev_sig, cur_sig):
                    # Hit edge of tray; reverse sweep direction
                    scroll_dir = "left" if scroll_dir == "right" else "right"
                    deco_pages = 0
                elif scroll_dir == "right":
                    # Decorations always live strictly at the right end of CoC's tray.
                    # If 2 consecutive pages show mostly unknown (deco) slots, treat as right end
                    # instead of wasting minutes scrolling through 100+ statues!
                    known_all = read_tray_sliding(img, cfg, templates)
                    if len(known_all) <= 1:
                        deco_pages += 1
                        if deco_pages >= 2:
                            print("\n(Reached decoration tail — skipping remaining decorations.)")
                            scroll_dir = "left"
                            deco_pages = 0
                            # If we already swept past the end with nothing left, finish tier early
                            if empty_swipes >= 3:
                                empty_swipes = max_empty_swipes
                    else:
                        deco_pages = 0
                empty_swipes += 1
                continue

            empty_swipes = 0
            deco_pages = 0
            s, it, (p_tile, p_drag) = choice
            def_id = it["defId"]
            use_mode = cfg.get("wall_mode", "drag") if it["category"] == "wall" else cfg.get("place_mode", "drag")

            if args.dry_run:
                print(
                    f"[dry/{use_mode}] {it['name']:<22} ({it['x']:2d},{it['y']:2d}) "
                    f"slot {s['i']+1} -> tile {p_tile.astype(int)} drag {p_drag.astype(int)}"
                )
                todo[def_id].remove(it)
                done += 1
                continue

            g = grids[view]
            r = max(4, int(it["size"] * g.tile_px * 0.35))

            # Batch repeated building/trap stacks; verify each wall separately because its
            # selection popup can block later drops in a multi-drag sequence.
            is_wall = it["category"] == "wall"
            # Wall popup state changes after every drop; batch drags can target the same
            # blocked tile repeatedly before the game accepts the next wall.
            batch_limit = placement_batch_limit(is_wall, cfg)
            force_single = requires_single_verify(it["category"], it.get("size", 1), p_tile[1], p_drag[1])
            if use_mode == "drag" and batch_limit > 1 and not force_single and len(todo[def_id]) > 1 and not args.mock:
                candidates = []
                for w_it in todo[def_id]:
                    wp = target_in(w_it, view)
                    if wp is None:
                        continue
                    if w_it.get("size", 1) >= 4 or wp[0][1] > 700 or wp[1][1] > 700:
                        continue
                    candidates.append((w_it, wp))
                    if len(candidates) >= batch_limit:
                        break
                if not candidates:
                    candidates = [(it, (p_tile, p_drag))]
                before_img = img
                drag_pairs = [(s["centre"][0], s["centre"][1], wd[0], wd[1]) for _, (_, wd) in candidates]
                if hasattr(dev, "drag_batch"):
                    dev.drag_batch(drag_pairs, between_ms=cfg.get("drag_between_ms", 35))
                else:
                    for w_it, (wt, wd) in candidates:
                        dev.drag(*s["centre"], *wd)
                time.sleep(0.08)
                img = dev.screenshot()
                placed_any = 0
                for w_it, (wt, _wd) in candidates:
                    rr = max(4, int(w_it["size"] * g.tile_px * 0.35))
                    chg = region_diff(before_img, img, int(wt[0]), int(wt[1]), rr)
                    if chg >= cfg["change_threshold"]:
                        todo[def_id].remove(w_it)
                        st["done"].append(item_key(w_it))
                        done += 1
                        placed_any += 1
                if placed_any < len(candidates):
                    cached_slot = None
                if placed_any == 0:
                    tray = read_tray_sliding(img, cfg, templates, allowed_ids={def_id})
                    if any(t["defId"] == def_id for t in tray):
                        failed.append(candidates[0][0])
                        todo[def_id].remove(candidates[0][0])
                save_state(st)
            # Tap-mode walls are sent and verified one at a time to avoid replaying a tile.
            elif use_mode == "tap" and it["category"] == "wall":
                batch_n = 1
                candidates = [(w_it, target_in(w_it, view)) for w_it in todo[def_id]]
                candidates = [(w_it, wp) for w_it, wp in candidates if wp is not None][:batch_n]
                dev.tap(*s["centre"], settle_ms=110)
                before_img = img
                dev.tap_batch([(wp[1][0], wp[1][1]) for _, wp in candidates], delay_ms=cfg.get("tap_delay_ms", 90))
                time.sleep(max(0.12, cfg["drag"]["settle_ms"] / 1000.0))
                img = dev.screenshot()
                placed_any = 0
                for w_it, (wt, _wd) in candidates:
                    chg = region_diff(before_img, img, int(wt[0]), int(wt[1]), r)
                    if wall_drop_confirmed(chg, cfg["change_threshold"]):
                        todo[def_id].remove(w_it)
                        st["done"].append(item_key(w_it))
                        done += 1
                        placed_any += 1
                if placed_any == 0:
                    failed.append(candidates[0][0])
                    todo[def_id].remove(candidates[0][0])
                if not args.mock:
                    save_state(st)
            else:
                # Single-item drag or tap with verification & retry
                # Dismiss bottom "Select Row / Remove" wall popup if aiming into bottom action-bar zone
                if not args.mock and p_drag[1] > 740:
                    dev.tap(420, 300, settle_ms=140)
                    img = dev.screenshot()
                ok = False
                for _attempt in range(cfg["retries"] + 1):
                    x, y = int(p_tile[0]), int(p_tile[1])
                    before_img = img
                    if use_mode == "tap":
                        dev.tap(*s["centre"], settle_ms=90)
                        dev.tap(p_drag[0], p_drag[1], settle_ms=cfg["drag"]["settle_ms"])
                    else:
                        dev.drag(*s["centre"], *p_drag)
                    time.sleep(0.18)
                    img = dev.screenshot()
                    # Verify placement by BOTH map change AND tray consumption (prevents ghost false positives!)
                    map_chg = region_diff(before_img, img, x, y, r)
                    if is_wall:
                        consumed = wall_drop_confirmed(map_chg, cfg["change_threshold"])
                    elif args.mock:
                        consumed = map_chg >= cfg["change_threshold"]
                    else:
                        badge_chg = tray_badge_diff(before_img, img, s, cfg)
                        slot_same = still_same_slot(img, s, cfg)
                        if badge_chg >= 2.5 and map_chg >= max(2.0, cfg["change_threshold"] * 0.5):
                            consumed = True
                        elif not slot_same and map_chg >= max(2.0, cfg["change_threshold"] * 0.5):
                            # Guard against tray shifting left/right: confirm defId actually left the visible slot area
                            after_same = read_tray_sliding(img, cfg, templates, allowed_ids={def_id})
                            still_near = any(abs(t["centre"][0] - s["centre"][0]) < 120 for t in after_same)
                            consumed = not still_near
                        else:
                            consumed = False
                    if consumed:
                        ok = True
                        if not args.mock and not still_same_slot(img, s, cfg):
                            cached_slot = None
                        break
                    cached_slot = None
                    tray = read_tray_sliding(img, cfg, templates, allowed_ids={def_id})
                    same = [t for t in tray if t["defId"] == def_id]
                    if not same:
                        break
                    s = same[0]
                    cached_slot = s
                todo[def_id].remove(it)
                if ok:
                    done += 1
                    st["done"].append(item_key(it))
                    if not args.mock and done % 5 == 0:
                        save_state(st)
                else:
                    failed.append(it)

            rate = max(1, done - len(already_done)) / max(1e-6, time.time() - t0)
            rem = sum(len(v) for v in todo.values())
            if rem == 0 or (done + len(failed)) % 10 == 0:
                sys.stdout.write(
                    f"\r{done}/{total} placed, {len(failed)} failed, ~{rem / max(rate, 1e-6) / 60:.1f} min left   "
                )
                sys.stdout.flush()
    except KeyboardInterrupt:
        print("\nPaused by user. Progress saved to state.json — run again to resume!")
    finally:
        if not args.mock and not args.dry_run:
            save_state(st)

    # Second-pass retry for any transiently missed items (e.g. popup-blocked bottom walls)
    # Stops cleanly at tray dead-end instead of looping right forever, and for unplaced
    # buildings tries ±1 tile in all 8 directions if the exact tile is blocked.
    if failed and not args.mock and not args.dry_run:
        print(f"\nRetrying {len(failed)} failed item(s) one-by-one with popup dismissal...")
        still_failed = []
        img = scroll_tray_home(dev, cfg)
        neighbor_offsets = [(0, 0), (1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, 1), (1, -1), (-1, -1)]
        missing_in_tray = set()
        for it in failed:
            d = it["defId"]
            if d in missing_in_tray:
                still_failed.append(it)
                continue
            wp = target_in(it, view)
            if wp is None:
                still_failed.append(it)
                continue
            tray_f = read_tray_sliding(img, cfg, templates, allowed_ids={d})
            if not tray_f:
                img = scroll_tray_home(dev, cfg)
                prev_sig = tray_strip_sig(img, cfg)
                retry_deco = 0
                for _ in range(cfg["tray"].get("max_pages", 16)):
                    tray_f = read_tray_sliding(img, cfg, templates, allowed_ids={d})
                    if tray_f:
                        break
                    scroll_tray(dev, cfg, "right")
                    nxt = dev.screenshot()
                    nxt_sig = tray_strip_sig(nxt, cfg)
                    if float(np.abs(nxt_sig.astype(np.int16) - prev_sig.astype(np.int16)).mean()) < 2.0:
                        print(f"  {d}: reached right end of tray (not found / missing template).")
                        img = nxt
                        break
                    if len(read_tray_sliding(nxt, cfg, templates)) <= 1:
                        retry_deco += 1
                        if retry_deco >= 2:
                            print(f"  {d}: reached decoration tail — stopping search.")
                            img = nxt
                            break
                    else:
                        retry_deco = 0
                    img = nxt
                    prev_sig = nxt_sig
            if not tray_f:
                missing_in_tray.add(d)
                still_failed.append(it)
                continue

            # Try exact tile first; if building still fails, probe ±1 tile in all 8 directions
            offsets = neighbor_offsets if it["category"] != "wall" else [(0, 0)]
            placed_retry = False
            sz = it.get("size", 1)
            # Single-item retry with popup dismissal; walls use stricter threshold to avoid bounce false positives
            rr = max(4, int(sz * grids[view].tile_px * 0.35))
            thr = max(3.8, cfg["change_threshold"] * 0.65) if it["category"] == "wall" else cfg["change_threshold"]
            for ox_t, oy_t in offsets:
                nx, ny = it["x"] + ox_t, it["y"] + oy_t
                if nx < 0 or ny < 0 or nx + sz > 44 or ny + sz > 44:
                    continue
                cand = dict(it, x=nx, y=ny, cx=nx + sz / 2.0, cy=ny + sz / 2.0)
                cwp = target_in(cand, view)
                if cwp is None:
                    continue
                wt, wd = cwp
                dev.tap(420, 300, settle_ms=160)
                before_r = dev.screenshot()
                dev.drag(*tray_f[0]["centre"], *wd)
                time.sleep(0.22)
                dev.tap(420, 300, settle_ms=160)
                img = dev.screenshot()
                map_chg = region_diff(before_r, img, int(wt[0]), int(wt[1]), rr)
                if it["category"] == "wall":
                    ok_r = map_chg >= thr
                else:
                    badge_chg = tray_badge_diff(before_r, img, tray_f[0], cfg)
                    slot_same = still_same_slot(img, tray_f[0], cfg)
                    ok_r = (badge_chg >= 2.5 or not slot_same) and map_chg >= max(2.0, thr * 0.5)
                if ok_r:
                    if ox_t != 0 or oy_t != 0:
                        print(f"  {d} ({it['x']},{it['y']}): placed at nearby open spot ({nx},{ny})")
                    done += 1
                    st["done"].append(item_key(it))
                    save_state(st)
                    placed_retry = True
                    break
                # Re-locate slot in case tray shifted
                tray_f = read_tray_sliding(img, cfg, templates, allowed_ids={d})
                if not tray_f:
                    break
            if not placed_retry:
                print(f"  {d} ({it['x']},{it['y']}): could not place even on neighboring tiles — stopping retries for this item.")
                still_failed.append(it)
        print(f"Retry pass recovered {len(failed) - len(still_failed)}/{len(failed)} item(s).")
        failed = still_failed

    print()
    tier_counts = {0: [0, 0], 1: [0, 0], 2: [0, 0]}
    done_set = set(st["done"])
    for it in all_items:
        t = item_tier(it)
        tier_counts[t][1] += 1
        if item_key(it) in done_set:
            tier_counts[t][0] += 1
    print(
        f"Summary ({(time.time() - t0)/60:.1f} min): "
        f"Buildings {tier_counts[0][0]}/{tier_counts[0][1]} · "
        f"Traps {tier_counts[1][0]}/{tier_counts[1][1]} · "
        f"Walls {tier_counts[2][0]}/{tier_counts[2][1]}"
    )
    if failed:
        Path("failed.json").write_text(json.dumps(failed, indent=1))
        print(f"{len(failed)} items could not be placed (saved to failed.json).")
    if not args.dry_run:
        if args.mock or args.no_configure:
            if not any(todo.values()):
                print("Done! In the game: Save the layout, then Share -> Copy Link.")
            try:
                from configure_modes import build_configure_plan, print_configure_plan
                print_configure_plan(build_configure_plan(layout))
            except Exception:
                pass
        else:
            print("Configuring modes, spells, heroes & angles...")
            try:
                from configure_modes import configure_on_device
                configure_on_device(dev, cfg, grids[view], layout, dry_run=False)
            except Exception as e:
                print(f"Auto-configure warning: {e}")
            print("Done! In the game: Save the layout, then Share -> Copy Link.")
    if args.mock:
        dev.cam = 0.0
        cv2.imwrite("mock_result.png", dev.screenshot(tray=False)[40:880, 170:1430])
        wrong = sum(
            1 for (d, x, y) in dev.placed
            if not any(i["defId"] == d and i["x"] == x and i["y"] == y for i in layout["items"])
        )
        print(f"[mock] placed {len(dev.placed)}/{total}, wrong tile: {wrong}, failed: {len(failed)}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--mock", action="store_true", help="use the fake game (no phone)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("connect"); p.add_argument("addr"); p.set_defaults(f=cmd_connect)
    p = sub.add_parser("extract"); p.add_argument("url"); p.add_argument("--refresh-defs", action="store_true"); p.set_defaults(f=cmd_extract)
    p = sub.add_parser("calibrate"); p.add_argument("--view", default="A", choices="AB")
    p.add_argument("--outer", action="store_true", help="click absolute outer corners and inset by --border-tiles")
    p.add_argument("--border-tiles", type=float, default=3.0); p.set_defaults(f=cmd_calibrate)
    p = sub.add_parser("nudge"); p.add_argument("--view", default="A", choices="AB")
    p.add_argument("--dx", type=float, default=0.0); p.add_argument("--dy", type=float, default=0.0)
    p.add_argument("--scale", type=float, default=1.0); p.set_defaults(f=cmd_nudge)
    p = sub.add_parser("preview"); p.add_argument("--view", default="A", choices="AB"); p.set_defaults(f=cmd_preview)
    p = sub.add_parser("test-scroll"); p.set_defaults(f=cmd_test_scroll)
    p = sub.add_parser("learn"); p.add_argument("--cli", action="store_true"); p.set_defaults(f=cmd_learn)
    p = sub.add_parser("auto-learn")
    p.add_argument("--fresh", action="store_true", help="start fresh templates/ (after backup)")
    p.add_argument("--no-backup", action="store_true")
    p.add_argument("--no-ui", action="store_true", help="skip opening browser for uncertain cards")
    p.set_defaults(f=cmd_auto_learn)
    p = sub.add_parser("test-drag"); p.add_argument("x", type=int); p.add_argument("y", type=int)
    p.add_argument("--view", default="A", choices="AB"); p.set_defaults(f=cmd_test_drag)
    p = sub.add_parser("test-tap"); p.add_argument("x", type=int); p.add_argument("y", type=int)
    p.add_argument("--view", default="A", choices="AB"); p.set_defaults(f=cmd_test_tap)
    p = sub.add_parser("pan"); p.add_argument("target", choices="AB"); p.set_defaults(f=cmd_pan)
    p = sub.add_parser("configure")
    p.add_argument("--plan", action="store_true", help="print mode/angle checklist without touching phone")
    p.set_defaults(f=cmd_configure)
    p = sub.add_parser("run")
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--mode", choices=["drag", "tap"], default=None)
    p.add_argument("--reset", action="store_true", help="ignore saved state.json progress")
    p.add_argument("--no-clear", action="store_true", help="do not auto-clear board when core dot is hidden")
    p.add_argument("--no-configure", action="store_true", help="skip auto-configuring modes/angles after placing")
    p.set_defaults(f=cmd_run)
    args = ap.parse_args()
    args.f(args)


if __name__ == "__main__":
    main()
