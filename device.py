"""Talking to the phone/emulator (ADB) plus a realistic fake game for offline testing."""
import random
import shutil
import subprocess
import time

import cv2
import numpy as np


def list_adb_devices():
    """Return list of (serial, state) from `adb devices`."""
    if not shutil.which("adb"):
        raise SystemExit("adb not found. Install Android platform-tools and add it to PATH.")
    out = subprocess.run(["adb", "devices"], capture_output=True, text=True).stdout
    return [tuple(line.split("\t")[:2]) for line in out.splitlines()[1:] if "\t" in line]


def adb_connect(addr: str) -> str:
    """Connect to a wireless ADB endpoint (ip:port)."""
    if not shutil.which("adb"):
        raise SystemExit("adb not found. Install Android platform-tools and add it to PATH.")
    r = subprocess.run(["adb", "connect", addr], capture_output=True, text=True)
    return (r.stdout + r.stderr).strip()


class AdbDevice:
    """Screenshots and touch input over ADB. No root needed."""

    def __init__(
        self,
        serial=None,
        drag_mode="motionevent",
        hold_ms=220,
        move_ms=320,
        steps=6,
        settle_ms=280,
    ):
        if not shutil.which("adb"):
            raise SystemExit("adb not found. Install Android platform-tools and add it to PATH.")
        resolved = self._check_connected(serial)
        self.serial = resolved
        self.base = ["adb"] + (["-s", resolved] if resolved else [])
        self.drag_mode = drag_mode
        self.hold_ms = hold_ms
        self.move_ms = move_ms
        self.steps = steps
        self.settle_ms = settle_ms
        # Persistent shell avoids per-gesture adb process startup latency.
        self.sh = subprocess.Popen(
            self.base + ["shell"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )

    @staticmethod
    def _check_connected(serial):
        all_rows = list_adb_devices()
        rows = [r for r in all_rows if r[0] == serial] if serial else all_rows
        if serial and not rows:
            ready_all = [r for r in all_rows if r[1] == "device"]
            if len(ready_all) == 1:
                print(f"(configured serial '{serial}' not found; using '{ready_all[0][0]}')")
                return ready_all[0][0]
        ready = [r for r in rows if r[1] == "device"]
        if not rows:
            raise SystemExit(
                "No Android device found by adb.\n"
                "  - Wireless: on phone turn on Developer options -> Wireless debugging,\n"
                "    then run: python cocbot.py connect <IP>:<PORT>\n"
                "  - USB: plug in with a data cable, enable USB debugging, accept popup.\n"
                "  - Emulator: enable ADB in settings, then: adb connect 127.0.0.1:5555"
            )
        if any(r[1] == "unauthorized" for r in rows) and not ready:
            raise SystemExit(
                "Phone is connected but not authorised: unlock it and tap 'Allow' on the "
                "USB debugging popup (tick 'Always allow'), then run: adb devices"
            )
        if not ready:
            raise SystemExit(f"Device state is '{rows[0][1]}'. Run: adb kill-server && adb devices")
        if len(ready) > 1 and not serial:
            ids = ", ".join(r[0] for r in ready)
            raise SystemExit(
                f"More than one device connected ({ids}). Put the one to use in "
                f'"serial" in config.json, e.g. "serial": "{ready[0][0]}"'
            )
        return ready[0][0]

    def _run(self, cmd: str):
        marker = f"__done_{random.randint(0, 1 << 30)}__"
        self.sh.stdin.write(f"{cmd}; echo {marker}\n")
        self.sh.stdin.flush()
        for line in self.sh.stdout:
            if marker in line:
                return
        raise RuntimeError("adb shell closed - is the device still connected?")

    def screenshot(self) -> np.ndarray:
        # Fast raw RGBA framebuffer (~300ms faster than zlib PNG on Nord 2) with safe PNG fallback.
        if getattr(self, "fast_screencap", False):
            import struct
            r = subprocess.run(self.base + ["exec-out", "screencap"], capture_output=True)
            if r.returncode == 0 and len(r.stdout) > 64:
                raw = r.stdout
                w, h, fmt = struct.unpack("<III", raw[:12])
                hdr = len(raw) - (w * h * 4)
                if fmt == 1 and hdr in (12, 16) and 320 <= w <= 5000 and 240 <= h <= 5000:
                    rgba = np.frombuffer(raw, dtype=np.uint8, offset=hdr).reshape((h, w, 4))
                    return cv2.cvtColor(rgba, cv2.COLOR_RGBA2BGR)
        r = subprocess.run(self.base + ["exec-out", "screencap", "-p"], capture_output=True)
        if r.returncode != 0:
            raise SystemExit(
                "Screenshot failed: "
                + (r.stderr.decode(errors="ignore").strip() or f"adb exit {r.returncode}")
                + "\nCheck: adb devices"
            )
        png = r.stdout
        if not png.startswith(b"\x89PNG"):
            raise RuntimeError(
                f"Screenshot did not return a PNG ({len(png)} bytes). Is the screen unlocked?"
            )
        img = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_COLOR)
        if img is None:
            raise RuntimeError("Could not decode screenshot from device")
        return img

    def tap(self, x, y, settle_ms=None):
        self._run(f"input tap {int(x)} {int(y)}")
        ms = self.settle_ms if settle_ms is None else settle_ms
        if ms > 0:
            time.sleep(ms / 1000.0)

    def tap_batch(self, points, delay_ms=80):
        """Send multiple taps inside a single adb shell round-trip (very fast for walls)."""
        if not points:
            return
        parts = []
        d_s = max(0.0, delay_ms / 1000.0)
        for i, (x, y) in enumerate(points):
            parts.append(f"input tap {int(x)} {int(y)}")
            if d_s > 0 and i + 1 < len(points):
                parts.append(f"sleep {d_s:.3f}")
        self._run("; ".join(parts))

    def swipe(self, x1, y1, x2, y2, ms=500):
        self._run(f"input swipe {int(x1)} {int(y1)} {int(x2)} {int(y2)} {int(ms)}")

    def _drag_cmds(self, x1, y1, x2, y2):
        """Return list of shell commands for a single drag gesture."""
        x1, y1, x2, y2 = map(int, (x1, y1, x2, y2))
        if self.drag_mode == "swipe":
            return [f"input swipe {x1} {y1} {x2} {y2} {self.hold_ms + self.move_ms}"]
        if self.drag_mode == "draganddrop":
            return [f"input draganddrop {x1} {y1} {x2} {y2} {self.move_ms}"]
        # motionevent: press, hold, glide in `steps` (1 = direct endpoint, 3 JVM calls total!), settle, release
        parts = [f"input motionevent DOWN {x1} {y1}", f"sleep {self.hold_ms / 1000:.2f}"]
        n = max(1, int(self.steps))
        for i in range(1, n + 1):
            t = i / n
            mx = int(x1 + (x2 - x1) * t)
            my = int(y1 + (y2 - y1) * t)
            parts.append(f"input motionevent MOVE {mx} {my}")
            if i < n:
                parts.append("sleep 0.02")
        pre_up = getattr(self, "pre_up_ms", 100)
        parts += [f"sleep {pre_up / 1000:.2f}", f"input motionevent UP {x2} {y2}"]
        return parts

    def drag(self, x1, y1, x2, y2):
        self._run("; ".join(self._drag_cmds(x1, y1, x2, y2)))
        if self.settle_ms > 0:
            time.sleep(self.settle_ms / 1000.0)

    def drag_batch(self, pairs, between_ms=35):
        """Execute multiple (x1, y1, x2, y2) drags inside ONE adb shell round-trip."""
        if not pairs:
            return
        all_parts = []
        gap = max(0.0, between_ms / 1000.0)
        for i, (x1, y1, x2, y2) in enumerate(pairs):
            all_parts.extend(self._drag_cmds(x1, y1, x2, y2))
            if gap > 0 and i + 1 < len(pairs):
                all_parts.append(f"sleep {gap:.3f}")
        self._run("; ".join(all_parts))
        if self.settle_ms > 0:
            time.sleep(self.settle_ms / 1000.0)


