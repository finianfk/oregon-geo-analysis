"""Step 2: clean, clip, normalize and derive every layer from data/raw into data/processed.

Each transform writes:
  data/processed/<layer>.fgb    full-resolution vector, EPSG:4326 (FlatGeobuf, loads fast in GIS/Python)
  data/processed/<layer>.tif    rasters (DEM, heat-gradient grid)
and the subsurface/Newberry 3D data as JSON.

03_build_web_bundle.py then turns these into the lightweight files the 3D map loads.

Usage:
    .venv/bin/python scripts/02_transform.py              # all layers
    .venv/bin/python scripts/02_transform.py --only geology_units transmission_lines
"""
from __future__ import annotations

import argparse
import json
import sys
import traceback
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
from shapely.geometry import LineString, Point, box

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.common import CONFIG, OR_BBOX, OR_LAMBERT_M, PROCESSED, RAW, WGS84, find_one  # noqa: E402

LOOKUPS = CONFIG / "lookups"
F_TO_C = lambda f: (f - 32.0) * 5.0 / 9.0  # noqa: E731
FT_TO_M = 0.3048
SURFACE_TEMP_C = 10.0  # assumed mean annual ground-surface temperature for gradient estimates
MAX_INTERP_M = 40_000  # heat grid cells farther than this from any well are left blank
DEFAULT_GRADIENT = 30.0  # degC/km, typical continental gradient used where no wells are near
MAX_STACK_DEPTH_M = 10_000  # subsurface stacks are truncated here for display

_oregon: gpd.GeoDataFrame | None = None
LAYERS: dict[str, callable] = {}


def layer(fn):
    LAYERS[fn.__name__] = fn
    return fn


# ----------------------------------------------------------------- helpers
def oregon() -> gpd.GeoDataFrame:
    global _oregon
    if _oregon is None:
        st = gpd.read_file(find_one(RAW / "census_states", "*.shp"))
        _oregon = st[st["STUSPS"] == "OR"][["NAME", "geometry"]].to_crs(WGS84).reset_index(drop=True)
    return _oregon


def clip_or(g: gpd.GeoDataFrame, how="clip") -> gpd.GeoDataFrame:
    """Clip (or filter by intersection) to Oregon, after forcing EPSG:4326 and valid geometry."""
    g = g.to_crs(WGS84) if g.crs else g.set_crs(WGS84)
    g = g[g.geometry.notna() & ~g.geometry.is_empty].copy()
    # Some ArcGIS GeoJSON exports return a polygon with reversed rings as the whole globe
    # (bounds -180,-90,180,90). Drop anything larger than the padded Oregon box itself.
    bb = box(*OR_BBOX)
    huge = g.geometry.area > bb.area * 1.5
    if huge.any():
        print(f"  WARN    dropped {int(huge.sum())} globe-sized artifact polygon(s)")
        g = g[~huge]
    g["geometry"] = g.geometry.make_valid()
    g = g[g.intersects(box(*OR_BBOX))]
    if how == "clip":
        return gpd.clip(g, oregon()).reset_index(drop=True)
    return g[g.intersects(oregon().union_all())].reset_index(drop=True)


def save(g: gpd.GeoDataFrame, name: str) -> Path:
    PROCESSED.mkdir(parents=True, exist_ok=True)
    out = PROCESSED / f"{name}.fgb"
    g = g.copy()
    for c in g.columns:  # FlatGeobuf dislikes object columns of mixed types / timestamps
        if c != "geometry" and (g[c].dtype == object or str(g[c].dtype).startswith("datetime")):
            g[c] = g[c].astype(str).replace({"None": None, "nan": None, "NaT": None})
    g.to_file(out, driver="FlatGeobuf")
    print(f"  wrote   {out.name}  ({len(g)} features)")
    return out


def na(v, sentinel=-999):
    return np.nan if v is None or (isinstance(v, (int, float)) and v <= sentinel) else v


def distance_km_to(g: gpd.GeoDataFrame, target: gpd.GeoDataFrame) -> np.ndarray:
    a, b = g.to_crs(OR_LAMBERT_M), target.to_crs(OR_LAMBERT_M)
    return gpd.sjoin_nearest(a[["geometry"]], b[["geometry"]], distance_col="d") \
        .groupby(level=0)["d"].min().reindex(a.index).to_numpy() / 1000.0


# ----------------------------------------------------------------- base
@layer
def oregon_boundary():
    save(oregon(), "oregon_boundary")


