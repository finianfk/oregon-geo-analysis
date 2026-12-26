#!/usr/bin/env python3
"""Geothermal lease pipeline: current BLM leases plus pending and proposed leasing, tiered by how close each is to breaking ground.

Inputs
  data/raw/blm_geothermal_leases/   BLM OR/WA leases (geothermal commodity)
  data/raw/plss_mt_hood_parcels/    PLSS sections for the Aug 2026 Mt. Hood NF sale parcels
  data/processed/newberry_monument  monument outline (for the approximate Newberry consent band)
  config/lookups/geothermal_pipeline.json   hand-curated project status, tiers and sources

Outputs (data/web/pipeline)
  geothermal_leases.geojson    one feature per lease case number, with lease terms, tier and project status
  geothermal_pending.geojson   sold-but-not-issued parcels and land proposed for leasing
  pipeline_meta.json           tiers, unmapped announcements and the as-of date
  (+ layers.json entries). Run after 03_build_web_bundle.py.
"""
from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import geopandas as gpd
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.common import CONFIG, OR_LAMBERT_M, PROCESSED, RAW, WEB, WGS84  # noqa: E402

OUT = WEB / "pipeline"
ACRE_M2 = 4046.8564224
PROD_LABEL = {
    "GEOTHERMAL UNIT AGREEMENT": "Unit agreement",
    "GEOTHERMAL NONCOMPETITIVE CONVERTED LEASE": "Converted lease (pre-2005 law)",
    "GEOTHERMAL COMPETITIVE LEASE POST 2005": "Competitive lease (won at auction)",
    "GEOTHERMAL NONCOMPETITIVE LEASE POST 2005": "Noncompetitive lease",
}


def ms_date(v):
    if v is None or pd.isna(v):
        return None
    return datetime.fromtimestamp(float(v) / 1000, tz=timezone.utc).date().isoformat()


def project_fields(p: dict, tiers: dict) -> dict:
    t = tiers[p["tier"]]
    return {"project_id": p["id"], "project": p["name"], "developer": p.get("developer"), "tier": p["tier"],
            "tier_rank": t["rank"], "tier_label": t["label"], "summary": p["summary"],
            "status": p.get("status", []), "match_note": p.get("match_note"), "geometry_note": p.get("geometry_note"),
            "sources": p.get("sources", [])}


