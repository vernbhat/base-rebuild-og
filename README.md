# coc-rebuild

Rebuilds a [Goofy Goblins](https://goofygoblins.gg) design URL inside the Clash of Clans layout editor by driving your Android phone or emulator over ADB. Once built, tap **Save** and **Share → Copy link** in the game to get the real `link.clashofclans.com/...OpenLayout` link (Supercell layout links are server-side IDs, so they can't be generated offline).

> **Risk:** Supercell's terms of service do not allow automating the game. Use a test account or emulator first, at your own risk.

## What's improved

- **Fast extraction:** `gg_extract.py` uses bundled `defs.json` first (< 1s instead of scraping JS chunks on every run).
- **One-shot browser tray labeler:** `cocbot.py learn` auto-scrolls through the **entire** tray, deduplicates every unique icon (including mixed Wall/building levels), and opens a single web page to label them all at once.
- **Auto-scroll during build:** `cocbot.py run` automatically sweeps the tray left ↔ right and handles mixed-level stacks (e.g. Wall Lv17 `x6`, Lv18 `x19`, Lv19 `x319`, Lv20 `x6`) disappearing and shifting left.
- **Color + grayscale matching:** distinguishes similar-silhouette buildings (e.g. Gold vs Elixir Storage).
- **Fast tap mode for walls:** `wall_mode: "tap"` selects a wall stack once and sends batched taps in a single ADB shell round-trip (5–10× faster than individual drags).
- **Resume support (`state.json`):** press Ctrl-C or lose Wi-Fi ADB anytime, then run again to continue where you left off.
- **Grid skew check & nudge:** `preview` draws 44×44 grid lines and warns if calibrated corners are skewed.

## Quick start (phone already calibrated once)

```bash
# 1. Connect wireless ADB (or plug in via USB)
.venv/bin/python cocbot.py connect <IP>:<PORT>

# 2. Extract any Goofy Goblins base URL
.venv/bin/python cocbot.py extract https://goofygoblins.gg/base/e0XFnQvRv0

# 3. Verify calibration (open Village Edit Mode, fully zoomed out, landscape)
.venv/bin/python cocbot.py preview
# If corners are shifted slightly: .venv/bin/python cocbot.py nudge --dx 0 --dy 0
# If skew warning > 4px, re-calibrate: .venv/bin/python cocbot.py calibrate

# 4. Verify tray scrolling works cleanly
.venv/bin/python cocbot.py test-scroll

# 5. Auto-scroll tray & label all icons once in the browser
.venv/bin/python cocbot.py learn

# 6. Test placement gesture (drag first, then optional fast tap test)
.venv/bin/python cocbot.py test-drag 20 20
.venv/bin/python cocbot.py test-tap 20 20

# 7. Run the full build (supports resume via state.json)
.venv/bin/python cocbot.py run
# Fast mode once test-tap works: .venv/bin/python cocbot.py run --mode tap
# Start fresh on a new empty layout slot: .venv/bin/python cocbot.py run --reset
```

Add `--mock` to any command to test offline against the built-in fake game:
```bash
.venv/bin/python cocbot.py --mock run --mode drag
.venv/bin/python cocbot.py --mock run --mode tap
```

## Key `config.json` options

- `serial`: ADB device serial or `IP:PORT` (auto-updated by `connect`).
- `place_mode` / `wall_mode`: `"drag"` (safe default) or `"tap"` (fast batch mode once verified with `test-tap`).
- `wall_batch`: number of wall tiles per tap batch (default `10`).
- `drag.mode`: `"motionevent"` (default, Android 11+), `"swipe"`, or `"draganddrop"`.
- `drop_offset`: `[dx, dy]` pixel tweak if placed buildings consistently land shifted.
- `match_threshold`: default `0.78`. Lower slightly (e.g. `0.72`) if icons show as `?`.
- `color_weight`: default `0.55` (blends BGR color and grayscale similarity).
- `tray.scroll_slots` / `tray.scroll_ms`: controls horizontal tray swipe distance/speed.
- `orientation` (0–7): rotates/mirrors the layout if `preview` doesn't match Goofy Goblins.

## Files

- `gg_extract.py` — downloads a Goofy Goblins base into `layout.json`
- `cocbot.py` — main CLI builder (auto-scroll, color matching, drag/tap, resume)
- `device.py` — ADB wrapper + scrollable multi-level `MockGame`
- `label_ui.py` — local web UI for one-shot tray icon labeling
- `defs.json` — bundled building sizes and categories
- `config.json` — your device calibration & tuning
- `templates/` — learned tray icon crops (reused across all future bases)
- `state.json` — resume checkpoint for the active base

## Hosted editor and Mac phone companion

The hosted editor is split from the phone builder on purpose. Cloudflare Pages serves the static editor and proxies only Goofy Goblins import plus screenshot scan/alignment requests to the Render API. The Render service has no ADB, phone, build, or filesystem endpoints. Phone pairing, screenshots, previews, and builds remain on the Mac through `web_server.py`, which binds only to `127.0.0.1` (default port **8766**).

### Prepare hosting

No deployment is started by this repository. To deploy after choosing the connected GitHub repository:

1. Create a Render Blueprint from this repository and review `render.yaml`. The free API service is stateless; wait for its health check and copy its HTTPS URL.
2. Create the Cloudflare Pages project named `base-build-web`. Set the Pages Functions environment variable `BASE_API_URL` to the Render HTTPS URL.
3. Add GitHub Actions secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, then run **Deploy hosted editor** from Actions. The workflow is manual-only.

The free Render tier may sleep between requests, so the first import or scan can be slow. Screenshot inference is CPU/memory intensive; model availability and service limits must be checked against the selected plan. The API does not retain uploaded screenshots or bases, and no persistent Render disk is required. Public API endpoints are size-limited, but a public launch should add rate limiting/abuse controls at Cloudflare before inviting broad traffic.

### Pair and build without terminal commands

Open `companion/Package.swift` in Xcode and run the **BaseBuildCompanion** app target. Choose this project copy, then click **Prepare local tools**; the companion creates `.venv` in the selected copy, compiles the bundled macOS OCR helper, and downloads Android platform-tools into the user's Application Support folder. This setup needs Python 3 and Xcode Command Line Tools; it is driven by the GUI, not terminal commands. The companion starts the local editor at `http://127.0.0.1:8766` and never exposes ADB to the hosted service.

Use the hosted editor for design, then export its layout JSON and import that file in the local editor (Load → Import JSON). For USB, enable Android Developer options → USB debugging and accept the phone's authorization prompt. For Android 11+ Wi-Fi, open Developer options → Wireless debugging → Pair device with pairing code; enter the pairing IP:port and one-time code in the local editor, then connect using the separate IP:port shown on the Wireless debugging screen. Keep the game open in Village Edit Mode, landscape, fully zoomed out; preview the layout before starting a build.

The companion source is prepared but not signed or notarized as a distributable Mac installer. Actual-phone pairing, bottom-edge placement, and in-game mode/angle selection still require device verification; the mock builder cannot certify Android UI behavior.
