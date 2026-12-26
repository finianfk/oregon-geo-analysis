"""Shared paths, HTTP helpers and ArcGIS REST paging used by the pipeline scripts."""
from __future__ import annotations

import hashlib
import json
import os
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "config"
DATA = ROOT / "data"
RAW = DATA / "raw"
PROCESSED = DATA / "processed"
WEB = DATA / "web"
DOWNLOAD_LOG = RAW / "_download_log.json"

# Optional contact address sent to data providers so they can reach the project. Kept out of the code:
# set it in your shell, e.g. export GEO_CONTACT_EMAIL="you@example.com". Without it no email is sent.
CONTACT_EMAIL = os.environ.get("GEO_CONTACT_EMAIL", "").strip()
USER_AGENT = f"OregonGeothermalEDA/0.1 (research{'; contact: ' + CONTACT_EMAIL if CONTACT_EMAIL else ''})"

# Oregon bounding box (lon/lat) padded slightly so clipping to the state polygon keeps edge features.
OR_BBOX = (-124.75, 41.85, -116.30, 46.40)
WGS84 = "EPSG:4326"
# NAD83 / Oregon Statewide Lambert in meters: used for lengths, areas, buffers and grids.
OR_LAMBERT_M = "EPSG:2991"

_session: requests.Session | None = None


def session() -> requests.Session:
    global _session
    if _session is None:
        s = requests.Session()
        s.headers.update({"User-Agent": USER_AGENT, **({"From": CONTACT_EMAIL} if CONTACT_EMAIL else {})})
        _session = s
    return _session


def _log(entry: dict) -> None:
    log = json.loads(DOWNLOAD_LOG.read_text()) if DOWNLOAD_LOG.exists() else {}
    log[entry["id"]] = entry
    DOWNLOAD_LOG.parent.mkdir(parents=True, exist_ok=True)
    DOWNLOAD_LOG.write_text(json.dumps(log, indent=2))


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def get_with_retry(url: str, *, params=None, stream=False, timeout=120, tries=4) -> requests.Response:
    last = None
    for i in range(tries):
        try:
            r = session().get(url, params=params, stream=stream, timeout=timeout)
            if r.status_code in (429, 500, 502, 503, 504):
                raise requests.HTTPError(f"{r.status_code} for {r.url}")
            r.raise_for_status()
            return r
        except (requests.ConnectionError, requests.Timeout, requests.HTTPError) as e:
            last = e
            time.sleep(2 ** i * 2)
    raise RuntimeError(f"GET failed after {tries} tries: {url}: {last}")


def download_file(source_id: str, url: str, dest: Path, *, force=False, unzip=True) -> Path:
    """Stream a file to dest (cached). Zips are extracted next to the archive."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and not force:
        print(f"  cached  {dest.relative_to(ROOT)}")
    else:
        print(f"  get     {url}")
        r = get_with_retry(url, stream=True, timeout=600)
        tmp = dest.with_suffix(dest.suffix + ".part")
        with open(tmp, "wb") as f:
            for chunk in r.iter_content(1 << 20):
                f.write(chunk)
        tmp.rename(dest)
        _log({"id": source_id, "url": url, "file": str(dest.relative_to(ROOT)),
              "bytes": dest.stat().st_size, "sha256": sha256(dest),
              "retrieved_utc": datetime.now(timezone.utc).isoformat(timespec="seconds")})
    if unzip and dest.suffix.lower() == ".zip":
        out = dest.with_suffix("")
        if not out.exists() or force:
            with zipfile.ZipFile(dest) as z:
                z.extractall(out)
    return dest


def arcgis_query_geojson(source_id: str, layer_url: str, dest: Path, *, where="1=1",
                         out_fields="*", bbox=None, page_size=None, force=False,
                         max_allowable_offset=None) -> Path:
    """Page through an ArcGIS FeatureServer/MapServer layer and save one GeoJSON in EPSG:4326."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and not force:
        print(f"  cached  {dest.relative_to(ROOT)}")
        return dest
    meta = get_with_retry(layer_url, params={"f": "json"}).json()
    if "error" in meta:
        raise RuntimeError(f"{layer_url}: {meta['error']}")
    page = page_size or min(int(meta.get("maxRecordCount") or 1000), 2000)
    supports_paging = meta.get("advancedQueryCapabilities", {}).get("supportsPagination", True)
    params = {"where": where, "outFields": out_fields, "outSR": 4326, "f": "geojson",
              "returnGeometry": "true"}
    if bbox:
        params.update({"geometry": ",".join(map(str, bbox)), "geometryType": "esriGeometryEnvelope",
                       "inSR": 4326, "spatialRel": "esriSpatialRelIntersects"})
    if max_allowable_offset:
        params["maxAllowableOffset"] = max_allowable_offset
    print(f"  query   {layer_url}  where={where!r}")
    features, offset = [], 0
    count = get_with_retry(layer_url + "/query", params={**params, "returnCountOnly": "true", "f": "json"}).json()
    if count.get("count", page + 1) <= page:  # small result: one plain request (some servers 500 on paging)
        d = get_with_retry(layer_url + "/query", params=params, timeout=300).json()
        if "error" in d:
            raise RuntimeError(f"{layer_url}: {d['error']}")
        features = d.get("features", [])
    elif supports_paging:
        while True:
            p = dict(params, resultOffset=offset, resultRecordCount=page, orderByFields=meta.get("objectIdField") or "")
            if not p["orderByFields"]:
                p.pop("orderByFields")
            d = get_with_retry(layer_url + "/query", params=p, timeout=300).json()
            if "error" in d:
                raise RuntimeError(f"{layer_url}: {d['error']}")
            batch = d.get("features", [])
            features.extend(batch)
            print(f"          {len(features)} features", end="\r")
            exceeded = d.get("exceededTransferLimit") or d.get("properties", {}).get("exceededTransferLimit")
            if not batch or (len(batch) < page and not exceeded):
                break
            offset += len(batch)
    else:  # fall back to object-id chunks
        ids = get_with_retry(layer_url + "/query", params={**params, "returnIdsOnly": "true", "f": "json"}).json()
        oids = sorted(ids.get("objectIds") or [])
        for i in range(0, len(oids), page):
            chunk = oids[i:i + page]
            d = get_with_retry(layer_url + "/query", params={**params, "where": "1=1",
                               "objectIds": ",".join(map(str, chunk))}, timeout=300).json()
            features.extend(d.get("features", []))
    print(f"          {len(features)} features")
    dest.write_text(json.dumps({"type": "FeatureCollection", "features": features}))
    _log({"id": source_id, "url": layer_url, "where": where, "file": str(dest.relative_to(ROOT)),
          "features": len(features), "bytes": dest.stat().st_size,
          "retrieved_utc": datetime.now(timezone.utc).isoformat(timespec="seconds")})
    return dest


def find_one(folder: Path, pattern: str) -> Path:
    hits = sorted(folder.rglob(pattern))
    if not hits:
        raise FileNotFoundError(f"No {pattern} under {folder}")
    return hits[0]
