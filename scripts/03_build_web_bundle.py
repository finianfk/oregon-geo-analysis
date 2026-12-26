"""Step 3: package data/processed into data/web, the files the interactive 3D map loads.

Outputs (all EPSG:4326 / WGS84 lon-lat):
  data/web/vector/<layer>.geojson     simplified, 5-decimal coordinates, trimmed attributes
  data/web/raster/terrain_rgb.png     Mapbox Terrain-RGB encoded DEM (for deck.gl TerrainLayer / MapLibre)
  data/web/raster/hillshade.png       grayscale hillshade for a stylized base
  data/web/raster/heat_gradient.png   colorized apparent-gradient overlay (+ transparent outside Oregon)
  data/web/subsurface/*.json          layer stacks and the Newberry 3D well path
  data/web/layers.json                manifest: every layer's file, group, style hints, tooltip fields, citation

Usage:
    .venv/bin/python scripts/03_build_web_bundle.py
"""
from __future__ import annotations

import json
import shutil
import sys
from datetime import date
from pathlib import Path

import geopandas as gpd
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from config.sources import BY_ID  # noqa: E402
from scripts.common import PROCESSED, WEB, WGS84  # noqa: E402

VEC, RAS, SUB = WEB / "vector", WEB / "raster", WEB / "subsurface"
ROOT_DIR = Path(__file__).resolve().parents[1]
# Big statewide polygon/line layers get 4-decimal coordinates (~10 m), everything else 5 (~1 m).
LOW_PRECISION = {"geology_units_web", "geology_faults", "land_ownership"}