@layer
def counties():
    c = gpd.read_file(find_one(RAW / "census_counties", "*.shp"))
    c = c[c["STATEFP"] == "41"][["GEOID", "NAME", "ALAND", "geometry"]].to_crs(WGS84)
    save(c.reset_index(drop=True), "counties")


@layer
def terrain():
    """Clip the 3DEP export to Oregon and write a cleaned GeoTIFF (meters above sea level)."""
    import rasterio
    from rasterio.mask import mask

    src_path = find_one(RAW / "dem_3dep", "*.tif")
    with rasterio.open(src_path) as src:
        arr, tf = mask(src, oregon().geometry, crop=True, nodata=-9999, filled=True)
        prof = src.profile | {"transform": tf, "height": arr.shape[1], "width": arr.shape[2],
                              "nodata": -9999, "compress": "deflate", "dtype": "float32"}
    arr = arr.astype("float32")
    arr[(arr < -500) | (arr > 5000)] = -9999
    with rasterio.open(PROCESSED / "terrain_dem.tif", "w", **prof) as dst:
        dst.write(arr)
    valid = arr[arr > -9999]
    print(f"  wrote   terrain_dem.tif  {arr.shape[2]}x{arr.shape[1]}  elev {valid.min():.0f}-{valid.max():.0f} m")


# ----------------------------------------------------------------- population
@layer
def population_centers():
    places = gpd.read_file(find_one(RAW / "census_places", "*.shp")).to_crs(WGS84)
    pop = pd.read_csv(find_one(RAW / "census_place_pop", "*.csv"), dtype=str, encoding="latin-1")
    pop = pop[(pop["STATE"] == "41") & (pop["SUMLEV"] == "162")]
    pop = pop[["PLACE", "POPESTIMATE2024"]].rename(columns={"PLACE": "PLACEFP", "POPESTIMATE2024": "pop_2024"})
    pop["pop_2024"] = pd.to_numeric(pop["pop_2024"])
    g = places.merge(pop, on="PLACEFP", how="left")
    g = g[["GEOID", "NAME", "NAMELSAD", "LSAD", "pop_2024", "geometry"]]
    g["pop_2024"] = g["pop_2024"].fillna(0).astype(int)  # CDPs are not in city estimates
    g["size_class"] = pd.cut(g["pop_2024"], [-1, 2500, 10000, 50000, 250000, 1e9],
                             labels=["<2.5k", "2.5k-10k", "10k-50k", "50k-250k", ">250k"]).astype(str)
    save(g, "population_places")
    pts = g.copy()
    pts["geometry"] = g.to_crs(OR_LAMBERT_M).representative_point().to_crs(WGS84)
    save(pts[pts["pop_2024"] > 0].reset_index(drop=True), "population_centers")


# ----------------------------------------------------------------- roads
@layer
def roads():
    r = gpd.read_file(find_one(RAW / "tiger_roads", "*.shp"))
    cls = {"S1100": "Interstate/primary", "S1200": "Secondary (US/State highway)"}
    r["road_class"] = r["MTFCC"].map(cls).fillna("Other")
    r = r[["LINEARID", "FULLNAME", "RTTYP", "MTFCC", "road_class", "geometry"]]
    save(clip_or(r), "roads")


# ----------------------------------------------------------------- electric grid
@layer
def transmission_lines():
    g = gpd.read_file(RAW / "transmission_lines" / "transmission_lines.geojson")
    g["voltage_kv"] = pd.to_numeric(g["VOLTAGE"], errors="coerce")
    g.loc[g["voltage_kv"] <= 0, "voltage_kv"] = np.nan
    costs = pd.read_csv(LOOKUPS / "transmission_cost_assumptions.csv")

    def band(v):
        if np.isnan(v):
            return pd.Series({"volt_band": "unknown"})
        hit = costs[(costs.volt_min_kv <= v) & (v <= costs.volt_max_kv)]
        return hit.iloc[0][["volt_band", "typical_capacity_mw", "new_line_cost_musd_per_mile_low",
                            "new_line_cost_musd_per_mile_high", "interconnect_note"]] if len(hit) else \
            pd.Series({"volt_band": "unknown"})

    g = pd.concat([g, g["voltage_kv"].apply(band)], axis=1)
    keep = ["ID", "TYPE", "STATUS", "OWNER", "voltage_kv", "VOLT_CLASS", "INFERRED", "SUB_1", "SUB_2",
            "volt_band", "typical_capacity_mw", "new_line_cost_musd_per_mile_low",
            "new_line_cost_musd_per_mile_high", "interconnect_note", "geometry"]
    g = clip_or(gpd.GeoDataFrame(g, geometry="geometry", crs=WGS84)[keep])
    g["length_km"] = g.to_crs(OR_LAMBERT_M).length / 1000
    save(g, "transmission_lines")


