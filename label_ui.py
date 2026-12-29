"""One-shot browser labeler for tray icons captured from the CoC layout editor.

Serves a clean local web page showing all unique tray slot icons side-by-side
with searchable building selectors, quick buttons (Wall / Ignore), and instant
save into templates/.
"""
import base64
import json
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import cv2

HTML = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>coc-rebuild — Label Tray Icons</title>
<style>
  :root { --bg:#0f172a; --card:#1e293b; --border:#334155; --text:#f1f5f9; --muted:#94a3b8; --accent:#38bdf8; --ok:#22c55e; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--text); }
  header { position:sticky; top:0; z-index:10; display:flex; align-items:center; justify-content:space-between;
           padding:14px 20px; background:rgba(15,23,42,.95); border-bottom:1px solid var(--border); backdrop-filter:blur(8px); }
  h1 { font-size:17px; margin:0; }
  .sub { font-size:12px; color:var(--muted); margin-top:2px; }
  .actions { display:flex; gap:10px; align-items:center; }
  button { cursor:pointer; border:1px solid var(--border); background:var(--card); color:var(--text);
           padding:8px 14px; border-radius:8px; font-weight:600; font-size:13px; }
  button.primary { background:var(--accent); color:#082f49; border-color:transparent; }
  button.primary:hover { filter:brightness(1.08); }
  button.mini { padding:4px 8px; font-size:11px; border-radius:6px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(220px,1fr)); gap:14px; padding:18px 20px 60px; }
  .card { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:10px; display:flex; flex-direction:column; gap:8px; }
  .card.done { border-color:rgba(34,197,94,.6); }
  .card.ignored { opacity:.5; }
  .thumb-wrap { background:#0b1220; border-radius:8px; overflow:hidden; display:flex; align-items:center; justify-content:center; height:140px; }
  .thumb-wrap img { max-width:100%; max-height:100%; object-fit:contain; }
  .meta { display:flex; justify-content:space-between; font-size:11px; color:var(--muted); }
  select { width:100%; padding:7px 8px; border-radius:7px; border:1px solid var(--border); background:#0b1220; color:var(--text); font-size:13px; }
  .quick { display:flex; gap:6px; }
  #status { font-size:13px; color:var(--ok); font-weight:600; }
</style>
</head>
<body>
<header>
  <div>
    <h1>Tray Icon Labeler</h1>
    <div class="sub" id="summary">Loading…</div>
  </div>
  <div class="actions">
    <span id="status"></span>
    <button id="saveBtn" class="primary">Save &amp; Finish</button>
  </div>
</header>
<div class="grid" id="grid"></div>
<script>
const DATA = __DATA__;
const state = {};
const grid = document.getElementById('grid');

function updateSummary() {
  const labeled = Object.values(state).filter(Boolean).length;
  const known = new Set(Object.values(state).filter(v => v && v !== '__skip__'));
  const missing = DATA.buildings.filter(b => !known.has(b.defId) && !DATA.existing.includes(b.defId));
  document.getElementById('summary').textContent =
    `${DATA.slots.length} unique tray icons · ${labeled} assigned · ${missing.length} base buildings still unmatched`;
}

DATA.slots.forEach((slot, idx) => {
  const card = document.createElement('div');
  card.className = 'card' + (slot.guess ? ' done' : '');
  const sel = document.createElement('select');
  const optEmpty = new Option('— skip / ignore —', '');
  sel.add(optEmpty);
  DATA.buildings.forEach(b => {
    sel.add(new Option(`${b.name} (${b.size}×${b.size})`, b.defId));
  });
  sel.value = slot.guess || '';
  state[idx] = slot.guess || '';

  const applyClass = () => {
    card.classList.toggle('done', !!state[idx] && state[idx] !== '__skip__');
    card.classList.toggle('ignored', state[idx] === '');
    updateSummary();
  };
  sel.onchange = () => { state[idx] = sel.value; applyClass(); };

  const quick = document.createElement('div');
  quick.className = 'quick';
  const bWall = document.createElement('button');
  bWall.className = 'mini'; bWall.textContent = 'Wall';
  bWall.onclick = () => { sel.value = 'wall'; state[idx] = 'wall'; applyClass(); };
  const bClear = document.createElement('button');
  bClear.className = 'mini'; bClear.textContent = 'Skip';
  bClear.onclick = () => { sel.value = ''; state[idx] = ''; applyClass(); };
  quick.append(bWall, bClear);

  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.innerHTML = `<span>Icon #${idx + 1}</span><span>${slot.note || ''}</span>`;

  const tw = document.createElement('div');
  tw.className = 'thumb-wrap';
  const img = document.createElement('img');
  img.src = 'data:image/png;base64,' + slot.png;
  tw.appendChild(img);

  card.append(tw, meta, sel, quick);
  grid.appendChild(card);
});
updateSummary();

document.getElementById('saveBtn').onclick = async () => {
  const btn = document.getElementById('saveBtn');
  btn.disabled = true; btn.textContent = 'Saving…';
  const mapping = {};
  Object.entries(state).forEach(([k, v]) => { if (v) mapping[k] = v; });
  const r = await fetch('/save', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({mapping}),
  });
  const res = await r.json();
  document.getElementById('status').textContent = `Saved ${res.saved} template(s)! You can close this tab.`;
  btn.textContent = 'Saved ✓';
};
</script>
</body>
</html>
"""


def _b64_png(img):
    ok, buf = cv2.imencode(".png", img)
    if not ok:
        raise RuntimeError("Failed to encode PNG")
    return base64.b64encode(buf.tobytes()).decode("ascii")


def launch_labeler(slots, buildings, existing_ids, on_save, port=8766):
    """Open local labeler page and block until user clicks Save & Finish.

    slots: list of dicts {"full": bgr_img, "crop": bgr_img, "guess": defId|None, "note": str}
    buildings: list of dicts {"defId", "name", "size"}
    existing_ids: set/list of defIds already in templates/
    on_save: callback(mapping: dict[int, str]) -> int (count saved)
    """
    payload = {
        "slots": [
            {
                "png": _b64_png(s["full"]),
                "guess": s.get("guess") or "",
                "note": s.get("note") or "",
            }
            for s in slots
        ],
        "buildings": sorted(buildings, key=lambda b: b["name"].lower()),
        "existing": sorted(existing_ids),
    }
    page = HTML.replace("__DATA__", json.dumps(payload)).encode("utf-8")
    done_ev = threading.Event()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(page)))
            self.end_headers()
            self.wfile.write(page)

        def do_POST(self):
            if self.path != "/save":
                self.send_response(404)
                self.end_headers()
                return
            ln = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(ln).decode("utf-8"))
            raw_map = body.get("mapping", {})
            mapping = {int(k): v for k, v in raw_map.items() if v}
            saved = on_save(mapping)
            resp = json.dumps({"saved": saved}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(resp)))
            self.end_headers()
            self.wfile.write(resp)
            threading.Thread(target=done_ev.set, daemon=True).start()

    srv = HTTPServer(("127.0.0.1", port), Handler)
    url = f"http://127.0.0.1:{port}/"
    print(f"Opened tray labeler at {url}")
    webbrowser.open(url)
    srv.timeout = 0.5
    try:
        while not done_ev.is_set():
            srv.handle_request()
    finally:
        srv.server_close()