# simplify tolerance is in degrees (0.0005 deg ~ 45 m at Oregon's latitude)
# style: hints only; the map app decides the final look.
LAYERS = [
    # id, title, group, sources, simplify, tooltip fields, style
    ("oregon_boundary", "Oregon boundary", "base", ["census_states"], 0.0005, ["NAME"],
     {"type": "line", "color": "#ffffff", "width": 2}),
    ("counties", "Counties", "base", ["census_counties"], 0.0005, ["NAME"],
     {"type": "line", "color": "#bbbbbb", "width": 0.5}),
    ("population_centers", "Population centers", "population", ["census_places", "census_place_pop"], 0,
     ["NAME", "pop_2024", "size_class"],
     {"type": "point", "color": "#f5f5f5", "size_by": "pop_2024", "size_scale": "sqrt"}),
    ("population_places", "Census place boundaries", "population", ["census_places", "census_place_pop"], 0.0003,
     ["NAMELSAD", "pop_2024"], {"type": "fill", "color": "#e0e0e0", "opacity": 0.25}),
    ("roads", "Primary & secondary roads", "roads", ["tiger_roads"], 0.0003, ["FULLNAME", "road_class"],
     {"type": "line", "color_by": "road_class",
      "categories": {"Interstate/primary": "#ffd166", "Secondary (US/State highway)": "#cfcfcf"}}),
    ("transmission_lines", "Transmission lines", "grid", ["transmission_lines"], 0.0002,
     ["OWNER", "voltage_kv", "volt_band", "STATUS", "typical_capacity_mw",
      "new_line_cost_musd_per_mile_low", "new_line_cost_musd_per_mile_high", "interconnect_note"],
     {"type": "line", "color_by": "voltage_kv", "ramp": "plasma", "width_by": "voltage_kv"}),
    ("substations", "Substations", "grid", ["substations"], 0, ["NAME", "max_volt_kv", "n_lines", "STATUS"],
     {"type": "point", "color": "#ff6b6b"}),
    ("power_plants", "Power plants (all fuels)", "grid", ["power_plants"], 0, ["NAME", "TYPE", "STATUS"],
     {"type": "point", "color_by": "TYPE"}),
    ("energy_corridors", "Sec. 368 energy corridors", "grid", ["energy_corridors"], 0.0003,
     ["Name", "DesigUse", "WidthFeet", "Sec368Status"], {"type": "fill", "color": "#9b5de5", "opacity": 0.3}),
    ("land_ownership", "Land manager & geothermal access", "land", ["land_ownership"], 0.0004,
     ["manager_name", "geothermal_access", "governing_law", "notes", "area_km2"],
     {"type": "fill", "color_by": "geothermal_access", "opacity": 0.45, "categories": {
         "leasable": "#2a9d8f", "leasable_with_consent": "#8ab17d", "state_lease": "#e9c46a",
         "private_negotiation": "#f4a261", "tribal_consent": "#b5838d", "restricted": "#9d8189",
         "closed": "#e63946", "unknown": "#6c757d"}}),
    ("blm_geothermal_leases", "BLM geothermal leases", "land", ["blm_geothermal_leases"], 0.0001,
     ["CSE_NR", "CSE_NM", "CSE_DISP", "CSE_EXP_DT", "GIS_ACRES"],
     {"type": "fill", "color": "#ff9f1c", "opacity": 0.6, "outline": "#ffbf69"}),
    ("blm_acec", "BLM Areas of Critical Environmental Concern", "land", ["blm_acec"], 0.0003,
     ["ACEC_NAME", "LUP_NAME", "GIS_ACRES"], {"type": "fill", "color": "#c77dff", "opacity": 0.3}),
    ("wilderness", "Wilderness (closed to leasing)", "land", ["wilderness"], 0.0003,
     ["NAME", "Agency", "Designated", "governing_law"], {"type": "fill", "color": "#e63946", "opacity": 0.35}),
    ("tribal_lands", "Tribal lands", "land", ["tribal_lands"], 0.0003, ["NAMELSAD", "geothermal_access"],
     {"type": "fill", "color": "#b5838d", "opacity": 0.35}),
    ("usfs_geothermal_areas", "USFS geothermal areas (KGRAs)", "land", ["usfs_geothermal_areas"], 0.0001,
     ["areaname", "gis_acres"], {"type": "fill", "color": "#fb8500", "opacity": 0.4}),
    ("hot_springs", "Thermal springs", "geothermal", ["gtilo"], 0,
     ["name", "temp_c", "flow_lpm", "spring_class", "county", "report_url"],
     {"type": "point", "color_by": "temp_c", "ramp": "inferno", "domain": [10, 100]}),
    ("geothermal_wells", "Geothermal & temperature wells", "geothermal", ["gtilo"], 0,
     ["well_name", "operator", "well_type", "depth_m", "max_temp_c", "gradient_c_per_km", "report_url"],
     {"type": "point", "color_by": "gradient_c_per_km", "ramp": "inferno", "domain": [20, 150],
      "extrude": "depth_m"}),
    ("heat_gradient_points", "Apparent geothermal gradient (IDW, 5 km)", "geothermal", ["gtilo"], 0,
     ["gradient_c_per_km", "temp_at_1km_c", "temp_at_3km_c", "nearest_well_km"],
     {"type": "grid", "cell_size_m": 5000, "color_by": "gradient_c_per_km", "ramp": "inferno",
      "domain": [20, 150], "caveat": "Interpolated from shallow wells; exploratory only."}),
    ("volcanic_vents", "Volcanic vents", "geothermal", ["dogami_vents"], 0,
     ["vent_name", "feat_type", "mat_comp", "youngestag", "young_ma", "oldestage", "old_ma", "geol_unit",
      "descriptio", "vent_elev", "elev_ft_m", "loc_uncert"],
     {"type": "point", "color": "#ff4d00", "icon": "triangle"}),
    ("geothermal_power_plants", "Geothermal power plants (DOGAMI 2012)", "geothermal", ["dogami_geo_power_plants"], 0,
     ["plantname", "planttype", "owner", "status", "capacity_m", "fluidtemp", "notes"],
     {"type": "point", "color": "#00f5d4", "icon": "star"}),
    ("geothermal_direct_use", "Geothermal direct-use sites", "geothermal", ["dogami_direct_use"], 0,
     ["name", "heatapplic", "capacity", "capacityun", "energyuse", "energyuseu", "flow", "flowunits"],
     {"type": "point", "color": "#fee440"}),
    ("earthquakes", "Earthquakes M2+ since 1980", "geothermal", ["earthquakes"], 0,
     ["mag", "magType", "place", "time_utc", "depth_km"],
     {"type": "point", "color_by": "depth_km", "size_by": "mag", "z_from": "-depth_km"}),
    ("geology_units_web", "Geologic units (OGDC-8)", "geology", ["ogdc8"], 0,
     ["ThematicRockType", "ThematicAge", "ThematicLithology", "lith_class", "young_volcanic", "area_km2"],
     {"type": "fill", "color_by": "lith_class", "opacity": 0.6, "categories": {
         "volcanic - basalt/andesite": "#5a189a", "volcanic - silicic (rhyolite/dacite/tuff)": "#c9184a",
         "volcaniclastic": "#ff758f", "intrusive": "#e85d04", "sedimentary - unconsolidated": "#ffe8a3",
         "sedimentary - consolidated": "#d4a373", "metamorphic": "#2d6a4f", "other/unknown": "#adb5bd"},
      "note": "Merged by rock type/age/lithology for the web; full 120k-polygon detail is in data/processed/geology_units.fgb"}),
    ("geology_faults", "Mapped faults (OGDC-8)", "geology", ["ogdc8"], 0.0006,
     ["Type", "ExistenceConfidence", "IsConcealed", "Label"],
     {"type": "line", "color": "#000000", "width": 0.8}),
    ("subsurface_column_polygons", "Stratigraphic column areas (Macrostrat)", "subsurface",
     ["macrostrat_columns"], 0.001, ["col_id", "col_name"], {"type": "line", "color": "#90e0ef"}),
    ("newberry_site", "Newberry EGS site (well 55-29)", "newberry", ["newberry_5529_deviation"], 0,
     ["name", "type", "wellhead_elev_m"], {"type": "point", "color": "#00f5d4", "icon": "star", "highlight": True}),
    ("newberry_well_5529_path", "Well 55-29 trajectory (3D)", "newberry", ["newberry_5529_deviation"], 0,
     ["name", "total_depth_tvd_m", "wellhead_elev_m"], {"type": "line3d", "color": "#00f5d4", "width": 4}),
    ("newberry_area_wells", "Wells within 25 km of Newberry", "newberry", ["gtilo"], 0,
     ["well_name", "operator", "depth_m", "max_temp_c", "gradient_c_per_km"],
     {"type": "point", "color_by": "max_temp_c", "ramp": "inferno", "extrude": "depth_m"}),
    ("newberry_monument", "Newberry National Volcanic Monument", "newberry", ["usfs_designated_areas"], 0.0001,
     ["areaname", "areatype", "gis_acres"], {"type": "fill", "color": "#e63946", "opacity": 0.25}),
    ("newberry_kgra", "Newberry Caldera KGRA", "newberry", ["usfs_geothermal_areas"], 0.0001,
     ["areaname", "gis_acres"], {"type": "fill", "color": "#fb8500", "opacity": 0.35}),
]

