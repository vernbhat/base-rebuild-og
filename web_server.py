#!/usr/bin/env python3
"""
Local web server for `base build`:
  - serves web/ statically on port 8765
  - POST /api/goofy          -> fetches a Goofy Goblins URL via gg_extract.py
  - POST /api/scan           -> OpenCV/ML screenshot scanner (ml_scanner.py)
  - POST /api/align          -> diamond auto-alignment (ml_scanner.py)
  - POST /api/build          -> saves layout.json and runs cocbot.py run in background
  - GET  /api/build/status   -> live progress, log tail, running state
  - POST /api/build/stop     -> cleanly stops the running build subprocess
"""
import base64
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
from collections import deque
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(BASE_DIR, "web")
LAYOUT_PATH = Path(BASE_DIR) / "layout.json"
CONFIG_PATH = Path(BASE_DIR) / "config.json"
TEMPLATES_DIR = Path(BASE_DIR) / "templates"
PREVIEW_PATH = Path(BASE_DIR) / "preview_A.png"
sys.path.insert(0, BASE_DIR)

import gg_extract  # noqa: E402

try:
    import cv2
    import numpy as np
    import ml_scanner  # noqa: E402
    _ML_ERR = None
except Exception as _exc:  # optional when running in lightweight .venv
    cv2 = None
    np = None
    ml_scanner = None
    _ML_ERR = str(_exc)


# ---------------------------------------------------------------- build runner state
_BUILD_LOCK = threading.Lock()
_BUILD = {
    "proc": None,
    "running": False,
    "exit_code": None,
    "started_at": None,
    "slug": None,
    "name": None,
    "total": 0,
    "done": 0,
    "failed": 0,
    "last_line": "",
    "logs": deque(maxlen=80),
}


def _list_devices_on_port(port):
    env = os.environ.copy()
    if port is not None:
        env["ANDROID_ADB_SERVER_PORT"] = str(port)
    cmd = ["adb", "-P", str(port)] if port is not None else ["adb"]
    devices = []
    try:
        r = subprocess.run(cmd + ["devices", "-l"], capture_output=True, text=True, env=env, timeout=3)
        for line in r.stdout.splitlines()[1:]:
            parts = line.split()
            if len(parts) < 2:
                continue
            serial, st = parts[0], parts[1]
            kind = "wifi" if (":" in serial or "_adb-tls" in serial) else "usb"
            model = next((p.split(":", 1)[1] for p in parts[2:] if p.startswith("model:")), "")
            devices.append({"serial": serial, "state": st, "kind": kind, "model": model})
    except Exception:
        pass
    return devices


def _adb_env():
    env = os.environ.copy()
    if "ANDROID_ADB_SERVER_PORT" in env:
        return env
    import socket
    open_ports = []
    for port in (5037, 5038):
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.25):
                open_ports.append(port)
        except OSError:
            pass
    if not open_ports:
        return env
    # Check each open adb server: prefer USB, then configured serial, then any ready device
    cfg_serial = _read_cfg().get("serial")
    by_port = {p: [d for d in _list_devices_on_port(p) if d["state"] == "device"] for p in open_ports}
    for p in open_ports:
        if any(d["kind"] == "usb" for d in by_port[p]):
            env["ANDROID_ADB_SERVER_PORT"] = str(p)
            return env
    if cfg_serial:
        for p in open_ports:
            if any(d["serial"] == cfg_serial for d in by_port[p]):
                env["ANDROID_ADB_SERVER_PORT"] = str(p)
                return env
    for p in open_ports:
        if by_port[p]:
            env["ANDROID_ADB_SERVER_PORT"] = str(p)
            return env
    env["ANDROID_ADB_SERVER_PORT"] = str(open_ports[0])
    return env


def _python_bin():
    venv_py = Path(BASE_DIR) / ".venv" / "bin" / "python"
    return str(venv_py) if venv_py.exists() else sys.executable


def _read_cfg():
    try:
        return json.loads(CONFIG_PATH.read_text()) if CONFIG_PATH.exists() else {}
    except Exception:
        return {}


def _save_cfg_serial(serial: str):
    cfg = _read_cfg()
    cfg["serial"] = serial
    CONFIG_PATH.write_text(json.dumps(cfg, indent=1))


def _adb_cmd():
    env = _adb_env()
    port = env.get("ANDROID_ADB_SERVER_PORT")
    return (["adb", "-P", str(port)] if port else ["adb"]), env


