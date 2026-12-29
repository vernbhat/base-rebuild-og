"""Download a Goofy Goblins base and turn it into a placement plan.

Output (layout.json):
  {"slug": ..., "name": ..., "th": 19,
   "items": [{"defId": "town-hall", "name": "Town Hall", "size": 4,
              "category": "town-hall", "x": 20, "y": 23,
              "cx": 22.0, "cy": 25.0}, ...]}

x / y are the top-left tile on the 44x44 grid (same as Goofy Goblins).
cx / cy are the footprint centre, which is where the bot drops the item.
"""
import argparse
import json
import re
import sys
from collections import Counter
from pathlib import Path

import requests

HERE = Path(__file__).parent
API = "https://goofygoblins.gg/api/bases/shared/{slug}"
UA = {"User-Agent": "Mozilla/5.0 coc-rebuild"}


def slug_from(url_or_slug: str) -> str:
    m = re.search(r"/base/([A-Za-z0-9_-]+)", url_or_slug)
    return m.group(1) if m else url_or_slug.strip()


def refresh_defs(defs: dict) -> dict:
    """Refresh building sizes from Goofy Goblins' JS bundles."""
    html = requests.get("https://goofygoblins.gg/", headers=UA, timeout=15).text
    for js in sorted(set(re.findall(r"/_nuxt/[A-Za-z0-9_-]+\.js", html))):
        src = requests.get("https://goofygoblins.gg" + js, headers=UA, timeout=15).text
        for m in re.finditer(
            r"\{id:`([a-z0-9-]+)`,dataId:[^,]+,name:`([^`]+)`,size:(\d+),category:`([a-z-]+)`",
            src,
        ):
            defs[m.group(1)] = {
                "name": m.group(2),
                "size": int(m.group(3)),
                "category": m.group(4),
            }
    (HERE / "defs.json").write_text(json.dumps(defs, indent=1, sort_keys=True))
    return defs


def load_defs(force_refresh: bool = False) -> dict:
    """Load bundled defs.json instantly; only hit the network if forced."""
    defs_path = HERE / "defs.json"
    defs = json.loads(defs_path.read_text()) if defs_path.exists() else {}
    if force_refresh or not defs:
        try:
            defs = refresh_defs(defs)
        except Exception as e:
            print(f"(using bundled building sizes: {e})", file=sys.stderr)
    return defs


def fetch(url_or_slug: str, force_refresh_defs: bool = False) -> dict:
    slug = slug_from(url_or_slug)
    r = requests.get(API.format(slug=slug), headers=UA, timeout=20)
    r.raise_for_status()
    payload = r.json()
    base = payload.get("base", payload)
    defs = load_defs(force_refresh=force_refresh_defs)

    # Refresh defs automatically only if a building isn't in bundled defs.json
    missing = {b["defId"] for b in base["buildings"] if b["defId"] not in defs}
    if missing and not force_refresh_defs:
        print(f"Found new building ID(s) {sorted(missing)}; refreshing defs.json...", file=sys.stderr)
        try:
            defs = refresh_defs(defs)
        except Exception as e:
            print(f"(could not refresh defs: {e})", file=sys.stderr)

    items = []
    for b in base["buildings"]:
        d = defs.get(b["defId"])
        if d is None:
            raise SystemExit(f"Unknown building '{b['defId']}' - add its size to defs.json")
        s = d["size"]
        item = {
            "defId": b["defId"],
            "name": d["name"],
            "size": s,
            "category": d["category"],
            "x": int(b["x"]),
            "y": int(b["y"]),
            "cx": b["x"] + s / 2,
            "cy": b["y"] + s / 2,
        }
        if "mode" in b and b["mode"] is not None:
            item["mode"] = b["mode"]
        elif b["defId"] == "spell-tower":
            # Goofy Goblins omits default Spell Tower mode (Rage); emit explicitly so configure_modes enforces it.
            item["mode"] = "rage"
        elif b["defId"] == "multi-gear-tower":
            # Goofy Goblins omits default Multi-Gear mode (Long Range).
            item["mode"] = "long"
        if "facing" in b and b["facing"] is not None:
            item["facing"] = b["facing"]
            item["rotation"] = b["facing"]
        elif "rotation" in b and b["rotation"] is not None:
            item["facing"] = b["rotation"]
            item["rotation"] = b["rotation"]
        elif b["defId"] == "firespitter":
            item["facing"] = 0
            item["rotation"] = 0
        if "level" in b and b["level"] is not None:
            item["level"] = b["level"]
        items.append(item)

    return {
        "slug": slug,
        "name": base.get("name"),
        "th": base.get("thLevel"),
        "items": items,
    }


def main():
    ap = argparse.ArgumentParser(description="Extract a Goofy Goblins base to layout.json")
    ap.add_argument("url", help="Goofy Goblins base URL or slug")
    ap.add_argument("out", nargs="?", default="layout.json", help="Output JSON path")
    ap.add_argument("--refresh-defs", action="store_true", help="Force refresh defs.json from site")
    args = ap.parse_args()

    plan = fetch(args.url, force_refresh_defs=args.refresh_defs)
    out = Path(args.out)
    out.write_text(json.dumps(plan, indent=1))
    c = Counter(i["name"] for i in plan["items"])
    print(f"{plan['name']} (TH{plan['th']}, {plan['slug']}): {len(plan['items'])} items -> {out}")
    for n, k in c.most_common():
        print(f"  {k:4d}  {n}")


if __name__ == "__main__":
    main()