@layer
def substations():
    g = gpd.read_file(RAW / "substations" / "substations.geojson")
    for c in ("MAX_VOLT", "MIN_VOLT", "LINES"):
        g[c] = pd.to_numeric(g[c], errors="coerce").where(lambda s: s > 0)
    g = g.rename(columns={"MAX_VOLT": "max_volt_kv", "MIN_VOLT": "min_volt_kv", "LINES": "n_lines"})
    save(clip_or(g[["ID", "NAME", "CITY", "COUNTY", "TYPE", "STATUS", "max_volt_kv", "min_volt_kv",
                    "n_lines", "geometry"]], how="filter"), "substations")


@layer
def power_plants():
    g = gpd.read_file(RAW / "power_plants" / "power_plants.geojson")
    save(clip_or(g.drop(columns=[c for c in g.columns if c.upper().startswith("OBJECTID")]),
                 how="filter"), "power_plants")


@layer
def energy_corridors():
    g = gpd.read_file(RAW / "energy_corridors" / "energy_corridors.geojson")
    save(clip_or(g[["Name", "DesigUse", "WidthFeet", "Agency", "Sec368Status", "geometry"]]), "energy_corridors")


# ----------------------------------------------------------------- land status
@layer
def land_ownership():
    g = gpd.read_file(RAW / "land_ownership" / "land_ownership.geojson")
    rules = pd.read_csv(LOOKUPS / "land_geothermal_rules.csv")
    g = g.merge(rules, on="LandManager", how="left")
    g["geothermal_access"] = g["geothermal_access"].fillna("unknown")
    g = g[["LandManager", "manager_name", "FeeTitleHolder", "LM1Jurisdiction", "LM2Jurisdiction",
           "geothermal_access", "governing_law", "notes", "geometry"]]
    g = clip_or(gpd.GeoDataFrame(g, geometry="geometry", crs=WGS84))
    # dissolve by manager+access so the web layer stays small; full parcels stay in the raw file
    d = g.dissolve(by=["LandManager", "manager_name", "geothermal_access", "governing_law", "notes"],
                   as_index=False, dropna=False)[["LandManager", "manager_name", "geothermal_access",
                                                  "governing_law", "notes", "geometry"]]
    d = d.explode(index_parts=False).reset_index(drop=True)
    d["area_km2"] = d.to_crs(OR_LAMBERT_M).area / 1e6
    save(d[d["area_km2"] > 0.01].reset_index(drop=True), "land_ownership")


@layer
def blm_geothermal_leases():
    g = gpd.read_file(RAW / "blm_geothermal_leases" / "blm_geothermal_leases.geojson")
    for c in ("CSE_EXP_DT", "CSE_DISP_DT"):
        if c in g:
            g[c] = pd.to_datetime(g[c], unit="ms", errors="coerce").dt.date.astype(str)
    keep = [c for c in ["CSE_NR", "CSE_NM", "CSE_DISP", "CSE_EXP_DT", "CSE_DISP_DT", "GIS_ACRES",
                        "BLM_ORG_CD", "geometry"] if c in g]
    save(clip_or(g[keep], how="filter"), "blm_geothermal_leases")


@layer
def blm_acec():
    g = gpd.read_file(RAW / "blm_acec" / "blm_acec.geojson")
    save(clip_or(g[["ACEC_NAME", "ACEC_YN", "RNA_YN", "LUP_NAME", "GIS_ACRES", "geometry"]]), "blm_acec")


@layer
def wilderness():
    g = gpd.read_file(RAW / "wilderness" / "wilderness.geojson")
    g = g[["NAME", "Agency", "Designated", "Acreage", "URL", "geometry"]]
    g["geothermal_access"] = "closed"
    g["governing_law"] = "Wilderness Act of 1964; 43 CFR 3201.11"
    save(clip_or(g), "wilderness")


@layer
def tribal_lands():
    g = gpd.read_file(find_one(RAW / "tribal_lands", "*.shp"))
    g = g[["GEOID", "NAME", "NAMELSAD", "COMPTYP", "geometry"]]
    g["geothermal_access"] = "tribal_consent"
    save(clip_or(g, how="filter"), "tribal_lands")