class MockGame:
    """Fake CoC layout editor with scrollable tray, multi-level walls, and tap/drag placement.

    Run any command with --mock to test auto-scroll, multi-level matching, tap-batching,
    and resume state completely offline.
    """

    W, H = 1600, 900
    VISIBLE_SLOTS = 11

    def __init__(self, layout, seed=1):
        rnd = random.Random(seed)
        self.top = np.array([800.0, 60.0])
        self.right = np.array([1400.0, 460.0])
        self.left = np.array([200.0, 460.0])
        self.ex = (self.right - self.top) / 44
        self.ey = (self.left - self.top) / 44

        counts, self.size = {}, {}
        for it in layout["items"]:
            d = it["defId"]
            counts[d] = counts.get(d, 0) + 1
            self.size[d] = it["size"]

        # Build realistic tray slots: split walls across 4 levels (like real TH19 account!)
        self.slots_data = []
        if "wall" in counts:
            w_total = counts.pop("wall")
            splits = [min(6, w_total), min(19, max(0, w_total - 6)),
                      min(w_total - 31 if w_total > 31 else 0, max(0, w_total - 25))]
            rem = w_total - sum(splits)
            if rem > 0:
                splits.append(rem)
            for idx, cnt in enumerate(splits):
                if cnt > 0:
                    self.slots_data.append({"key": f"wall_lv{17+idx}", "defId": "wall", "count": cnt})

        for d in sorted(counts, key=lambda k: (-self.size[k], k)):
            self.slots_data.append({"key": d, "defId": d, "count": counts[d]})

        self.icons = {}
        for s in self.slots_data:
            icon = np.full((70, 70, 3), (55, 130, 65), np.uint8)
            for _ in range(7):
                c = tuple(rnd.randint(40, 255) for _ in range(3))
                p = (rnd.randint(10, 59), rnd.randint(10, 55))
                cv2.circle(icon, p, rnd.randint(5, 18), c, -1)
            self.icons[s["key"]] = icon

        self.occupied = np.zeros((44, 44), bool)
        self.placed = []
        self.slot0, self.slot_dx, self.slot_y = 140, 125, 830
        self.tray_offset = 0  # index of leftmost visible slot
        self.selected_key = None
        self.cam = 0.0  # vertical camera shift; clamps at 0 (view A) and -200 (view B)

    def tile_to_screen(self, gx, gy, cam=None):
        cam = self.cam if cam is None else cam
        return self.top + np.array([0.0, cam]) + gx * self.ex + gy * self.ey

    def screen_to_tile(self, x, y):
        m = np.array([self.ex, self.ey]).T
        return np.linalg.solve(m, np.array([x, y]) - self.top - np.array([0.0, self.cam]))

    def remaining_slots(self):
        return [s for s in self.slots_data if s["count"] > 0]

    def _clamp_scroll(self):
        max_off = max(0, len(self.remaining_slots()) - self.VISIBLE_SLOTS)
        self.tray_offset = int(np.clip(self.tray_offset, 0, max_off))

    def visible(self):
        self._clamp_scroll()
        rem = self.remaining_slots()
        return rem[self.tray_offset : self.tray_offset + self.VISIBLE_SLOTS]

    def screenshot(self, tray=True):
        img = np.full((self.H, self.W, 3), (40, 110, 40), np.uint8)
        pts = np.array([self.tile_to_screen(*c) for c in [(0, 0), (44, 0), (44, 44), (0, 44)]], np.int32)
        cv2.fillPoly(img, [pts], (60, 160, 70))
        for d, x, y in self.placed:
            s = self.size[d]
            poly = np.array(
                [self.tile_to_screen(*c) for c in [(x, y), (x + s, y), (x + s, y + s), (x, y + s)]],
                np.int32,
            )
            cv2.fillPoly(img, [poly], (180, 150, 90) if d != "wall" else (110, 95, 160))
        if not tray:
            return img
        cv2.rectangle(img, (0, 755), (self.W, self.H), (30, 35, 45), -1)
        vis = self.visible()
        for i, s in enumerate(vis):
            cx = self.slot0 + i * self.slot_dx
            bg = (120, 210, 255) if s["key"] == self.selected_key else (90, 160, 210)
            cv2.rectangle(img, (cx - 48, self.slot_y - 56), (cx + 48, self.slot_y + 48), bg, 2)
            img[self.slot_y - 50 : self.slot_y + 20, cx - 35 : cx + 35] = self.icons[s["key"]]
            cv2.putText(
                img, f"x{s['count']}", (cx - 28, self.slot_y + 40),
                cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 2,
            )
        return img

    def _slot_at(self, x, y):
        if y < 755:
            return None
        i = round((x - self.slot0) / self.slot_dx)
        vis = self.visible()
        if 0 <= i < len(vis) and abs(x - (self.slot0 + i * self.slot_dx)) <= 55:
            return vis[i]
        return None

    def _place_slot(self, slot, x2, y2):
        if slot is None or slot["count"] <= 0:
            return False
        d = slot["defId"]
        s = self.size[d]
        gx, gy = self.screen_to_tile(x2, y2)
        tx, ty = int(np.floor(gx - s / 2 + 0.5)), int(np.floor(gy - s / 2 + 0.5))
        if tx < 0 or ty < 0 or tx + s > 44 or ty + s > 44:
            return False
        if self.occupied[tx : tx + s, ty : ty + s].any():
            return False
        self.occupied[tx : tx + s, ty : ty + s] = True
        self.placed.append((d, tx, ty))
        slot["count"] -= 1
        if slot["count"] == 0 and self.selected_key == slot["key"]:
            self.selected_key = None
        return True

    def tap(self, x, y, settle_ms=None):
        slot = self._slot_at(x, y)
        if slot is not None:
            self.selected_key = slot["key"]
            return
        if self.selected_key is not None and y < 755:
            cur = next((s for s in self.remaining_slots() if s["key"] == self.selected_key), None)
            self._place_slot(cur, x, y)

    def tap_batch(self, points, delay_ms=0):
        for x, y in points:
            self.tap(x, y)

    def swipe(self, x1, y1, x2, y2, ms=0):
        # Horizontal swipe inside tray scrolls tray; otherwise pans camera.
        if y1 >= 755 and y2 >= 755 and abs(x2 - x1) > abs(y2 - y1):
            step = max(1, int(round(abs(x2 - x1) / self.slot_dx)))
            if x2 < x1:
                self.tray_offset += step
            else:
                self.tray_offset -= step
            self._clamp_scroll()
        else:
            self.cam = float(np.clip(self.cam + (y2 - y1), -200, 0))

    def drag(self, x1, y1, x2, y2):
        slot = self._slot_at(x1, y1)
        if slot is None:
            return
        self.selected_key = slot["key"]
        self._place_slot(slot, x2, y2)