GROUPS = {
    "base": "Base map", "population": "Population centers", "roads": "Roads",
    "grid": "Electric grid", "land": "Land use, claims & law", "geothermal": "Heat & geothermal indicators",
    "geology": "Rock layers (surface geology)", "subsurface": "Subsurface layers (depth & temperature)",
    "newberry": "Newberry EGS site",
}


def write_vector(lid, simplify, fields) -> dict | None:
    src = PROCESSED / f"{lid}.fgb"
    if not src.exists():
        print(f"  MISSING {src.name}")
        return None
    g = gpd.read_file(src).to_crs(WGS84)
    if simplify and g.geom_type.str.contains("Polygon|Line").any():
        g["geometry"] = g.geometry.simplify(simplify, preserve_topology=True)
        g = g[~g.geometry.is_empty]
    if fields:
        g = g[[c for c in fields if c in g.columns] + ["geometry"]]
    for c in g.select_dtypes("float").columns:
        g[c] = g[c].round(3)
    VEC.mkdir(parents=True, exist_ok=True)
    out = VEC / f"{lid}.geojson"
    g.to_file(out, driver="GeoJSON", COORDINATE_PRECISION=4 if lid in LOW_PRECISION else 5, RFC7946="YES")
    gtypes = sorted(set(g.geom_type))
    return {"file": f"vector/{out.name}", "features": len(g), "bytes": out.stat().st_size,
            "geometry": gtypes, "bounds": [round(v, 4) for v in g.total_bounds], "fields": [c for c in g.columns if c != "geometry"]}