@layer
def usfs_designations():
    a = gpd.read_file(RAW / "usfs_designated_areas" / "usfs_designated_areas.geojson")
    a.columns = [c.lower() if c != "geometry" else c for c in a.columns]
    a = clip_or(a[["areaname", "areatype", "gis_acres", "geometry"]], how="filter")
    save(a, "usfs_designated_areas")
    k = gpd.read_file(RAW / "usfs_geothermal_areas" / "usfs_geothermal_areas.geojson")
    k.columns = [c.lower() if c != "geometry" else c for c in k.columns]
    save(clip_or(k[["areaname", "areatype", "gis_acres", "geometry"]], how="filter"), "usfs_geothermal_areas")


# ----------------------------------------------------------------- geothermal indicators
@layer
def hot_springs():
    p = find_one(RAW / "gtilo", "GTILO-2_Geothermalspring_database.shp")
    g = gpd.read_file(p)
    t = pd.to_numeric(g["Temperatur"], errors="coerce")
    unit = g["Temperat_1"].fillna("").str.lower()
    g["temp_c"] = np.where(unit.str.startswith("f"), F_TO_C(t), t)
    g["temp_c"] = g["temp_c"].where(g["temp_c"] > -50)
    g["flow_lpm"] = pd.to_numeric(g["Flow"], errors="coerce").where(lambda s: s >= 0)
    g["spring_class"] = pd.cut(g["temp_c"], [-50, 20, 50, 90, 200],
                               labels=["cool (<20C)", "warm (20-50C)", "hot (50-90C)", "boiling (>90C)"]).astype(str)
    g = g.rename(columns={"Name": "name", "FeatureTyp": "feature_type", "County": "county",
                          "RelatedRes": "report_url", "OtherIdent": "dogami_id"})
    save(clip_or(g[["dogami_id", "name", "feature_type", "county", "temp_c", "flow_lpm", "spring_class",
                    "report_url", "geometry"]], how="filter"), "hot_springs")


def _wells_raw() -> gpd.GeoDataFrame:
    g = gpd.read_file(find_one(RAW / "gtilo", "GTILO-2_Geothermalwell_database.shp"))
    depth = pd.to_numeric(g["DrillerTot"], errors="coerce").map(na)
    unit = g["LengthUnit"].fillna("ft").str.lower()
    g["depth_m"] = np.where(unit.str.startswith("f"), depth * FT_TO_M, depth)
    t = pd.to_numeric(g["MaximumRec"], errors="coerce").map(na)
    tu = g["Temperatur"].fillna("").str.lower()
    g["max_temp_c"] = np.where(tu.str.startswith("f"), F_TO_C(t), t)
    g["max_temp_c"] = g["max_temp_c"].where((g["max_temp_c"] > 0) & (g["max_temp_c"] < 400))
    dm = pd.to_numeric(g["DepthOfMea"], errors="coerce").map(na)
    g["temp_depth_m"] = np.where(unit.str.startswith("f"), dm * FT_TO_M, dm)
    zdepth = g["temp_depth_m"].where(g["temp_depth_m"] > 0, g["depth_m"])
    # apparent geothermal gradient, degC/km, from bottom-hole temperature and an assumed surface temperature
    g["gradient_c_per_km"] = ((g["max_temp_c"] - SURFACE_TEMP_C) / (zdepth / 1000.0)).where(zdepth >= 50)
    g.loc[(g["gradient_c_per_km"] < 0) | (g["gradient_c_per_km"] > 500), "gradient_c_per_km"] = np.nan
    g["elev_ground_m"] = pd.to_numeric(g["ElevationG"], errors="coerce").map(na) * FT_TO_M
    return g


@layer
def geothermal_wells():
    g = _wells_raw().rename(columns={"WellName_": "well_name", "OtherName": "dogami_id", "Operator": "operator",
                                     "WellType": "well_type", "Status": "status", "Field": "field",
                                     "County": "county", "HeaderURI": "report_url"})
    g["spud_year"] = pd.to_datetime(g["SpudDate"], errors="coerce").dt.year
    keep = ["well_name", "dogami_id", "operator", "well_type", "status", "field", "county", "spud_year",
            "depth_m", "max_temp_c", "temp_depth_m", "gradient_c_per_km", "elev_ground_m", "report_url", "geometry"]
    save(clip_or(g[keep], how="filter"), "geothermal_wells")


