#!/usr/bin/env python3
"""Potential geothermal sites: score Oregon on what today's plants have in common, then pick candidates.

Each 1 km cell gets five 0-1 scores, built on the characteristics of the existing sites
(Neal Hot Springs, Oregon Tech, Paisley, Hammersley Canyon, the Newberry EGS pilot):

  heat      apparent geothermal gradient (heat grid)            30 °C/km -> 0, 150 °C/km -> 1
  evidence  hot spring (>=60 °C) or <2 Ma vent nearby             2 km -> 1, 30 km -> 0 (cooler springs 60%)
  faults    distance to a mapped fault (fluid pathways)           1 km -> 1, 25 km -> 0
  grid      distance to a >=115 kV line (69 kV lines count 80%)   1 km -> 1, 60 km -> 0
  land      geothermal access class of the land manager          leasable 1 ... closed 0

Suitability = weighted mean (heat .40, grid .20, evidence .15, faults .10, land .15), set to 0 where
geothermal development is closed or needs tribal consent (wilderness, parks, refuges, the Newberry
monument, reservations). The existing plants are scored the same way as a check, and candidates are
local maxima at least as suitable as the operating plants, 25 km apart and 15 km from existing plants.

Outputs (data/web): potential/potential_sites.geojson, potential/suitability_meta.json,
raster/suitability.png (+ layers.json entries). Run after 03_build_web_bundle.py.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import geopandas as gpd
import numpy as np
import rasterio
from PIL import Image
from rasterio.features import rasterize
from rasterio.transform import from_origin
from rasterio.warp import Resampling, reproject
from scipy import ndimage
from shapely.geometry import Point

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.common import CONFIG, OR_LAMBERT_M, PROCESSED, WEB, WGS84  # noqa: E402

RES = 1000.0  # m
WEIGHTS = {"heat": 0.40, "grid": 0.20, "evidence": 0.15, "faults": 0.10, "land": 0.15}
LAND_SCORE = {"leasable": 1.0, "private_negotiation": 0.85, "state_lease": 0.85, "leasable_with_consent": 0.7,
              "unknown": 0.5, "restricted": 0.2, "tribal_consent": 0.0, "closed": 0.0}
MIN_SEPARATION_KM, PLANT_BUFFER_KM, MAX_SITES = 25, 15, 12
POTENTIAL = WEB / "potential"


def ramp(x, good, bad):
    """1 at `good`, 0 at `bad`, linear between (works for either direction)."""
    return np.clip((x - bad) / (good - bad), 0, 1)


def read(name, crs=OR_LAMBERT_M):
    return gpd.read_file(PROCESSED / f"{name}.fgb").to_crs(crs)


def main():
    oregon = read("oregon_boundary")
    x0, y0, x1, y1 = oregon.total_bounds
    W, H = int(np.ceil((x1 - x0) / RES)), int(np.ceil((y1 - y0) / RES))
    T = from_origin(x0, y1, RES, RES)
    shape = (H, W)
    burn = lambda geoms, fill=0, value=1, dtype="uint8", all_touched=False: rasterize(  # noqa: E731
        ((g, value) for g in geoms if g is not None and not g.is_empty), out_shape=shape, transform=T,
        fill=fill, dtype=dtype, all_touched=all_touched)
    inside = burn(oregon.geometry).astype(bool)
    print(f"  grid {W}×{H} cells at {RES / 1000:.0f} km")

    def dist_km(geoms, all_touched=True):
        hit = burn(geoms, all_touched=all_touched).astype(bool)
        return ndimage.distance_transform_edt(~hit) * RES / 1000

    # --- heat: the 5 km gradient grid, resampled to 1 km
    heat = np.full(shape, np.nan, dtype="float32")
    with rasterio.open(PROCESSED / "heat_gradient_5km.tif") as src:
        reproject(rasterio.band(src, 1), heat, dst_transform=T, dst_crs=OR_LAMBERT_M,
                  resampling=Resampling.bilinear, src_nodata=src.nodata, dst_nodata=np.nan)
    s_heat = np.where(np.isnan(heat), 0, ramp(heat, 150, 30))
    # confidence: one shallow well can make a hot spot on the IDW grid, so scale heat by how many
    # wells (>=100 m deep) lie within ~15 km: 3 or more = full confidence
    wells = read("geothermal_wells")
    deep = wells[gpd.pd.to_numeric(wells["depth_m"], errors="coerce") >= 100]
    count = burn(deep.geometry, value=1, dtype="float32", all_touched=True)
    n_wells = ndimage.uniform_filter(count, size=31, mode="constant") * 31 * 31
    s_heat = s_heat * np.clip(n_wells / 3, 0, 1)

    # --- evidence of heat: thermal springs and young (<2 Ma) vents
    springs = read("hot_springs")
    vents = read("volcanic_vents")
    # young_ma is 0 when the age is unknown (about half the vents), so fall back on the named period
    age = "young_ma"
    ma = gpd.pd.to_numeric(vents.get("young_ma"), errors="coerce")
    period = vents.get("youngestag", gpd.pd.Series("", index=vents.index)).fillna("")
    is_young = (ma > 0) & (ma <= 2) | (ma.fillna(0) <= 0) & period.isin(["Holocene", "Recent", "Pleistocene", "Quaternary"])
    young = vents[is_young]
    hot = springs[gpd.pd.to_numeric(springs["temp_c"], errors="coerce") >= 60]
    d_spring, d_vent = dist_km(springs.geometry), dist_km(young.geometry) if len(young) else np.full(shape, 999.0)
    d_hot = dist_km(hot.geometry) if len(hot) else np.full(shape, 999.0)
    s_evid = np.maximum.reduce([ramp(d_hot, 2, 30), 0.6 * ramp(d_spring, 2, 30), ramp(d_vent, 2, 30)])

    # --- faults
    d_fault = dist_km(read("geology_faults").geometry)
    s_fault = ramp(d_fault, 1, 25)

    # --- grid: >= 69 kV lines
    lines = read("transmission_lines")
    hv = lines[gpd.pd.to_numeric(lines["voltage_kv"], errors="coerce") >= 69]
    d_grid = dist_km(hv.geometry)
    hv115 = hv[gpd.pd.to_numeric(hv["voltage_kv"], errors="coerce") >= 115]
    s_grid = np.maximum(ramp(dist_km(hv115.geometry), 1, 60), 0.8 * ramp(d_grid, 1, 60))

    # --- land access (+ hard exclusions)
    land = read("land_ownership")
    codes = {k: i + 1 for i, k in enumerate(LAND_SCORE)}
    land_r = rasterize(((g, codes.get(a, codes["unknown"])) for g, a in zip(land.geometry, land["geothermal_access"])),
                       out_shape=shape, transform=T, fill=codes["private_negotiation"], dtype="uint8")
    lut = np.zeros(len(codes) + 1, dtype="float32")
    for k, i in codes.items():
        lut[i] = LAND_SCORE[k]
    s_land = lut[land_r]
    excluded = np.zeros(shape, bool)
    for name in ("wilderness", "tribal_lands", "newberry_monument"):
        excluded |= burn(read(name).geometry).astype(bool)
    acec = burn(read("blm_acec").geometry).astype(bool)
    s_land = np.where(excluded, 0, np.where(acec, s_land * 0.5, s_land))

    scores = {"heat": s_heat, "evidence": s_evid, "faults": s_fault, "grid": s_grid, "land": s_land}
    suit = sum(WEIGHTS[k] * v for k, v in scores.items())
    suit = np.where((s_land > 0) & inside, suit, 0).astype("float32")

    def sample(arr, x, y):
        c, r = ~T * (x, y)
        r, c = int(np.clip(r, 0, H - 1)), int(np.clip(c, 0, W - 1))
        return float(arr[r, c])

    # --- calibration: score the existing plants
    plants = json.loads((CONFIG / "lookups" / "geothermal_plants.json").read_text())["plants"]
    pts = gpd.GeoSeries([Point(p["lon"], p["lat"]) for p in plants], crs=WGS84).to_crs(OR_LAMBERT_M)
    calib = []
    for p, g in zip(plants, pts):
        calib.append({"id": p["id"], "name": p["name"], "active": p["active"],
                      "suitability": round(sample(suit, g.x, g.y), 3),
                      "scores": {k: round(sample(v, g.x, g.y), 2) for k, v in scores.items()},
                      "gradient_c_per_km": None if np.isnan(sample(heat, g.x, g.y)) else round(sample(heat, g.x, g.y), 1),
                      "km_to_grid": round(sample(d_grid, g.x, g.y), 1), "km_to_fault": round(sample(d_fault, g.x, g.y), 1),
                      "km_to_spring": round(sample(d_spring, g.x, g.y), 1)})
    # land at Newberry is the withdrawn monument edge for some cells; judge feasibility by the operating hydrothermal plants
    ref = [c["suitability"] for c in calib if c["active"] and c["id"] != "newberry" and c["suitability"] > 0]
    threshold = round(min(ref) * 0.95, 3) if ref else 0.6
    for c in calib:
        print(f"  {c['name']:<28} suitability {c['suitability']:.2f}  {c['scores']}")
    print(f"  candidate threshold (95% of the lowest operating plant): {threshold}")

    # --- candidates: local maxima of the smoothed surface
    smooth = ndimage.uniform_filter(suit, size=5)
    peak = (smooth == ndimage.maximum_filter(smooth, size=int(MIN_SEPARATION_KM * 1000 / RES))) & (smooth >= threshold)
    rr, cc = np.nonzero(peak)
    order = np.argsort(-smooth[rr, cc])
    plant_xy = np.array([[g.x, g.y] for g in pts])
    chosen = []
    for i in order:
        x, y = T * (cc[i] + 0.5, rr[i] + 0.5)
        if np.min(np.hypot(*(plant_xy - [x, y]).T)) < PLANT_BUFFER_KM * 1000:
            continue
        if any(np.hypot(x - a, y - b) < MIN_SEPARATION_KM * 1000 for a, b in chosen):
            continue
        chosen.append((x, y))
        if len(chosen) >= MAX_SITES:
            break
    print(f"  {len(chosen)} candidate sites")

    # --- describe each candidate
    cand = gpd.GeoDataFrame(geometry=[Point(x, y) for x, y in chosen], crs=OR_LAMBERT_M)
    cand["rank"] = np.arange(1, len(cand) + 1)
    near = lambda g, df, cols: df.iloc[df.distance(g).argmin()][cols] if len(df) else None  # noqa: E731
    counties = read("counties")
    land_j = gpd.sjoin(cand, land[["manager_name", "geothermal_access", "governing_law", "geometry"]], how="left", predicate="within")
    land_j = land_j[~land_j.index.duplicated()]
    county_j = gpd.sjoin(cand, counties[["NAME", "geometry"]], how="left", predicate="within")
    county_j = county_j[~county_j.index.duplicated()]
    rows = []
    for i, g in enumerate(cand.geometry):
        sp = springs.iloc[springs.distance(g).argmin()]
        ln = hv.iloc[hv.distance(g).argmin()]
        vt = young.iloc[young.distance(g).argmin()] if len(young) else None
        grad = sample(heat, g.x, g.y)
        rows.append({
            "rank": i + 1,
            "suitability": round(sample(smooth, g.x, g.y), 3),
            "scores": {k: round(sample(v, g.x, g.y), 2) for k, v in scores.items()},
            "gradient_c_per_km": None if np.isnan(grad) else round(grad, 1),
            "wells_within_15km": int(round(sample(n_wells, g.x, g.y))),
            "county": None if county_j.iloc[i].isna().get("NAME", True) else county_j.iloc[i]["NAME"],
            "land_manager": land_j.iloc[i].get("manager_name") if isinstance(land_j.iloc[i].get("manager_name"), str) else "Private / unmapped",
            "geothermal_access": land_j.iloc[i].get("geothermal_access") if isinstance(land_j.iloc[i].get("geothermal_access"), str) else "private_negotiation",
            "governing_law": land_j.iloc[i].get("governing_law") if isinstance(land_j.iloc[i].get("governing_law"), str) else "ORS 522; ORS 215/197",
            "nearest_spring": {"name": sp.get("name"), "temp_c": None if gpd.pd.isna(sp.get("temp_c")) else float(sp.get("temp_c")),
                               "km": round(sp.geometry.distance(g) / 1000, 1)},
            "nearest_young_vent": None if vt is None else {"name": vt.get("vent_name"), "age_ma": None if gpd.pd.isna(vt.get(age)) or not vt.get(age) else float(vt.get(age)),
                                                          "km": round(vt.geometry.distance(g) / 1000, 1)},
            "km_to_fault": round(sample(d_fault, g.x, g.y), 1),
            "nearest_line": {"kv": float(ln["voltage_kv"]), "owner": ln.get("OWNER"), "km": round(ln.geometry.distance(g) / 1000, 1)},
        })
    out = gpd.GeoDataFrame(rows, geometry=cand.geometry.values, crs=OR_LAMBERT_M).to_crs(WGS84)
    POTENTIAL.mkdir(parents=True, exist_ok=True)
    feats = [{"type": "Feature", "properties": r, "geometry": {"type": "Point", "coordinates": [round(g.x, 5), round(g.y, 5)]}}
             for r, g in zip(rows, out.geometry)]
    (POTENTIAL / "potential_sites.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": feats}, indent=1))
    meta = {"weights": WEIGHTS, "land_scores": LAND_SCORE, "threshold": threshold, "existing_plants": calib,
            "criteria": {"heat": "Apparent gradient: 30 °C/km scores 0, rising to 1 at 150 °C/km; scaled down where fewer than 3 wells (>=100 m) lie within ~15 km",
                         "evidence": "Hot spring (>=60 °C) or <2 Ma volcanic vent within 2 km scores 1, falling to 0 at 30 km; cooler springs count 60%",
                         "faults": "Mapped fault within 1 km scores 1, falling to 0 at 25 km (OGDC-8 fault coverage is uneven, so this has a low weight)",
                         "grid": ">=115 kV line within 1 km scores 1, falling to 0 at 60 km; 69-100 kV lines count 80%",
                         "land": "Geothermal access class of the land manager; wilderness, tribal lands and the Newberry monument excluded; ACEC halves the score"},
            "caveat": "A screening model from public data, not a resource assessment: it ranks places that look like today's sites. Field work (temperature-gradient wells, geophysics) is needed to confirm any of them."}
    (POTENTIAL / "suitability_meta.json").write_text(json.dumps(meta, indent=1))

    # --- suitability PNG in lon/lat for the map
    bounds4326 = oregon.to_crs(WGS84).total_bounds
    dres = 0.01
    dw, dh = int(np.ceil((bounds4326[2] - bounds4326[0]) / dres)), int(np.ceil((bounds4326[3] - bounds4326[1]) / dres))
    dT = from_origin(bounds4326[0], bounds4326[3], dres, dres)
    s4326 = np.zeros((dh, dw), "float32")
    reproject(suit, s4326, src_transform=T, src_crs=OR_LAMBERT_M, dst_transform=dT, dst_crs=WGS84, resampling=Resampling.bilinear)
    s4326 = ndimage.gaussian_filter(s4326, 1.5)  # display only: soften the 5 km heat-grid blocks
    # stepped copper bands (like contour tints) with a thin darker edge, drawn at 4x for crisp edges
    UP = 4
    s_up = ndimage.zoom(s4326, UP, order=3)
    uh, uw = s_up.shape
    edges = [0.62, 0.75, 0.85, 0.92]
    fills = [(245, 217, 176, 120), (238, 181, 117, 150), (223, 138, 67, 175), (184, 96, 31, 200)]
    band = np.digitize(s_up, edges) - 1  # -1 below the first edge
    rgba = np.zeros((uh, uw, 4), "uint8")
    for k, c in enumerate(fills):
        rgba[band == k] = c
    edge = np.zeros((uh, uw), bool)  # a pixel whose band differs from a neighbour's
    edge[1:, :] |= band[1:, :] != band[:-1, :]
    edge[:, 1:] |= band[:, 1:] != band[:, :-1]
    edge &= band >= 0
    rgba[edge] = (150, 74, 22, 235)
    Image.fromarray(rgba, "RGBA").save(WEB / "raster" / "suitability.png", optimize=True)

    # vector contours of the same bands, so the map can draw them crisply at any zoom
    from skimage import measure
    from shapely.geometry import LineString
    field = np.pad(ndimage.zoom(s4326, 2, order=3), 1, constant_values=0)  # padded so every contour closes
    res2 = dres / 2
    levels = []
    for v in edges:
        rings = []
        for cnt in measure.find_contours(field, v):
            if len(cnt) < 8:
                continue
            lon = bounds4326[0] + (cnt[:, 1] - 1 + 0.5) * res2
            lat = bounds4326[3] - (cnt[:, 0] - 1 + 0.5) * res2
            ls = LineString(np.column_stack([lon, lat])).simplify(0.0015)
            if ls.length < 0.03:
                continue
            rings.append([[round(x, 4), round(y, 4)] for x, y in ls.coords])
        levels.append({"value": v, "rings": rings})
    (POTENTIAL / "suitability_contours.json").write_text(json.dumps({"levels": levels}, separators=(",", ":")))
    print(f"  contours: {sum(len(l['rings']) for l in levels)} rings")

    manifest_path = WEB / "layers.json"
    m = json.loads(manifest_path.read_text())
    m["layers"] = [l for l in m["layers"] if l["id"] not in ("suitability", "potential_sites")]
    m["layers"] += [
        {"id": "suitability", "title": "Geothermal site suitability (screening)", "group": "potential", "file": "raster/suitability.png",
         "bounds": [round(v, 6) for v in (bounds4326[0], bounds4326[3] - dh * dres, bounds4326[0] + dw * dres, bounds4326[3])],
         "meta": "potential/suitability_meta.json", "contours": "potential/suitability_contours.json", "caveat": meta["caveat"]},
        {"id": "potential_sites", "title": "Potential geothermal sites (top candidates)", "group": "potential",
         "file": "potential/potential_sites.geojson", "features": len(feats), "meta": "potential/suitability_meta.json"},
    ]
    m["groups"]["potential"] = "Potential sites (screening model)"
    manifest_path.write_text(json.dumps(m, indent=2))
    for r in rows:
        print(f"  #{r['rank']:<2} {r['suitability']:.2f}  {r['county'] or '?':<10} grad {r['gradient_c_per_km']}  line {r['nearest_line']['kv']:.0f} kV @ {r['nearest_line']['km']} km  {r['land_manager']}")


if __name__ == "__main__":
    main()