def write_rasters() -> list[dict]:
    import rasterio
    from rasterio.warp import Resampling, calculate_default_transform, reproject
    from PIL import Image

    RAS.mkdir(parents=True, exist_ok=True)
    entries = []
    # --- terrain-RGB + hillshade
    with rasterio.open(PROCESSED / "terrain_dem.tif") as src:
        z = src.read(1).astype("float64")
        b = src.bounds
        res_x, res_y = src.res
    nod = z <= -9999
    zz = np.where(nod, 0, z)
    v = np.round((zz + 10000) / 0.1).astype(np.int64)  # Mapbox Terrain-RGB: h = -10000 + (R*65536+G*256+B)*0.1
    rgba = np.dstack([(v >> 16) & 255, (v >> 8) & 255, v & 255, np.where(nod, 0, 255)]).astype("uint8")
    Image.fromarray(rgba, "RGBA").save(RAS / "terrain_rgb.png", optimize=True)
    # hillshade (sun from NW, 45 deg); convert degree pixel size to meters at mid-latitude
    lat = np.deg2rad((b.top + b.bottom) / 2)
    dx, dy = res_x * 111_320 * np.cos(lat), res_y * 110_540
    gy, gx = np.gradient(zz, dy, dx)
    slope = np.arctan(np.hypot(gx, gy))
    aspect = np.arctan2(-gx, gy)
    az, alt = np.deg2rad(315), np.deg2rad(45)
    hs = np.sin(alt) * np.cos(slope) + np.cos(alt) * np.sin(slope) * np.cos(az - aspect)
    hs = np.clip(hs * 255, 0, 255).astype("uint8")
    Image.fromarray(np.dstack([hs, hs, hs, np.where(nod, 0, 255).astype("uint8")]), "RGBA") \
        .save(RAS / "hillshade.png", optimize=True)
    bounds = [round(b.left, 6), round(b.bottom, 6), round(b.right, 6), round(b.top, 6)]
    valid = z[~nod]
    entries.append({"id": "terrain", "title": "Terrain (3DEP, ~250 m)", "group": "base",
                    "file": "raster/terrain_rgb.png", "encoding": "mapbox-terrain-rgb",
                    "elevation_decoder": {"rScaler": 6553.6, "gScaler": 25.6, "bScaler": 0.1, "offset": -10000},
                    "bounds": bounds, "width": z.shape[1], "height": z.shape[0],
                    "elev_range_m": [float(valid.min()), float(valid.max())], "sources": ["dem_3dep"]})
    entries.append({"id": "hillshade", "title": "Hillshade", "group": "base", "file": "raster/hillshade.png",
                    "bounds": bounds, "sources": ["dem_3dep"]})

    # --- heat gradient overlay, reprojected to WGS84
    with rasterio.open(PROCESSED / "heat_gradient_5km.tif") as src:
        tf, w, h = calculate_default_transform(src.crs, WGS84, src.width, src.height, *src.bounds)
        dst = np.full((h, w), -9999, "float32")
        reproject(src.read(1), dst, src_transform=src.transform, src_crs=src.crs, dst_transform=tf,
                  dst_crs=WGS84, resampling=Resampling.bilinear, src_nodata=-9999, dst_nodata=-9999)
    lo, hi = 20.0, 150.0
    t = np.clip((dst - lo) / (hi - lo), 0, 1)
    stops = np.array([[0, 0, 4], [87, 16, 110], [188, 55, 84], [249, 142, 9], [252, 255, 164]], float)  # inferno
    idx = t * (len(stops) - 1)
    i0 = np.floor(idx).astype(int).clip(0, len(stops) - 2)
    f = (idx - i0)[..., None]
    rgb = (stops[i0] * (1 - f) + stops[i0 + 1] * f).astype("uint8")
    alpha = np.where(dst <= -9999, 0, 190).astype("uint8")
    Image.fromarray(np.dstack([rgb, alpha]), "RGBA").save(RAS / "heat_gradient.png", optimize=True)
    left, top = tf.c, tf.f
    hb = [round(left, 6), round(top + tf.e * h, 6), round(left + tf.a * w, 6), round(top, 6)]
    entries.append({"id": "heat_gradient_overlay", "title": "Apparent geothermal gradient (overlay)",
                    "group": "geothermal", "file": "raster/heat_gradient.png", "bounds": hb,
                    "legend": {"ramp": "inferno", "domain": [lo, hi], "units": "degC/km"},
                    "caveat": "IDW of GTILO well bottom-hole temperatures; exploratory only.", "sources": ["gtilo"]})
    return entries