@layer
def heat_gradient_grid():
    """Inverse-distance-weighted surface of apparent geothermal gradient (degC/km) on a 5 km grid.

    Built only from GTILO wells deeper than 100 m with a recorded temperature. This is an
    exploratory visualization surface, not a resource estimate: shallow wells are affected by
    groundwater flow and the surface temperature is assumed.
    """
    import rasterio
    from rasterio.features import geometry_mask
    from rasterio.transform import from_origin
    from scipy.spatial import cKDTree

    w = _wells_raw()
    w = w[(w["depth_m"] >= 100) & w["gradient_c_per_km"].notna()].to_crs(OR_LAMBERT_M)
    xy = np.c_[w.geometry.x, w.geometry.y]
    vals = np.clip(w["gradient_c_per_km"].to_numpy(), 0, 300)
    orm = oregon().to_crs(OR_LAMBERT_M)
    xmin, ymin, xmax, ymax = orm.total_bounds
    cell = 5000.0
    nx, ny = int(np.ceil((xmax - xmin) / cell)), int(np.ceil((ymax - ymin) / cell))
    gx, gy = np.meshgrid(xmin + cell * (np.arange(nx) + 0.5), ymax - cell * (np.arange(ny) + 0.5))
    tree = cKDTree(xy)
    d, i = tree.query(np.c_[gx.ravel(), gy.ravel()], k=12, distance_upper_bound=MAX_INTERP_M)
    ok = np.isfinite(d)
    wts = np.where(ok, 1.0 / np.maximum(d, 500.0) ** 2, 0.0)
    v = np.where(ok, vals[np.minimum(i, len(vals) - 1)], 0.0)
    est = (wts * v).sum(1) / np.where(wts.sum(1) > 0, wts.sum(1), np.nan)
    nearest_km = np.where(ok[:, 0], d[:, 0], np.nan) / 1000
    est = est.reshape(ny, nx).astype("float32")
    tf = from_origin(xmin, ymax, cell, cell)
    outside = geometry_mask(orm.geometry, out_shape=(ny, nx), transform=tf)
    est[outside | np.isnan(est)] = -9999
    prof = dict(driver="GTiff", height=ny, width=nx, count=2, dtype="float32", crs=OR_LAMBERT_M,
                transform=tf, nodata=-9999, compress="deflate")
    near = nearest_km.reshape(ny, nx).astype("float32")
    near[outside | np.isnan(near)] = -9999
    with rasterio.open(PROCESSED / "heat_gradient_5km.tif", "w", **prof) as dst:
        dst.write(est, 1)
        dst.write(near, 2)
        dst.set_band_description(1, "apparent_gradient_c_per_km (IDW)")
        dst.set_band_description(2, "distance_to_nearest_well_km")
    # also as points for the web bundle
    m = est > -9999
    pts = gpd.GeoDataFrame({"gradient_c_per_km": est[m].round(1), "nearest_well_km": near[m].round(1),
                            "temp_at_1km_c": (SURFACE_TEMP_C + est[m]).round(1),
                            "temp_at_3km_c": (SURFACE_TEMP_C + 3 * est[m]).round(1)},
                           geometry=gpd.points_from_xy(gx[m], gy[m]), crs=OR_LAMBERT_M).to_crs(WGS84)
    save(pts, "heat_gradient_points")
    print(f"  wrote   heat_gradient_5km.tif  {nx}x{ny}, from {len(w)} wells")


def _shapes_in(folder: Path) -> list[Path]:
    return sorted(p for p in folder.rglob("*.shp") if not p.name.startswith("._"))


@layer
def dogami_geothermal_extras():
    """Volcanic vents, geothermal power plants and direct-use sites (GTILO family)."""
    targets = {"dogami_vents": "volcanic_vents", "dogami_geo_power_plants": "geothermal_power_plants",
               "dogami_direct_use": "geothermal_direct_use"}
    for src, name in targets.items():
        shps = _shapes_in(RAW / src)
        if not shps:
            print(f"  WARN    no shapefile in {src}")
            continue
        shp = max(shps, key=lambda p: p.stat().st_size)  # main feature class
        g = gpd.read_file(shp)
        g.columns = [c if c == "geometry" else c.lower() for c in g.columns]
        save(clip_or(g, how="filter"), name)


