"""Step 1: download every raw source listed in config/sources.py into data/raw/<id>/.

Usage:
    .venv/bin/python scripts/01_download.py              # everything (cached files are skipped)
    .venv/bin/python scripts/01_download.py --only gtilo ogdc8
    .venv/bin/python scripts/01_download.py --force      # re-download

Every download is recorded in data/raw/_download_log.json (url, bytes, sha256, UTC time).
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from config.sources import SOURCES  # noqa: E402
from scripts.common import (RAW, ROOT, _log, arcgis_query_geojson, download_file,  # noqa: E402
                            get_with_retry)


def dl_file(src, force):
    name = Path(urlparse(src["url"]).path).name
    download_file(src["id"], src["url"], RAW / src["id"] / name, force=force)


def dl_arcgis(src, force):
    arcgis_query_geojson(src["id"], src["url"], RAW / src["id"] / f"{src['id']}.geojson",
                         where=src.get("where", "1=1"), bbox=src.get("bbox"),
                         out_fields=src.get("out_fields", "*"), page_size=src.get("page_size"),
                         max_allowable_offset=src.get("max_allowable_offset"), force=force)


def dl_dem(src, force):
    dest = RAW / src["id"] / "oregon_3dep_250m.tif"
    if dest.exists() and not force:
        print(f"  cached  {dest.relative_to(ROOT)}")
        return
    p = src["params"]
    meta = get_with_retry(src["url"] + "/exportImage", params={
        "bbox": ",".join(map(str, p["bbox"])), "bboxSR": 4326, "imageSR": 4326,
        "size": f"{p['width']},{p['height']}", "format": "tiff", "pixelType": "F32",
        "noData": -9999, "interpolation": "RSP_BilinearInterpolation", "f": "json"}, timeout=300).json()
    if "href" not in meta:
        raise RuntimeError(f"3DEP export failed: {meta}")
    download_file(src["id"], meta["href"], dest, force=True, unzip=False)


def dl_quakes(src, force):
    dest = RAW / src["id"] / "comcat_oregon.geojson"
    if dest.exists() and not force:
        print(f"  cached  {dest.relative_to(ROOT)}")
        return
    p = src["params"]
    w, s, e, n = p["bbox"]
    feats = []
    start = int(p["starttime"][:4])
    end = datetime.now(timezone.utc).year + 1
    for y0 in range(start, end, 5):  # chunk to stay under the 20k-event limit
        q = {"format": "geojson", "starttime": f"{y0}-01-01", "endtime": f"{min(y0 + 5, end)}-01-01",
             "minmagnitude": p["minmagnitude"], "minlatitude": s, "maxlatitude": n,
             "minlongitude": w, "maxlongitude": e, "orderby": "time-asc"}
        batch = get_with_retry(src["url"], params=q, timeout=300).json()["features"]
        print(f"          {y0}-{y0 + 4}: {len(batch)} events")
        feats.extend(batch)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps({"type": "FeatureCollection", "features": feats}))
    _log({"id": src["id"], "url": src["url"], "file": str(dest.relative_to(ROOT)), "features": len(feats),
          "retrieved_utc": datetime.now(timezone.utc).isoformat(timespec="seconds")})


def dl_macrostrat(src, force):
    """Columns (polygons) intersecting Oregon + the full unit stack for each column."""
    out = RAW / src["id"]
    cols_path, units_path = out / "columns.geojson", out / "units.json"
    if cols_path.exists() and units_path.exists() and not force:
        print(f"  cached  {out.relative_to(ROOT)}")
        return
    out.mkdir(parents=True, exist_ok=True)
    cols = get_with_retry(src["url"] + "/columns", params={"project_id": 1, "format": "geojson_bare",
                                                           "response": "long"}, timeout=300).json()
    w, s, e, n = (-124.75, 41.85, -116.30, 46.40)

    def touches_or(f):
        xs, ys = [], []

        def walk(c):
            if isinstance(c[0], (int, float)):
                xs.append(c[0]); ys.append(c[1])
            else:
                for cc in c:
                    walk(cc)
        walk(f["geometry"]["coordinates"])
        return min(xs) <= e and max(xs) >= w and min(ys) <= n and max(ys) >= s

    feats = [f for f in cols["features"] if f.get("geometry") and touches_or(f)]
    print(f"          {len(feats)} Macrostrat columns touch Oregon")
    cols_path.write_text(json.dumps({"type": "FeatureCollection", "features": feats}))
    units = {}
    for f in feats:
        cid = f["properties"]["col_id"]
        d = get_with_retry(src["url"] + "/units", params={"col_id": cid, "response": "long"}).json()
        units[cid] = d["success"]["data"]
    units_path.write_text(json.dumps(units))
    _log({"id": src["id"], "url": src["url"], "file": str(out.relative_to(ROOT)), "columns": len(feats),
          "retrieved_utc": datetime.now(timezone.utc).isoformat(timespec="seconds")})


HANDLERS = {"file": dl_file, "arcgis": dl_arcgis, "dem": dl_dem, "quakes": dl_quakes,
            "macrostrat": dl_macrostrat}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", nargs="*", help="source ids to download")
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()
    failed = []
    for src in SOURCES:
        if a.only and src["id"] not in a.only:
            continue
        print(f"[{src['group']}] {src['id']}")
        try:
            HANDLERS[src["kind"]](src, a.force)
        except Exception as e:  # keep going; report at the end
            print(f"  FAILED  {e}")
            failed.append((src["id"], str(e)))
    if failed:
        print("\nFailed sources:")
        for i, e in failed:
            print(f"  {i}: {e}")
        sys.exit(1)
    print("\nAll downloads complete.")


if __name__ == "__main__":
    main()
