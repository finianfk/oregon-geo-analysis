#!/usr/bin/env python3
"""Investment and development context: grid-connection requests, heat at depth, sage-grouse habitat, money and jobs.

Inputs
  data/raw/bpa_interconnection_queue/   BPA Interconnection Request Queue (xlsx)
  data/raw/stanford_temp_{3,5}km/       Stanford Thermal Earth Model points (0.045° grid)
  data/raw/sage_grouse_hma/             BLM OR sage-grouse habitat management areas
  config/lookups/investment.json        curated timeline, jobs and local-revenue facts (with sources)
  data/web/pipeline, data/web/plants    lease pipeline and plant profiles (for the summary numbers)

Outputs (data/web/investment)
  interconnection_queue.json / .geojson   every geothermal request in Oregon (+ points where the connection point is known)
  temp_at_depth.json                      3 and 5 km temperature grids for card lookups
  raster/temp_3km.png, raster/temp_5km.png
  sage_grouse.geojson
  investment.json                         summary numbers + curated facts for the investment panel
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
from PIL import Image
from shapely.geometry import Point
from shapely.prepared import prep

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.common import CONFIG, PROCESSED, RAW, WEB, WGS84  # noqa: E402

OUT = WEB / "investment"
# connection points named in BPA's queue -> substation lookups (name or city in the HIFLD substation layer)
POI_MATCH = [("la pine", ("CITY", "LA PINE")), ("lapine", ("CITY", "LA PINE")), ("ponderosa", ("NAME", "PONDEROSA"))]
INFERNO = [(0, 0, 4), (87, 16, 110), (188, 55, 84), (249, 142, 9), (252, 255, 164)]


def ramp(t):
    t = np.clip(t, 0, 1) * (len(INFERNO) - 1)
    i = np.minimum(t.astype(int), len(INFERNO) - 2)
    f = (t - i)[..., None]
    a, b = np.array(INFERNO)[i], np.array(INFERNO)[i + 1]
    return (a + (b - a) * f).astype(np.uint8)


def queue(oregon) -> tuple[list, gpd.GeoDataFrame]:
    path = next((RAW / "bpa_interconnection_queue").glob("*.xlsx"))
    df = pd.read_excel(path, header=5)
    df.columns = [" ".join(str(c).split()) for c in df.columns]
    fuel = [c for c in df.columns if c.startswith("Fuel Source")]
    geo = df[df[fuel].apply(lambda r: r.astype(str).str.contains("geotherm", case=False).any(), axis=1)]
    geo = geo[geo["State"].astype(str).str.strip().str.upper() == "OR"]
    col = lambda prefix: next(c for c in df.columns if c.startswith(prefix))
    subs = gpd.read_file(PROCESSED / "substations.fgb").to_crs(WGS84)
    rows, pts = [], []
    for _, r in geo.iterrows():
        poi = str(r.get(col("Point of Interconnection")) or "").strip()
        poi = "" if poi.lower() == "nan" else poi
        rec = {
            "request": str(r["Request Number"]).strip(), "requested": pd.Timestamp(r["Request Date"]).date().isoformat(),
            "project": None if pd.isna(r.get("Project Name")) else str(r["Project Name"]).strip(),
            "requestor": None if pd.isna(r.get("Requestor")) else str(r["Requestor"]).strip(),
            "county": str(r["County"]).strip().title(), "status": str(r["Status"]).strip().title(),
            "mw": float(r[col("Nameplate MW Total")]),
            "in_service": None if pd.isna(r[col("Original Requested In-Ser")]) else pd.Timestamp(r[col("Original Requested In-Ser")]).date().isoformat(),
            "poi": poi or None, "utility": "BPA",
        }
        rec["active"] = rec["status"].upper() not in ("WITHDRAWN", "COMPLETED", "IN SERVICE")
        # the 2002 Calpine requests are Medicine Lake (California) plants that would connect on BPA's Malin line
        if rec["project"] in ("Telephone Flat", "Fourmile Hill"):
            rec["note"] = "Plant site in California's Medicine Lake Highlands; BPA lists the Oregon connection county."
        hit = next((m for k, m in POI_MATCH if k in poi.lower()), None)
        if hit:
            cand = subs[subs[hit[0]].astype(str).str.upper() == hit[1]]
            if len(cand):
                best = cand.sort_values(["max_volt_kv", "n_lines"], ascending=False).iloc[0]
                rec["mapped_to"] = f"{str(best['NAME']).title()} substation ({best['CITY'].title()})"
                pts.append({**rec, "geometry": best.geometry})
        rows.append(rec)
    rows.sort(key=lambda d: d["requested"], reverse=True)
    pts = gpd.GeoDataFrame(pts, crs=WGS84) if pts else gpd.GeoDataFrame(columns=["geometry"], crs=WGS84)
    return rows, pts


def temps(oregon):
    out, grids = {}, {}
    shape = prep(oregon)
    for d in (3, 5):
        g = gpd.read_file(RAW / f"stanford_temp_{d}km" / f"stanford_temp_{d}km.geojson").to_crs(WGS84)
        x, y, t = g.geometry.x.to_numpy(), g.geometry.y.to_numpy(), g["T"].to_numpy(float)
        step = 0.045
        x0, y1 = x.min(), y.max()
        W, H = int(round((x.max() - x0) / step)) + 1, int(round((y1 - y.min()) / step)) + 1
        grid = np.full((H, W), np.nan)
        grid[np.round((y1 - y) / step).astype(int), np.round((x - x0) / step).astype(int)] = t
        grids[d] = grid
        out[f"{d}km"] = {"min": float(np.nanmin(t)), "max": float(np.nanmax(t))}
        meta = dict(x0=float(x0), y1=float(y1), step=step, W=W, H=H)
    # PNG overlays on a shared colour scale so the two depths compare
    lo, hi = 75.0, 300.0
    lon = meta["x0"] + np.arange(meta["W"]) * meta["step"]
    lat = meta["y1"] - np.arange(meta["H"]) * meta["step"]
    inside = np.array([[shape.contains(Point(a, b)) for a in lon] for b in lat])
    (WEB / "raster").mkdir(exist_ok=True)
    for d, grid in grids.items():
        rgb = ramp((grid - lo) / (hi - lo))
        alpha = np.where(np.isnan(grid) | ~inside, 0, 255).astype(np.uint8)
        Image.fromarray(np.dstack([rgb, alpha]), "RGBA").save(WEB / "raster" / f"temp_{d}km.png")
    half = meta["step"] / 2
    bounds = [meta["x0"] - half, meta["y1"] - (meta["H"] - 1) * meta["step"] - half, meta["x0"] + (meta["W"] - 1) * meta["step"] + half, meta["y1"] + half]
    lookup = {**meta, "domain": [lo, hi], "bounds": bounds,
              "t3": [None if np.isnan(v) else int(round(v)) for v in grids[3].ravel()],
              "t5": [None if np.isnan(v) else int(round(v)) for v in grids[5].ravel()],
              "citation": "Stanford Thermal Earth Model (Aljubran & Horne 2024), ~4 km grid", "url": "https://data.openei.org/submissions/7669"}
    return lookup, out


def main():
    cfg = json.loads((CONFIG / "lookups" / "investment.json").read_text())
    oregon = gpd.read_file(PROCESSED / "oregon_boundary.fgb").to_crs(WGS84).union_all()
    OUT.mkdir(parents=True, exist_ok=True)

    q, qpts = queue(oregon)
    (OUT / "interconnection_queue.json").write_text(json.dumps(q, indent=1))
    (OUT / "interconnection_queue.geojson").write_text(qpts.to_json(drop_id=True) if len(qpts) else '{"type":"FeatureCollection","features":[]}')
    active = [r for r in q if r["active"]]
    print(f"  queue   {len(q)} Oregon geothermal requests in BPA's queue, {len(active)} active ({sum(r['mw'] for r in active):.1f} MW); {len(qpts)} mapped")

    lookup, trange = temps(oregon)
    (OUT / "temp_at_depth.json").write_text(json.dumps(lookup))
    print(f"  temps   3 km {trange['3km']['min']:.0f}-{trange['3km']['max']:.0f} °C, 5 km {trange['5km']['min']:.0f}-{trange['5km']['max']:.0f} °C")

    sg = gpd.read_file(RAW / "sage_grouse_hma" / "sage_grouse_hma.geojson").to_crs(WGS84)
    sg["geometry"] = sg.geometry.make_valid().buffer(0)  # the source has a few self-intersecting rings
    sg = sg.dissolve("HMA").reset_index()[["HMA", "geometry"]]
    sg["geometry"] = sg.geometry.simplify(0.002, preserve_topology=True)
    sg["label"] = sg["HMA"].map({"PHMA": "Priority habitat (PHMA)", "GHMA": "General habitat (GHMA)"})
    (OUT / "sage_grouse.geojson").write_text(sg.to_json(drop_id=True))
    acres = sg.to_crs("EPSG:2991").area / 4046.86
    print("  sage    " + ", ".join(f"{h} {a / 1e6:.1f}M acres" for h, a in zip(sg["HMA"], acres)))

    # --- summary numbers for the panel
    plants = json.loads((WEB / "plants" / "geothermal_plants.json").read_text())["plants"]
    leases = json.loads((WEB / "pipeline" / "geothermal_leases.geojson").read_text())["features"]
    pending = json.loads((WEB / "pipeline" / "geothermal_pending.geojson").read_text())["features"]
    operating = [p for p in plants if str(p.get("status", "")).startswith("Operating")]
    op_mw = round(sum(p.get("capacity_mw") or 0 for p in operating), 2)
    tl = cfg["timeline"]
    usd = lambda kind: sum(e.get("usd", 0) for e in tl if e["kind"] == kind)
    rot = cfg["jobs"]["rule_of_thumb"]
    q_mw = sum(r["mw"] for r in active)
    split = cfg["local_revenue"]["federal_split"]
    sales = [e for e in tl if e["kind"] == "lease"]
    summary = {
        "operating_mw": op_mw,
        "operating_plants": [f"{p['name']} ({p.get('capacity_mw')} MW)" for p in operating],
        "leased_acres": round(sum(f["properties"]["acres"] for f in leases)),
        "pending_acres": round(sum(f["properties"]["acres"] for f in pending if f["properties"].get("lease_number"))),
        "proposed_acres": round(sum(f["properties"]["acres"] for f in pending if not f["properties"].get("lease_number"))),
        "queue_active_mw": q_mw, "queue_active_n": len(active),
        "lease_bids_usd": usd("lease"), "private_usd": usd("private"), "public_usd": usd("public"),
        "lease_county_share_usd": round(usd("lease") * split["county"]), "lease_state_share_usd": round(usd("lease") * split["state"]),
        "est_permanent_jobs_queue": round(q_mw * rot["permanent_per_mw"]),
        "est_construction_person_years_queue": round(q_mw * rot["construction_person_years_per_mw"]),
        "bid_per_acre": [{"date": e["date"], "label": e["label"], "usd_per_acre": None} for e in sales],
    }
    acres_by_sale = {"2025-07": 5235, "2026-08": 9622}
    for b in summary["bid_per_acre"]:
        e = next(x for x in sales if x["date"] == b["date"])
        b["usd_per_acre"] = round(e["usd"] / acres_by_sale[b["date"]]) if b["date"] in acres_by_sale else None
    (OUT / "investment.json").write_text(json.dumps({**cfg, "summary": summary, "queue": q,
                                                      "temp_ranges": trange}, indent=1))
    print("  summary " + json.dumps({k: v for k, v in summary.items() if k not in ("bid_per_acre", "operating_plants")}))

    m_path = WEB / "layers.json"
    m = json.loads(m_path.read_text())
    m["groups"]["investment"] = "Investment & development context"
    ids = ("interconnection_queue", "temp_3km", "temp_5km", "sage_grouse")
    m["layers"] = [l for l in m["layers"] if l["id"] not in ids]
    m["layers"] += [
        {"id": "interconnection_queue", "title": "Geothermal grid-connection requests (BPA)", "group": "investment",
         "file": "investment/interconnection_queue.geojson", "features": len(qpts), "style": {"type": "point"}, "sources": ["bpa_interconnection_queue"]},
        {"id": "temp_3km", "title": "Temperature at 3 km (Stanford)", "group": "investment", "file": "raster/temp_3km.png",
         "bounds": lookup["bounds"], "domain": lookup["domain"], "sources": ["stanford_temp_3km"]},
        {"id": "temp_5km", "title": "Temperature at 5 km (Stanford)", "group": "investment", "file": "raster/temp_5km.png",
         "bounds": lookup["bounds"], "domain": lookup["domain"], "sources": ["stanford_temp_5km"]},
        {"id": "sage_grouse", "title": "Sage-grouse habitat (BLM PHMA/GHMA)", "group": "investment", "file": "investment/sage_grouse.geojson",
         "features": len(sg), "style": {"type": "fill"}, "sources": ["sage_grouse_hma"]},
    ]
    m_path.write_text(json.dumps(m, indent=2))


if __name__ == "__main__":
    main()