@layer
def earthquakes():
    g = gpd.read_file(RAW / "earthquakes" / "comcat_oregon.geojson")
    g["depth_km"] = [geom.z if geom.has_z else np.nan for geom in g.geometry]
    g["time_utc"] = pd.to_datetime(g["time"], unit="ms", utc=True).dt.strftime("%Y-%m-%d %H:%M")
    g["year"] = pd.to_datetime(g["time"], unit="ms", utc=True).dt.year
    g["geometry"] = gpd.points_from_xy(g.geometry.x, g.geometry.y)
    g = g[["ids", "mag", "magType", "place", "time_utc", "year", "depth_km", "geometry"]].set_crs(WGS84, allow_override=True)
    save(clip_or(g, how="filter"), "earthquakes")


# ----------------------------------------------------------------- geology
def _ogdc_gdb() -> Path:
    gdbs = sorted(p for p in (RAW / "ogdc8").rglob("*.gdb") if p.is_dir())
    if not gdbs:
        raise FileNotFoundError("OGDC-8 geodatabase not found under data/raw/ogdc8")
    return gdbs[0]


LITH_CLASSES = [  # (class, keywords) checked in order against lithology / unit description text
    ("volcanic - basalt/andesite", ["basalt", "andesit", "basaltic"]),
    ("volcanic - silicic (rhyolite/dacite/tuff)", ["rhyol", "dacit", "tuff", "ignimbrite", "obsidian", "pumice"]),
    ("volcaniclastic", ["volcaniclastic", "lahar", "tephra", "pyroclastic", "breccia"]),
    ("intrusive", ["granit", "diorit", "tonalit", "gabbro", "intrusive", "pluton", "dike"]),
    ("sedimentary - unconsolidated", ["alluvi", "landslide", "colluvi", "glacial", "dune", "lacustrine",
                                      "terrace", "playa", "fan deposit", "surficial"]),
    ("sedimentary - consolidated", ["sandstone", "siltstone", "mudstone", "shale", "conglomerate",
                                    "limestone", "marine sediment"]),
    ("metamorphic", ["schist", "gneiss", "metamorph", "serpentin", "melange", "phyllite", "argillite", "ultramafic"]),
]


def lith_class(text: str) -> str:
    t = (text or "").lower()
    for cls, keys in LITH_CLASSES:
        if any(k in t for k in keys):
            return cls
    return "other/unknown"


@layer
def geology_units():
    import pyogrio
    gdb = _ogdc_gdb()
    names = [n for n, _ in pyogrio.list_layers(gdb)]
    poly = next(n for n in names if n.lower().endswith("mapunitpolys"))
    g = gpd.read_file(gdb, layer=poly)
    print(f"  read    {poly}: {len(g)} polygons, cols={list(g.columns)[:20]}")
    dmu_name = next((n for n in names if n.lower().endswith("descriptionofmapunits")), None)
    if dmu_name:
        dmu = gpd.read_file(gdb, layer=dmu_name, ignore_geometry=True)
        keep = [c for c in ["MapUnit", "Name", "FullName", "Age", "Description", "GeoMaterial", "HierarchyKey"]
                if c in dmu.columns]
        dmu = dmu[keep].drop_duplicates("MapUnit")
        g = g.merge(dmu, on="MapUnit", how="left", suffixes=("", "_dmu"))
    # DOGAMI's thematic attributes are the most consistent statewide; fall back to free text.
    text_cols = [c for c in ["ThematicLithology", "ThematicRockType", "GeoMaterial", "MapUnitName",
                             "FullName", "Name"] if c in g.columns]
    g["lith_class"] = g[text_cols].fillna("").astype(str).agg(" ".join, axis=1).map(lith_class)
    young = {"Holocene", "Pleistocene", "Quaternary", "Pliocene", "Pliocene/Pleistocene", "Pleistocene/Holocene"}
    g["young_volcanic"] = g["lith_class"].str.startswith("volcanic") & g.get("ThematicAge", "").isin(young)
    keep = [c for c in ["MapUnit", "Label", "MapUnitName", "ThematicRockType", "ThematicAge", "ThematicLithology",
                        "ThematicFormation", "ThematicTerraneGroup", "lith_class", "young_volcanic", "Description",
                        "geometry"] if c in g.columns]
    g = g[keep]
    if "Description" in g:
        g["Description"] = g["Description"].astype(str).str.slice(0, 600)
    g = clip_or(g)
    save(g, "geology_units")
    # Web version: merge neighbors that share rock type, age and lithology, then drop slivers.
    w = g.to_crs(OR_LAMBERT_M)
    w["geometry"] = w.geometry.simplify(150)
    by = ["ThematicRockType", "ThematicAge", "ThematicLithology", "lith_class", "young_volcanic"]
    w = w.dissolve(by=by, as_index=False, dropna=False)[by + ["geometry"]].explode(index_parts=False)
    w["area_km2"] = w.area / 1e6
    w = w[w["area_km2"] >= 0.25].to_crs(WGS84).reset_index(drop=True)
    save(w, "geology_units_web")


