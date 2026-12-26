#!/usr/bin/env python3
"""Build a trimmed, self-contained copy of the 3D map for public hosting.

    python scripts/05_build_site.py        # or: python run.py site

Writes site/ with the map at its root (index.html) and only the data files the map
actually loads under site/data/. GeoJSON/JSON are re-written without whitespace.
The project's own map/ and data/web/ are not changed. Upload site/ as-is to
Netlify Drop, GitHub Pages, Cloudflare Pages or any static host.
"""
from __future__ import annotations

import json
import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MAP, WEB, OUT = ROOT / "map", ROOT / "data/web", ROOT / "site"

# Every file map/*.js fetches. Keep in step with app.js: a missing file shows up as a
# 404 when the layer is turned on (check with: python run.py, then open /site/).
DATA_FILES = [
    "layers.json",
    # base model
    "raster/terrain_rgb.png", "raster/hillshade.png",
    "vector/oregon_boundary.geojson", "vector/subsurface_column_polygons.geojson",
    "subsurface/subsurface_columns.json",
    # potential sites
    "raster/suitability.png", "potential/potential_sites.geojson",
    "potential/suitability_meta.json", "potential/suitability_contours.json",
    # plants, leases, investment
    "plants/geothermal_plants.json", "pipeline/pipeline_meta.json",
    "pipeline/geothermal_leases.geojson", "pipeline/geothermal_pending.geojson",
    "investment/investment.json", "investment/temp_at_depth.json",
    "investment/sage_grouse.geojson", "investment/interconnection_queue.geojson",
    # heat at depth
    "raster/temp_3km.png", "raster/temp_5km.png",
    # point / line overlays and card lookups
    "vector/volcanic_vents.geojson", "vector/hot_springs.geojson", "vector/geothermal_wells.geojson",
    "vector/earthquakes.geojson", "vector/geology_faults.geojson",
    "vector/transmission_lines.geojson", "vector/substations.geojson",
]
APP_FILES = ["index.html", "style.css", "app.js", "plant.js", "drill.js"]
VENDOR = "vendor/three"


def minify_json(src: Path, dst: Path) -> None:
    dst.write_text(json.dumps(json.loads(src.read_text()), separators=(",", ":"), ensure_ascii=False))


def main() -> None:
    missing = [f for f in DATA_FILES if not (WEB / f).exists()]
    if missing:
        raise SystemExit(f"Missing from data/web (run the pipeline first): {missing}")
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir()

    for f in APP_FILES:
        shutil.copy2(MAP / f, OUT / f)
    shutil.copytree(MAP / VENDOR, OUT / VENDOR)
    app = OUT / "app.js"
    src = app.read_text()
    if 'const DATA = "../data/web/";' not in src:
        raise SystemExit("app.js DATA path changed; update 05_build_site.py")
    src = src.replace('const DATA = "../data/web/";', 'const DATA = "data/";')
    app.write_text(re.sub(r"\s*\(open this page through run\.py\)", "", src))  # hosted copy needs no run.py

    for f in DATA_FILES:
        s, d = WEB / f, OUT / "data" / f
        d.parent.mkdir(parents=True, exist_ok=True)
        (minify_json if s.suffix in (".json", ".geojson") else shutil.copy2)(s, d)

    size = lambda p: sum(x.stat().st_size for x in p.rglob("*") if x.is_file())
    print(f"site/ built: {sum(1 for x in OUT.rglob('*') if x.is_file())} files, {size(OUT) / 1e6:.1f} MB "
          f"(data/web is {size(WEB) / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
