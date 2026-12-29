#!/usr/bin/env python3
"""Stateless public API for the hosted editor; device/build routes stay in web_server.py."""
import base64
import binascii
import json
import os
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE_DIR))

import gg_extract  # noqa: E402

try:
    import cv2
    import numpy as np
    import ml_scanner  # noqa: E402
    _ML_ERROR = None
except Exception as exc:
    cv2 = None
    np = None
    ml_scanner = None
    _ML_ERROR = str(exc)

MAX_BODY_BYTES = 16 * 1024 * 1024
MAX_IMAGE_BYTES = 12 * 1024 * 1024
ALLOWED_PATHS = {"/api/goofy", "/api/scan", "/api/align", "/healthz"}


class PublicApiHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        sys.stderr.write("[base-build-api] " + (fmt % args) + "\n")

    def _send_json(self, status, value):
        body = json.dumps(value).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/healthz":
            return self._send_json(200, {"ok": True, "scanner": ml_scanner is not None})
        return self._send_json(404, {"error": "Not found"})

    def do_POST(self):
        path = urlsplit(self.path).path
        if path not in ALLOWED_PATHS or path == "/healthz":
            return self._send_json(404, {"error": "Not found"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self._send_json(400, {"error": "Invalid Content-Length"})
        if length <= 0 or length > MAX_BODY_BYTES:
            return self._send_json(413, {"error": "Request body is empty or too large"})
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return self._send_json(400, {"error": "Request body must be valid JSON"})
        if not isinstance(payload, dict):
            return self._send_json(400, {"error": "Request body must be a JSON object"})

        if path == "/api/goofy":
            return self._handle_goofy(payload)
        return self._handle_scan(path, payload)

    def _handle_goofy(self, payload):
        value = str(payload.get("url") or "").strip()
        slug = gg_extract.slug_from(value)
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", slug):
            return self._send_json(400, {"error": "Enter a valid Goofy Goblins base URL or slug"})
        try:
            return self._send_json(200, gg_extract.fetch(slug))
        except SystemExit as exc:
            return self._send_json(502, {"error": str(exc) or "Goofy Goblins base could not be loaded"})
        except Exception as exc:
            return self._send_json(502, {"error": str(exc) or "Goofy Goblins base could not be loaded"})

    def _handle_scan(self, path, payload):
        if ml_scanner is None or cv2 is None:
            return self._send_json(503, {"error": f"Scanner unavailable: {_ML_ERROR}"})
        image = payload.get("image")
        if not isinstance(image, str):
            return self._send_json(400, {"error": "Missing screenshot image"})
        if "," in image:
            image = image.split(",", 1)[1]
        if len(image) > MAX_IMAGE_BYTES * 4 // 3 + 8:
            return self._send_json(413, {"error": "Screenshot is too large"})
        try:
            encoded = base64.b64decode(image, validate=True)
        except (ValueError, binascii.Error):
            return self._send_json(400, {"error": "Screenshot image is not valid base64"})
        if len(encoded) > MAX_IMAGE_BYTES:
            return self._send_json(413, {"error": "Screenshot is too large"})
        arr = np.frombuffer(encoded, dtype=np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is None:
            return self._send_json(400, {"error": "Could not decode screenshot"})
        try:
            if path == "/api/align":
                return self._send_json(200, {"corners": ml_scanner.auto_align_diamond(img)})
            try:
                threshold = float(payload.get("threshold", 0.45))
            except (TypeError, ValueError):
                return self._send_json(400, {"error": "threshold must be numeric"})
            if not 0 <= threshold <= 1:
                return self._send_json(400, {"error": "threshold must be between 0 and 1"})
            detections, corners = ml_scanner.detect_buildings_ensemble(
                img,
                corners=payload.get("corners"),
                threshold=threshold,
                include_walls=bool(payload.get("includeWalls", True)),
            )
            cache = ml_scanner._load_ml_models()
            engine = (
                "YOLOv8n v2+v3 + WallNet v3 + OpenCV"
                if cache.get("yolo") is not None and cache.get("wallnet") is not None
                else "OpenCV fallback"
            )
            return self._send_json(200, {
                "detections": detections,
                "corners": corners,
                "count": len(detections),
                "engine": engine,
            })
        except Exception as exc:
            sys.stderr.write(f"[base-build-api] ERROR {path}: {exc}\n")
            return self._send_json(500, {"error": str(exc)})


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "10000"))
    server = ThreadingHTTPServer(("0.0.0.0", port), PublicApiHandler)
    print(f"Serving public editor API on 0.0.0.0:{port}; no ADB/build endpoints", flush=True)
    server.serve_forever()