@layer
def geology_faults():
    import pyogrio
    gdb = _ogdc_gdb()
    names = [n for n, _ in pyogrio.list_layers(gdb)]
    lines = next(n for n in names if n.lower().endswith("contactsandfaults"))
    g = gpd.read_file(gdb, layer=lines)
    typ = next((c for c in ["Type", "FeatureType", "LTYPE"] if c in g.columns), None)
    if typ:
        g = g[g[typ].fillna("").str.contains("fault", case=False)]
    keep = [c for c in [typ, "IsConcealed", "ExistenceConfidence", "IdentityConfidence", "LocationConfidenceMeters",
                        "Symbol", "Label", "Notes", "geometry"] if c and c in g.columns]
    save(clip_or(g[keep]), "geology_faults")


@layer
def subsurface_columns():
    """Macrostrat stratigraphic columns -> ordered layer stacks with depth and estimated temperature.

    Depth to each unit is the running sum of mean unit thicknesses ((min+max)/2) from the top of
    the column, truncated at MAX_STACK_DEPTH_M. Macrostrat units can be laterally discontinuous,
    so depths are indicative only. Temperature uses the median apparent gradient of heat-grid
    cells inside the column (or DEFAULT_GRADIENT if none).
    """
    cols = gpd.read_file(RAW / "macrostrat_columns" / "columns.geojson")
    units = json.loads((RAW / "macrostrat_columns" / "units.json").read_text())
    cols = clip_or(cols[["col_id", "col_name", "col_area", "geometry"]])  # polygons cut to the state line
    cols["or_area_km2"] = cols.to_crs(OR_LAMBERT_M).area / 1e6
    cols = cols[cols["or_area_km2"] >= 500].reset_index(drop=True)
    heat_path = PROCESSED / "heat_gradient_points.fgb"
    heat = gpd.read_file(heat_path) if heat_path.exists() else None
    out = []
    for _, c in cols.iterrows():
        us = sorted(units.get(str(c.col_id), []), key=lambda u: (u["t_age"], u["b_age"]))
        grad, grad_src = DEFAULT_GRADIENT, "default 30 C/km (no wells within 40 km)"
        if heat is not None:
            inside = heat[heat.within(c.geometry)]
            if len(inside):
                grad, grad_src = float(inside["gradient_c_per_km"].median()), f"median of {len(inside)} heat-grid cells"
        depth, stack = 0.0, []
        for u in us:
            if depth >= MAX_STACK_DEPTH_M:
                break
            lo, hi = float(u.get("min_thick") or 0), float(u.get("max_thick") or 0)
            thick = (lo + hi) / 2 if hi else lo  # Macrostrat convention: mean of the thickness range
            liths = u.get("lith") or []
            main = max(liths, key=lambda l: l.get("prop", 0)) if liths else {}
            top, bottom = depth, min(depth + thick, MAX_STACK_DEPTH_M)
            stack.append({
                "unit_id": u["unit_id"], "name": u["unit_name"], "strat_name": u.get("strat_name_long"),
                "top_age_ma": u["t_age"], "bottom_age_ma": u["b_age"],
                "top_depth_m": round(top), "bottom_depth_m": round(bottom), "thickness_m": round(bottom - top),
                "thickness_range_m": [lo, hi], "thickness_known": hi > 0,
                "lithology": main.get("name"), "lith_type": main.get("type"), "lith_class": main.get("class"),
                "environment": ((u.get("environ") or [{}])[0]).get("name"),
                "est_temp_top_c": round(SURFACE_TEMP_C + grad * top / 1000, 1),
                "est_temp_bottom_c": round(SURFACE_TEMP_C + grad * bottom / 1000, 1),
            })
            depth = bottom
        rp = c.geometry.representative_point()
        out.append({"col_id": int(c.col_id), "col_name": c.col_name, "lon": round(rp.x, 4), "lat": round(rp.y, 4),
                    "or_area_km2": round(c.or_area_km2), "gradient_c_per_km": round(grad, 1),
                    "gradient_source": grad_src, "total_depth_m": round(depth),
                    "depth_truncated": depth >= MAX_STACK_DEPTH_M, "units": stack})
    (PROCESSED / "subsurface_columns.json").write_text(json.dumps(out, indent=1))
    save(cols, "subsurface_column_polygons")
    print(f"  wrote   subsurface_columns.json  ({len(out)} columns)")