def main():
    cfg = json.loads((CONFIG / "lookups" / "geothermal_pipeline.json").read_text())
    tiers = {t["id"]: t for t in cfg["tiers"]}
    by_lease = {nr: p for p in cfg["projects"] for nr in p.get("lease_numbers", [])}
    oregon = gpd.read_file(PROCESSED / "oregon_boundary.fgb").to_crs(WGS84)

    # --- current BLM leases, one feature per case number
    raw = gpd.read_file(RAW / "blm_geothermal_leases" / "blm_geothermal_leases.geojson").to_crs(WGS84)
    raw = raw[raw.intersects(oregon.union_all())]
    rows = []
    for nr, g in raw.groupby("CSE_NR"):
        f = g.iloc[0]
        p = by_lease.get(nr)
        if p is None:
            print(f"  WARN    lease {nr} has no project in geothermal_pipeline.json; listed as 'leased, no public plan'")
            p = {"id": "unassigned", "name": "BLM geothermal lease", "tier": "leased_quiet",
                 "summary": "No developer plan found for this lease.", "sources": []}
        clean = lambda v: v.strip() if isinstance(v, str) and v.strip() else None
        holder = clean(f.get("CSE_NM")) if clean(f.get("CSE_NM")) and "LEASE" not in f["CSE_NM"] else None
        rows.append({
            "lease_number": nr, "legacy_number": (f.get("LEG_CSE_NR") or "").replace("  ", " ").strip() or None,
            "case_name": clean(f.get("CSE_NM")), "unit_name": clean(f.get("CSE_NM_MLRS")), "holder": holder,
            "lease_type": PROD_LABEL.get(f.get("BLM_PROD"), (f.get("BLM_PROD") or "").title()),
            "disposition": f.get("CSE_DISP"), "effective": ms_date(f.get("CSE_DISP_DT")), "expires": ms_date(f.get("CSE_EXP_DT")),
            "acres": round(float(g["GIS_ACRES"].sum()), 1), "blm_office": f.get("BLM_ORG_CD"),
            **project_fields(p, tiers), "geometry": g.union_all(),
        })
    leases = gpd.GeoDataFrame(rows, crs=WGS84)
    # a lease's effective date can be missing or recorded as its expiry; drop the obviously wrong ones
    leases.loc[leases["effective"] == leases["expires"], "effective"] = None

    # --- pending / proposed
    pend = []
    sec = gpd.read_file(RAW / "plss_mt_hood_parcels" / "plss_mt_hood_parcels.geojson").to_crs(WGS84)
    for p in cfg["projects"]:
        for parcel in p.get("parcels", []):
            pick = pd.concat([sec[(sec.PLSSID == tw) & sec.FRSTDIVNO.isin(ss)] for tw, ss in parcel["plss"].items()])
            want = sum(len(s) for s in parcel["plss"].values())
            if pick.FRSTDIVNO.nunique() + pick.PLSSID.nunique() - 1 < want - 1:
                print(f"  WARN    {parcel['lease_number']}: found {len(pick)} of {want} sections")
            pend.append({"lease_number": parcel["lease_number"], "acres": parcel["acres"], "pending": True,
                         **project_fields(p, tiers), "geometry": pick.union_all()})
        if "approx_area" in p:
            mon = gpd.read_file(PROCESSED / f"{p['approx_area']['around']}.fgb").to_crs(OR_LAMBERT_M).union_all()
            taken = leases.to_crs(OR_LAMBERT_M).union_all()
            target = p["approx_area"]["acres"] * ACRE_M2
            lo, hi = 0.0, 20000.0
            for _ in range(40):  # widen the band until its area outside the monument and leases matches the target
                mid = (lo + hi) / 2
                band = mon.buffer(mid).difference(mon).difference(taken)
                lo, hi = (mid, hi) if band.area < target else (lo, mid)
            band = gpd.GeoSeries([band], crs=OR_LAMBERT_M)
            print(f"  approx  {p['name']}: {band.area.iloc[0] / ACRE_M2:,.0f} acres = band {mid / 1000:.2f} km wide")
            pend.append({"lease_number": None, "acres": p["approx_area"]["acres"], "pending": True, "approximate": True,
                         **project_fields(p, tiers), "geometry": band.to_crs(WGS84).iloc[0]})
    pending = gpd.GeoDataFrame(pend, crs=WGS84)

    OUT.mkdir(parents=True, exist_ok=True)
    for name, gdf in (("geothermal_leases", leases), ("geothermal_pending", pending)):
        gdf = gdf.copy()
        gdf["geometry"] = gdf.geometry.simplify(0.0002, preserve_topology=True)
        for c in ("status", "sources"):
            gdf[c] = gdf[c].apply(json.dumps)
        path = OUT / f"{name}.geojson"
        gj = json.loads(gdf.to_json(drop_id=True))
        for f in gj["features"]:  # store lists as real JSON arrays
            for c in ("status", "sources"):
                f["properties"][c] = json.loads(f["properties"][c])
        path.write_text(json.dumps(gj))
        print(f"  wrote   {path.relative_to(WEB.parents[1])}  ({len(gdf)} features)")
    meta = {"as_of": cfg["as_of"], "about": cfg["about"], "tiers": cfg["tiers"], "unmapped": cfg["unmapped"],
            # animated drilling cards for projects with a curated profile (e.g. Quaise's millimeter-wave well)
            "drill_profiles": {p["id"]: p["drill_profile"] for p in cfg["projects"] if p.get("drill_profile")}}
    (OUT / "pipeline_meta.json").write_text(json.dumps(meta, indent=2))

    manifest_path = WEB / "layers.json"
    m = json.loads(manifest_path.read_text())
    m["groups"]["pipeline"] = "Geothermal leasing pipeline"
    m["layers"] = [l for l in m["layers"] if l["id"] not in ("geothermal_leases", "geothermal_pending")]
    m["layers"] += [
        {"id": "geothermal_leases", "title": "Geothermal leases by likelihood of ground-breaking", "group": "pipeline",
         "file": "pipeline/geothermal_leases.geojson", "features": len(leases),
         "style": {"type": "fill", "color_by": "tier"}, "sources": ["blm_geothermal_leases"]},
        {"id": "geothermal_pending", "title": "Pending and proposed geothermal leasing", "group": "pipeline",
         "file": "pipeline/geothermal_pending.geojson", "features": len(pending),
         "style": {"type": "fill", "color_by": "tier", "dashed": True}, "sources": ["plss_mt_hood_parcels"]},
    ]
    manifest_path.write_text(json.dumps(m, indent=2))
    for _, r in pd.concat([leases, pending]).sort_values("tier_rank").iterrows():
        print(f"  {r['tier_label']:<30} {r['lease_number'] or '(approx)':<15} {r['acres']:>9,.0f} ac  {r['project']}")


if __name__ == "__main__":
    main()