def main():
    if WEB.exists():
        shutil.rmtree(WEB)
    WEB.mkdir(parents=True)
    manifest = {"title": "Oregon geothermal investment - spatial layers", "built": date.today().isoformat(),
                "crs": "EPSG:4326", "groups": GROUPS, "layers": [],
                "basemap_suggestions": {
                    "satellite": "Esri World Imagery or EOX Sentinel-2 cloudless tiles (streamed by the map; check terms)",
                    "terrain_tiles": "AWS Terrain Tiles (terrarium) for higher-res terrain than the bundled 250 m DEM"}}
    for lid, title, group, sources, simplify, fields, style in LAYERS:
        print(f"[{lid}]")
        info = write_vector(lid, simplify, fields)
        if info is None:
            continue
        manifest["layers"].append({"id": lid, "title": title, "group": group, **info, "style": style,
                                   "tooltip": fields or info["fields"][:8],
                                   "sources": [{"id": s, "citation": BY_ID[s]["citation"], "url": BY_ID[s]["url"]}
                                               for s in sources]})
    print("[rasters]")
    for r in write_rasters():
        r["sources"] = [{"id": s, "citation": BY_ID[s]["citation"], "url": BY_ID[s]["url"]} for s in r["sources"]]
        manifest["layers"].append(r)
    SUB.mkdir(parents=True, exist_ok=True)
    shutil.copy(PROCESSED / "subsurface_columns.json", SUB / "subsurface_columns.json")
    manifest["layers"].append({"id": "subsurface_columns", "title": "Stratigraphic layer stacks (depth, lithology, est. temperature)",
                               "group": "subsurface", "file": "subsurface/subsurface_columns.json",
                               "format": "json: [{col_id, lon, lat, gradient_c_per_km, units:[{name, lithology, top_depth_m, bottom_depth_m, est_temp_top_c, est_temp_bottom_c, ...}]}]",
                               "caveat": "Macrostrat column thicknesses are regional maxima; depths are approximate.",
                               "sources": [{"id": "macrostrat_columns", "citation": BY_ID["macrostrat_columns"]["citation"],
                                            "url": BY_ID["macrostrat_columns"]["url"]}]})
    # curated geothermal plant profiles (operator, output, power buyer, tax-estimate assumptions)
    plants_src = ROOT_DIR / "config" / "lookups" / "geothermal_plants.json"
    if plants_src.exists():
        (WEB / "plants").mkdir(parents=True, exist_ok=True)
        shutil.copy(plants_src, WEB / "plants" / "geothermal_plants.json")
    (WEB / "layers.json").write_text(json.dumps(manifest, indent=2))
    total = sum(p.stat().st_size for p in WEB.rglob("*") if p.is_file())
    print(f"\nWeb bundle: {len(manifest['layers'])} layers, {total / 1e6:.1f} MB -> {WEB}")


if __name__ == "__main__":
    main()