# ----------------------------------------------------------------- Newberry
@layer
def newberry():
    """Newberry EGS site: well 55-29 3D trajectory, nearby GTILO wells, monument + KGRA polygons."""
    import rasterio

    dev = pd.read_csv(RAW / "newberry_5529_deviation" / "Deviation_Data.csv")
    # The file's Eastings_m/Northings_m columns accumulate the drift repeatedly (eastings run ~72 km
    # from the wellhead although drift_e_ft totals ~530 m). Rebuild positions from the surface
    # location (first row) plus the cumulative drift offsets, which are consistent with TVD.
    e0, n0 = dev["Eastings_m"].iloc[0], dev["Northings_m"].iloc[0]
    east = e0 + dev["drift_e_ft"] * FT_TO_M
    north = n0 + dev["drift_n_ft"] * FT_TO_M
    pts = gpd.GeoDataFrame(dev, geometry=gpd.points_from_xy(east, north),
                           crs="EPSG:26910").to_crs(WGS84)  # NAD83 / UTM 10N per GDR metadata
    head = pts.geometry.iloc[0]
    with rasterio.open(PROCESSED / "terrain_dem.tif") as dem:
        elev = float(next(dem.sample([(head.x, head.y)]))[0])
    tvd_m = dev["TVD_ft"].to_numpy() * FT_TO_M
    coords3d = [(p.x, p.y, round(elev - z, 1)) for p, z in zip(pts.geometry, tvd_m)]
    path = gpd.GeoDataFrame([{
        "name": "NWG 55-29 (Newberry EGS Demonstration)", "operator": "AltaRock Energy / Davenport Newberry",
        "wellhead_elev_m": round(elev, 1), "total_depth_tvd_m": round(float(tvd_m.max()), 1),
        "note": "Elevations are meters above sea level; wellhead elevation sampled from 3DEP (~250 m pixels).",
        "source": "DOE GDR submission 271, Deviation_Data.csv (positions rebuilt from wellhead + drift columns)"}],
        geometry=[LineString(coords3d)], crs=WGS84)
    save(path, "newberry_well_5529_path")
    site = gpd.GeoDataFrame([{"name": "Newberry EGS Demonstration - well NWG 55-29", "type": "EGS demonstration",
                              "wellhead_elev_m": round(elev, 1)}], geometry=[Point(head.x, head.y)], crs=WGS84)
    save(site, "newberry_site")

    wells = gpd.read_file(PROCESSED / "geothermal_wells.fgb")
    near = wells[wells.to_crs(OR_LAMBERT_M).distance(site.to_crs(OR_LAMBERT_M).geometry.iloc[0]) < 25_000]
    save(near.reset_index(drop=True), "newberry_area_wells")
    des = gpd.read_file(PROCESSED / "usfs_designated_areas.fgb")
    save(des[des["areaname"].str.contains("Newberry", case=False, na=False)].reset_index(drop=True),
         "newberry_monument")
    kg = gpd.read_file(PROCESSED / "usfs_geothermal_areas.fgb")
    save(kg[kg["areaname"].str.contains("NEWBERRY", case=False, na=False)].reset_index(drop=True), "newberry_kgra")


ORDER = ["oregon_boundary", "counties", "terrain", "population_centers", "roads", "transmission_lines",
         "substations", "power_plants", "energy_corridors", "land_ownership", "blm_geothermal_leases",
         "blm_acec", "wilderness", "tribal_lands", "usfs_designations", "hot_springs", "geothermal_wells",
         "heat_gradient_grid", "dogami_geothermal_extras", "earthquakes", "geology_units", "geology_faults",
         "subsurface_columns", "newberry"]
assert set(ORDER) == set(LAYERS), set(LAYERS) ^ set(ORDER)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", nargs="*")
    a = ap.parse_args()
    failed = []
    for name in ORDER:
        if a.only and name not in a.only:
            continue
        print(f"[{name}]")
        try:
            LAYERS[name]()
        except Exception as e:
            traceback.print_exc()
            failed.append((name, repr(e)))
    if failed:
        print("\nFailed transforms:")
        for n, e in failed:
            print(f"  {n}: {e}")
        sys.exit(1)
    print("\nAll transforms complete.")


if __name__ == "__main__":
    main()