def _phone_status():
    cfg = _read_cfg()
    cmd, env = _adb_cmd()
    devices = []
    adb_err = None
    try:
        r = subprocess.run(cmd + ["devices", "-l"], capture_output=True, text=True, env=env, timeout=5)
        for line in r.stdout.splitlines()[1:]:
            if not line.strip():
                continue
            parts = line.split()
            if len(parts) < 2:
                continue
            serial, st = parts[0], parts[1]
            kind = "wifi" if (":" in serial or "_adb-tls" in serial) else "usb"
            model = next((p.split(":", 1)[1] for p in parts[2:] if p.startswith("model:")), "")
            devices.append({"serial": serial, "state": st, "kind": kind, "model": model})
    except Exception as exc:
        adb_err = str(exc)

    tpl_files = list(TEMPLATES_DIR.glob("*.png")) if TEMPLATES_DIR.exists() else []
    tpl_types = {f.stem.split("__")[0] for f in tpl_files}
    state_obj = {}
    st_path = Path(BASE_DIR) / "state.json"
    if st_path.exists():
        try:
            state_obj = json.loads(st_path.read_text())
        except Exception:
            state_obj = {}

    return {
        "serial": cfg.get("serial"),
        "adb_port": env.get("ANDROID_ADB_SERVER_PORT", "5037"),
        "devices": devices,
        "adb_error": adb_err,
        "templates_types": len(tpl_types),
        "templates_files": len(tpl_files),
        "state_slug": state_obj.get("slug"),
        "state_done": len(state_obj.get("done", [])),
    }


def _reader_thread(proc):
    prog_re = re.compile(r"(\d+)/(\d+)\s+placed,\s*(\d+)\s+failed")
    buf = ""
    try:
        while True:
            ch = proc.stdout.read(1)
            if not ch:
                break
            if ch in ("\r", "\n"):
                line = buf.strip()
                buf = ""
                if not line:
                    continue
                with _BUILD_LOCK:
                    _BUILD["last_line"] = line
                    _BUILD["logs"].append(line)
                    m = prog_re.search(line)
                    if m:
                        _BUILD["done"] = int(m.group(1))
                        _BUILD["total"] = int(m.group(2))
                        _BUILD["failed"] = int(m.group(3))
            else:
                buf += ch
        if buf.strip():
            line = buf.strip()
            with _BUILD_LOCK:
                _BUILD["last_line"] = line
                _BUILD["logs"].append(line)
    finally:
        rc = proc.wait()
        with _BUILD_LOCK:
            _BUILD["running"] = False
            _BUILD["exit_code"] = rc
            _BUILD["proc"] = None
            # Sync final count from state.json if available
            try:
                st_path = Path(BASE_DIR) / "state.json"
                if st_path.exists():
                    st = json.loads(st_path.read_text())
                    if st.get("slug") == _BUILD["slug"]:
                        _BUILD["done"] = max(_BUILD["done"], len(st.get("done", [])))
            except Exception:
                pass


def validate_layout_obj(obj):
    items = obj.get("items") or []
    issues = []
    occ = {}
    for idx, it in enumerate(items):
        try:
            x, y, s = int(it["x"]), int(it["y"]), int(it["size"])
        except Exception:
            issues.append(f"Item #{idx+1} missing x/y/size")
            continue
        if x < 0 or y < 0 or x + s > 44 or y + s > 44:
            issues.append(f"{it.get('name', it.get('defId'))} at ({x},{y}) out of bounds")
            continue
        for dx in range(s):
            for dy in range(s):
                key = (x + dx, y + dy)
                if key in occ:
                    issues.append(
                        f"Overlap at {key}: {occ[key]} vs {it.get('name', it.get('defId'))}"
                    )
                    break
                occ[key] = it.get("name", it.get("defId"))
        if len(issues) >= 12:
            break
    return issues


class BaseBuildHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=WEB_DIR, **kwargs)

    def log_message(self, fmt, *args):
        sys.stderr.write("[base-build] " + (fmt % args) + "\n")

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def _send_json(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def do_GET(self):
        if self.path == "/api/phone/status":
            return self._send_json(200, _phone_status())
        if self.path == "/api/build/status":
            with _BUILD_LOCK:
                return self._send_json(200, {
                    "running": _BUILD["running"],
                    "exit_code": _BUILD["exit_code"],
                    "started_at": _BUILD["started_at"],
                    "slug": _BUILD["slug"],
                    "name": _BUILD["name"],
                    "total": _BUILD["total"],
                    "done": _BUILD["done"],
                    "failed": _BUILD["failed"],
                    "last_line": _BUILD["last_line"],
                    "logs": list(_BUILD["logs"]),
                })
        return super().do_GET()

    def do_POST(self):
        if self.path == "/api/goofy":
            return self._handle_goofy()
        if self.path == "/api/phone/connect":
            return self._handle_phone_connect()
        if self.path == "/api/phone/pair":
            return self._handle_phone_pair()
        if self.path == "/api/phone/clear":
            return self._handle_phone_clear()
        if self.path == "/api/phone/preview":
            return self._handle_phone_preview()
        if self.path == "/api/build":
            return self._handle_build_start()
        if self.path == "/api/build/stop":
            return self._handle_build_stop()
        if self.path in ("/api/scan", "/api/align"):
            return self._handle_scan()
        return self._send_json(404, {"error": "Not found"})

    def _handle_phone_connect(self):
        try:
            req = self._read_json()
            serial = (req.get("serial") or "").strip()
            addr = (req.get("addr") or "").strip()
            cmd, env = _adb_cmd()
            msg = ""
            if addr:
                r = subprocess.run(cmd + ["connect", addr], capture_output=True, text=True, env=env, timeout=12)
                msg = (r.stdout + r.stderr).strip()
                if "connected" in msg.lower():
                    _save_cfg_serial(addr)
                else:
                    return self._send_json(400, {"error": msg or "Failed to connect", "status": _phone_status()})
            elif serial:
                _save_cfg_serial(serial)
                msg = f"Selected device {serial}"
            else:
                return self._send_json(400, {"error": "Provide addr (IP:PORT) or serial"})
            return self._send_json(200, {"ok": True, "message": msg, "status": _phone_status()})
        except Exception as exc:
            return self._send_json(500, {"error": str(exc)})

    def _handle_phone_pair(self):
        try:
            req = self._read_json()
            addr = (req.get("addr") or "").strip()
            code = (req.get("code") or "").strip()
            match = re.fullmatch(r"(?:\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+):([0-9]{1,5})", addr)
            if not match or not 1 <= int(match.group(1)) <= 65535:
                return self._send_json(400, {"error": "Enter the IP:port shown on Android's Pair device screen"})
            if not re.fullmatch(r"[0-9]{6}", code):
                return self._send_json(400, {"error": "The Android pairing code must be 6 digits"})
            cmd, env = _adb_cmd()
            result = subprocess.run(cmd + ["pair", addr, code], capture_output=True, text=True, env=env, timeout=20)
            message = (result.stdout + result.stderr).strip()
            if result.returncode != 0 or "successfully paired" not in message.lower():
                return self._send_json(400, {"error": message or "ADB pairing failed"})
            return self._send_json(200, {"ok": True, "message": message})
        except subprocess.TimeoutExpired:
            return self._send_json(504, {"error": "ADB pairing timed out"})
        except Exception as exc:
            return self._send_json(500, {"error": str(exc)})

    def _handle_phone_clear(self):
        try:
            cfg = _read_cfg()
            serial = cfg.get("serial")
            cmd, env = _adb_cmd()
            base = cmd + (["-s", serial] if serial else [])
            subprocess.run(base + ["shell", "input tap 2450 185"], capture_output=True, env=env, timeout=8)
            time.sleep(0.55)
            subprocess.run(base + ["shell", "input tap 1610 785"], capture_output=True, env=env, timeout=8)
            return self._send_json(200, {"ok": True, "message": "Tapped Remove All -> Okay"})
        except Exception as exc:
            return self._send_json(500, {"error": str(exc)})

    def _handle_phone_preview(self):
        try:
            req = self._read_json() if int(self.headers.get("Content-Length", "0")) > 0 else {}
            layout = req.get("layout")
            if isinstance(layout, dict) and layout.get("items"):
                LAYOUT_PATH.write_text(json.dumps(layout, indent=1))
            env = _adb_env()
            r = subprocess.run(
                [_python_bin(), str(Path(BASE_DIR) / "cocbot.py"), "preview"],
                cwd=BASE_DIR, env=env, capture_output=True, text=True, timeout=25,
            )
            out = (r.stdout + r.stderr).strip()
            if r.returncode != 0 or not PREVIEW_PATH.exists():
                return self._send_json(500, {"error": out or "Preview failed"})
            b64 = base64.b64encode(PREVIEW_PATH.read_bytes()).decode("ascii")
            return self._send_json(200, {"ok": True, "message": out, "image": f"data:image/png;base64,{b64}"})
        except Exception as exc:
            return self._send_json(500, {"error": str(exc)})

    def _handle_goofy(self):
        try:
            req = self._read_json()
            url = (req.get("url") or "").strip()
            if not url:
                return self._send_json(400, {"error": "Missing Goofy Goblins URL or slug"})
            plan = gg_extract.fetch(url)
            return self._send_json(200, plan)
        except Exception as exc:
            sys.stderr.write(f"[base-build] ERROR /api/goofy: {exc}\n")
            return self._send_json(502, {"error": str(exc)})

    def _handle_build_start(self):
        try:
            req = self._read_json()
            layout = req.get("layout")
            reset = bool(req.get("reset", True))
            if not isinstance(layout, dict) or not layout.get("items"):
                return self._send_json(400, {"error": "Missing layout items"})

            issues = validate_layout_obj(layout)
            if issues and not req.get("force", False):
                return self._send_json(400, {
                    "error": f"Layout has {len(issues)} validation issue(s)",
                    "issues": issues,
                })

            with _BUILD_LOCK:
                if _BUILD["running"]:
                    return self._send_json(409, {"error": "A build is already running"})

                LAYOUT_PATH.write_text(json.dumps(layout, indent=1))
                cmd = [_python_bin(), "-u", str(Path(BASE_DIR) / "cocbot.py"), "run"]
                if reset:
                    cmd.append("--reset")

                proc = subprocess.Popen(
                    cmd,
                    cwd=BASE_DIR,
                    env=_adb_env(),
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    bufsize=1,
                )
                _BUILD.update({
                    "proc": proc,
                    "running": True,
                    "exit_code": None,
                    "started_at": time.time(),
                    "slug": layout.get("slug"),
                    "name": layout.get("name"),
                    "total": len(layout["items"]),
                    "done": 0,
                    "failed": 0,
                    "last_line": "Starting cocbot.py…",
                })
                _BUILD["logs"].clear()
                _BUILD["logs"].append(f"Started: {' '.join(cmd)}")
                threading.Thread(target=_reader_thread, args=(proc,), daemon=True).start()
                return self._send_json(200, {"ok": True, "total": len(layout["items"]), "slug": layout.get("slug")})
        except Exception as exc:
            sys.stderr.write(f"[base-build] ERROR /api/build: {exc}\n")
            return self._send_json(500, {"error": str(exc)})

    def _handle_build_stop(self):
        with _BUILD_LOCK:
            proc = _BUILD["proc"]
            if not proc or not _BUILD["running"]:
                return self._send_json(200, {"ok": True, "message": "No build running"})
            try:
                proc.send_signal(signal.SIGINT)
                _BUILD["logs"].append("Sent stop signal (progress saved in state.json)")
            except Exception as exc:
                return self._send_json(500, {"error": str(exc)})
        return self._send_json(200, {"ok": True})

    def _handle_scan(self):
        if ml_scanner is None or cv2 is None:
            return self._send_json(503, {"error": f"Scanner unavailable: {_ML_ERR}"})
        try:
            req = self._read_json()
            img_b64 = req.get("image", "")
            if "," in img_b64:
                img_b64 = img_b64.split(",", 1)[1]
            arr = np.frombuffer(base64.b64decode(img_b64), dtype=np.uint8)
            img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
            if img is None:
                return self._send_json(400, {"error": "Could not decode image"})
            if self.path == "/api/align":
                used_corners = ml_scanner.auto_align_diamond(img)
                return self._send_json(200, {"corners": used_corners})
            corners = req.get("corners")
            thr = float(req.get("threshold", 0.45))
            include_walls = bool(req.get("includeWalls", True))
            dets, used_corners = ml_scanner.detect_buildings_ensemble(
                img, corners=corners, threshold=thr, include_walls=include_walls
            )
            cache = ml_scanner._load_ml_models()
            engine = (
                "YOLOv8n v2+v3 (50 sceneries) + WallNet v3 + OpenCV"
                if (cache.get("yolo") is not None and cache.get("wallnet") is not None)
                else "OpenCV fallback"
            )
            return self._send_json(200, {
                "detections": dets,
                "corners": used_corners,
                "count": len(dets),
                "engine": engine,
            })
        except Exception as exc:
            sys.stderr.write(f"[base-build] ERROR {self.path}: {exc}\n")
            return self._send_json(500, {"error": str(exc)})


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8766
    y_ok = w_ok = False
    if ml_scanner is not None:
        cache = ml_scanner._load_ml_models()
        y_ok = cache.get("yolo") is not None
        w_ok = cache.get("wallnet") is not None
    srv = ThreadingHTTPServer(("127.0.0.1", port), BaseBuildHandler)
    print(f"Serving base build on http://127.0.0.1:{port}/  [YOLOv8n={y_ok}, WallNet={w_ok}, GoofyAPI=True, BuildAPI=True]", flush=True)
    srv.serve_forever()
