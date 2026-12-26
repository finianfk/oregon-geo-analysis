# Oregon geothermal – 3D layer map

Everything for the phase 1 map in one folder: the data pipeline (sourcing and transforms), the built
data, and the interactive 3D map.

## Run it in VS Code

1. **File → Open Folder…** and choose this folder (`oregon_geothermal_3d_map`).
2. Install the recommended **Python** extension if VS Code asks.
3. The interpreter is preset to `.venv/bin/python`. If VS Code doesn't pick it up, run
   **Python: Select Interpreter** and choose `.venv`.
4. Open **Run and Debug** (⇧⌘D), choose **Open 3D map** and press ▶ (or F5).
   The map opens in your browser at http://127.0.0.1:8765/map/index.html.
   Stop it with the red ■ button.

Or from VS Code's terminal:

```bash
.venv/bin/python run.py              # open the 3D map
.venv/bin/python run.py pipeline     # rebuild all data (about 3 min with cached downloads)
.venv/bin/python run.py pipeline --only gtilo --force   # re-download one source, then rebuild
```

The same two commands are in **Terminal → Run Task…** and in the **Run and Debug** list.

Optional: `export GEO_CONTACT_EMAIL="you@example.com"` before a pipeline run sends a contact address to the
data providers with each download (courtesy for public APIs). Without it, no email is sent.

### If `.venv` is missing (new computer)

```bash
python3 -m venv --system-site-packages .venv
.venv/bin/pip install -r requirements.txt
```

`--system-site-packages` reuses Anaconda's geopandas/GDAL. Without Anaconda, the `pip install` pulls
everything. Keep `affine==2.4.0`, since 3.x breaks rasterio 1.4.1.

## Folder layout

| Path | What it is |
|---|---|
| `run.py` | Single entry point: `serve` (default) or `pipeline` |
| `map/` | The 3D map (`index.html`, `app.js`, `style.css`, vendored three.js in `map/vendor/three/`; old views in `map/archive/`) |
| `scripts/` | Pipeline steps: `01_download` → `02_transform` → `03_build_web_bundle` → `03b_potential_sites` → `03c_geothermal_pipeline` → `03d_investment` → `04_validate` (`common.py` holds the shared paths and download helpers) |
| `config/` | `sources.py` (every data source and URL) and `lookups/` (land-access rules, transmission cost assumptions) |
| `data/raw/` | Downloads, cached, with `_download_log.json` (URL, sha256, time). About 1 GB, not for git |
| `data/processed/` | Analysis-ready FlatGeobuf/GeoTIFF in EPSG:4326. About 0.4 GB, not for git |
| `data/web/` | What the map loads: `layers.json` manifest, GeoJSON, PNG rasters, subsurface JSON |
| `.vscode/` | Run configurations, tasks and the interpreter setting |

## Using the map

The map is one 3D block of Oregon on a white background: the terrain on top, matte white like a 3D print,
over a plain base. Dashed lines mark the rock-layer regions (Macrostrat column areas).

| Control | What it does |
|---|---|
| Drag / scroll / right-drag | Orbit within a 180° cradle above the map (never underneath), zoom, pan |
| Click a region | That chunk of earth rises out of the map in the region's shape, splits into its rock layers one by one, and a thermometer beside it shows estimated temperature by depth. The card on the right lists each layer (rock type, unit, age, depth, temperature) |
| Hover a layer (in 3D or in the card) | Highlights it in both places |
| Click a vent, spring, well, earthquake, fault, line or lease | Drill-down card with a few key facts and a one-line plain-English summary (e.g. a vent's type, age, rock, elevation and nearest hot spring; a quake's magnitude, depth and date). The picked feature is ringed on the map. Only layers that are turned on can be picked; points win over lines, lines over lease areas |
| × or Esc | Closes whichever card is open (and sinks a lifted chunk back into the map) |
| Scroll / pinch | Zooms toward the cursor, e.g. hover Portland and pinch in |
| Copper pins | Top candidate sites from the screening model (shown with the "Potential sites" layer; all layers start off). Click one for its scores, the reasons behind them, how existing plants score on the same scale, and the governing law |
| Drill rigs | Geothermal plants (red and drilling, with steam = operating or pilot; gray and still = out of service or abandoned). Rigs and pins shrink as you zoom in so they don't cover the map. Click one for an animated cross-section (drill, then fracture for EGS or show the natural reservoir, then circulate, then power) and a card with operator, output, buyer, nearest grid line and an estimate of revenue to the State of Oregon |
| Layer list (top left) | Turns overlays printed on the top on and off: regions, volcanic vents, hot springs, wells, earthquakes, faults, transmission lines (by voltage), geothermal leases, pending and proposed leasing |
| Lease areas | Colored by how close each is to breaking ground (see below). Click one for the project, holder, lease terms, a status list and its sources. The two announcements with no public site (Hexagon × Weyerhaeuser, Oriah Geothermal) are listed under the lease legend; click them for a card |

**Potential sites** (`scripts/03b_potential_sites.py`, run as part of the pipeline). This is a 1 km screening
model built on what today's plants have in common. Each cell gets five scores from 0 to 1:

- **Heat:** apparent gradient, from 30 °C/km (scores 0) to 150 °C/km (scores 1). It's scaled down where fewer
  than 3 wells lie within about 15 km, so one shallow well can't create a hot spot.
- **Hot springs or young volcanoes:** a hot spring (60 °C or more) or a vent under 2 million years old within
  2–30 km.
- **Grid:** a line of 115 kV or more within 1–60 km. 69 kV lines count 80%.
- **Faults:** within 1–25 km. Low weight, because OGDC-8 fault coverage is uneven.
- **Land access:** from `land_geothermal_rules.csv`. Wilderness, tribal lands and the Newberry monument are
  excluded, and Areas of Critical Environmental Concern score half.

Weights: heat 0.40, grid 0.20, evidence 0.15, land 0.15, faults 0.10. The existing plants score 0.70–0.98 on the
same scale. Candidates are local peaks at or above 95% of the lowest operating plant, at least 25 km apart and
15 km from existing plants (top 12). This ranks look-alikes from public data; it is not a resource assessment.

**Lease pipeline** (`scripts/03c_geothermal_pipeline.py`, with status curated in
`config/lookups/geothermal_pipeline.json`). Every BLM geothermal lease in Oregon, plus land that is sold but not
yet issued or is proposed for leasing, sorted into five steps by how close it is to breaking ground:

| Step | Meaning | Examples (as of Dec 20, 2026) |
|---|---|---|
| Drilling now | Wells drilled or a rig on site | Newberry federal unit (Mazama Energy); Project Obsidian lease south of the monument (Quaise, matched by size and location) |
| Approved to drill | Drilling plan or permit issued, no rig yet | none mapped right now |
| Leased by an active developer | Holder already runs plants nearby, no plan filed | Ormat's two Vale leases (July 2025 sale) |
| Leased, no public plan | Leased or bids accepted, nothing announced | 2024 Newberry southeast-flank leases; Mt. Hood NF parcels (Aug 2026 sale, leases pending) |
| Proposed for leasing | Nominated, under agency review | Deschutes NF Newberry consent-to-lease review (~29,477 acres, decision ~Apr 2027) |

The steps are a judgment from each project's stage, not a statistical probability. The Mt. Hood parcels are
drawn from whole PLSS sections (downloaded as `plss_mt_hood_parcels`), so small excluded pieces aren't cut out.
The Newberry consent area is approximate: the Forest Service hasn't published its outline, so it is drawn as a
band of the same total size around the monument. Update the JSON as projects move, then re-run the pipeline.

**Palette.** One petrol-teal ramp marks development stage (lease steps and drill rigs, darkest = closest to producing),
copper bands mark potential sites (suitability 0.62 / 0.75 / 0.85 / 0.92), slate marks the grid (line voltage, connection
requests). Science layers keep their own scales (inferno for temperature).

**Close-up detail.** Zoomed in (camera within ~230 km), a high-resolution terrain patch replaces the base surface under the
view: elevation from AWS Terrain Tiles (Terrarium PNG, USGS 3DEP in Oregon, down to ~10–15 m), with its own shaded relief
and all overlays re-drawn at that resolution. It needs an internet connection; offline, the bundled ~250 m terrain is used.

**Drill rigs** are colored by state: dark teal = producing power, bright teal = drilling but not yet producing, stone = out of
service. A "Drilling now" lease with no plant rig on it gets its own yellow rig. Projects with a `drill_profile` in
`geothermal_pipeline.json` (currently Quaise's Project Obsidian) open an animated drilling card (`map/drill.js`) when you click the rig:
the conventional confirmation well (marked "Now"), the planned millimeter-wave section, the superhot loop and power,
with a dated status timeline, a short explainer of millimeter-wave drilling, and sources.
The **Reset view** button (or the Home key) returns to a north-up view centered beside the layer panel.

In the layer panel, **Pending & proposed** is a sub-layer of **Geothermal leases**: it hides when leases are off,
and its project names zoom to the parcels and open their card, the same as active leases.

**Investment & economics** (`scripts/03d_investment.py`, with facts curated in `config/lookups/investment.json`).
Layers are grouped in the panel (resource, development, grid, constraints, geology). New in this step:

* **Heat at depth**: Stanford Thermal Earth Model temperature at 3 or 5 km (~4 km grid, 75–300 °C), shown as a
  map layer and as a row on lease and potential-site cards. It's a model, not measured data, and it isn't in the
  suitability score.
* **Grid-connection requests**: BPA's interconnection queue, filtered to geothermal requests in Oregon, placed at
  the substation each request names. BPA doesn't publish who filed. Other utilities' queues aren't included yet.
* **Sage-grouse habitat**: BLM priority (PHMA) and general (GHMA) habitat. Potential-site cards say which one a
  site falls in.
* **Investment, jobs & local revenue** (button under *Development & investment*): headline numbers, a 2010–2027
  timeline of private, public and lease money (with a table view), where lease revenue goes (50% state, 25%
  county, 25% federal), property and state tax, jobs at existing plants, and a rough job estimate for queued
  projects (GEA 2010 rule of thumb: 1.7 permanent jobs/MW, 6.4 construction person-years/MW). Estimates are labeled.
  Property tax is described but not quantified: no published figures for Neal Hot Springs were found.

The top of the block is shaded relief: soft elevation tints multiplied by the bundled hillshade.

Transmission lines are colored and sized by voltage (under 69 kV up to the 1,000 kV DC Pacific Intertie), with a legend under the toggle.

Plant profiles live in `config/lookups/geothermal_plants.json`, with sources and an as-of date; the bundle step copies the file to
`data/web/plants/`. The state-revenue figure is an estimate, not a reported payment: MW × capacity factor × 8,760 h × an
assumed price, then Oregon's Corporate Activity Tax ($250 + 0.57% above $1M, with and without the 35% cost subtraction).
On federal leases it adds the state's 50% share of the 1.75% royalty. County property tax isn't counted. Well depths marked
"approx." are rough.

Layer heights in the chunk are stretched (part proportional, part equal share) so thin layers stay visible.
The depths and temperatures in the labels and card are the real values. Built with three.js (vendored in
`map/vendor/three/`), so it works offline. Earlier views are kept, unlinked, in `map/archive/`.

## Publishing the map

`python run.py site` writes `site/`: the map at its root (`index.html`) and only the 27 data files it
loads, with JSON minified (about 24 MB, against 75 MB for all of `data/web/`). It needs no server code,
so upload the folder as-is to Netlify Drop, GitHub Pages or Cloudflare Pages. Re-run it after any map
or data change; `scripts/05_build_site.py` lists the files it copies, so add new layers there. To check
it locally, run `python run.py` and open `/site/`.

## What's in the web bundle (`data/web/layers.json`)

Each manifest entry includes the file path, feature count, bounds, fields, tooltip fields, style hints
(colors, color-by field, ramps) and source citations. All files are in WGS84 longitude/latitude.

| Map group | Layer id | What it is | Features |
|---|---|---|---|
| Base | `oregon_boundary`, `counties` | Census 2023 cartographic boundaries | 1 / 36 |
| Base | `terrain` | 3DEP DEM (~250 m) as **Mapbox Terrain-RGB PNG**; `elevation_decoder` is in the manifest | raster |
| Base | `hillshade` | Grayscale hillshade for a stylized base | raster |
| Population | `population_centers`, `population_places` | Census places joined to 2024 population estimates (points + polygons) | 240 / 426 |
| Roads | `roads` | TIGER 2023 primary and secondary roads | 3,141 |
| Grid | `transmission_lines` | HIFLD lines in Oregon. **Voltage**, owner, voltage band, typical capacity, **new-line $M/mile low-high** | 1,983 |
| Grid | `substations` | HIFLD substations (max/min kV, number of lines) | 1,415 |
| Grid | `power_plants` | All generating plants (PNW wildfire risk assessment 2023) | 223 |
| Grid | `energy_corridors` | Federal Section 368 energy corridors | 33 |
| Land | `land_ownership` | Land manager polygons with **geothermal access class + governing law** | 17,158 |
| Land | `blm_geothermal_leases` | Current BLM geothermal lease cases in Oregon | 30 |
| Land | `plss_mt_hood_parcels` | BLM PLSS sections for the Aug 2026 Mt. Hood NF lease parcels (T8–9S R7–8E W.M.) | 179 |
| Land | `blm_acec` | BLM Areas of Critical Environmental Concern | 463 |
| Land | `wilderness` | Wilderness areas (closed to leasing) | 52 |
| Land | `tribal_lands` | Reservations and trust lands, including Warm Springs | 18 |
| Land | `usfs_geothermal_areas` | USFS Known Geothermal Resource Areas (KGRAs) | 4 |
| Heat | `hot_springs` | DOGAMI GTILO thermal springs (°C, flow) | 690 |
| Heat | `geothermal_wells` | DOGAMI GTILO wells: depth (m), max temperature (°C), **apparent gradient (°C/km)** | 5,429 |
| Heat | `heat_gradient_points`, `heat_gradient_overlay` | Gradient interpolated on a 5 km grid (points + colorized PNG) | 9,178 |
| Heat | `volcanic_vents` | DOGAMI volcanic vents, with age (Ma) and composition | 2,747 |
| Heat | `geothermal_power_plants`, `geothermal_direct_use` | DOGAMI geothermal plants and direct-use sites | 4 / 55 |
| Heat | `earthquakes` | USGS ComCat events M2+ since 1980, with depth | 2,535 |
| Geology | `geology_units_web` | OGDC-8 geologic units: rock type, age, lithology, simplified class, `young_volcanic` flag | 28,936 |
| Geology | `geology_faults` | OGDC-8 mapped faults | 33,931 |
| Subsurface | `subsurface_columns` (JSON) | Macrostrat layer stacks: unit, lithology, **top/bottom depth (m), estimated temperature (°C)** | 24 columns, 343 units |
| Newberry | `newberry_site`, `newberry_well_5529_path` | EGS well NWG 55-29 wellhead and its **3D trajectory** (z = m above sea level, down to about −1,240 m) | 1 / 1 |
| Newberry | `newberry_area_wells`, `newberry_monument`, `newberry_kgra` | Wells within 25 km, the National Volcanic Monument, the Newberry Caldera KGRA | 35 / 1 / 1 |

For the full-detail geology (119,561 polygons, with descriptions), use `data/processed/geology_units.fgb`.

For a satellite base layer, stream tiles in the map app rather than storing them. Options are Esri
World Imagery or EOX Sentinel-2 cloudless; check each provider's terms. AWS Terrain Tiles give sharper
terrain than the bundled 250 m DEM.

## Derived values and their assumptions (read before using in analysis)

* **Apparent gradient (°C/km)** = (bottom-hole temperature − 10 °C) / depth, using GTILO wells at least 50 m deep.
  It is biased high: most wells were drilled because a site was already known to be hot, and
  shallow wells are affected by groundwater flow.
* **Heat grid:** inverse-distance-weighted interpolation (12 nearest wells, power 2) of wells at least
  100 m deep, on a 5 km grid. Cells more than 40 km from any well are left blank. It is a
  visualization surface, not a resource estimate.
* **Subsurface stacks:** each Macrostrat unit's thickness is the mean of its range, stacked from the
  surface and cut off at 10 km. Many units have unknown thickness (`thickness_known: false`, 0 m).
  Macrostrat columns are regional, so the depths are indicative only. Temperatures use the column's
  median heat-grid gradient, or 30 °C/km where there are no wells.
* **Land access and law** (`config/lookups/land_geothermal_rules.csv`): a planning-level summary of
  federal and Oregon rules (Geothermal Steam Act / 43 CFR 3200, ORS 522, ORS 273, and others).
  Verify against current regulations before relying on it.
* **Transmission costs** (`config/lookups/transmission_cost_assumptions.csv`): rough planning
  placeholders for new-line cost per mile, by voltage. Replace them with a sourced estimate, such as
  WECC's transmission capital cost calculator or a utility cost guide, before any investment analysis.

## Data issues found and handled

* **Newberry 55-29 deviation file** (DOE Geothermal Data Repository submission 271): its UTM easting
  column accumulates the drift repeatedly, running about 72 km east of the wellhead, while the
  recorded horizontal offset is about 530 m. The path is rebuilt from the wellhead plus the drift columns.
* **Oregon land ownership service:** one private-land polygon (OBJECTID 19740) comes back as a
  whole-globe polygon, a ring-orientation artifact. It is dropped, so a small amount of private land
  may be missing.
* **USFS EDW designated-areas service:** returns HTTP 500 for full-detail geometry, so it is downloaded
  with about 20 m generalization.
* **DOGAMI geothermal data is from 2012** (GTILO-2 and the geothermal power plant list). The list has
  four plants: Neal Hot Springs (22 MW, active), Paisley (shown as "under construction"), Hammersley
  Canyon (abandoned) and Oregon Tech (1.2 MW). Statuses are as of 2012, so check them against
  `power_plants` (TYPE field) and the EIA-860 plant list.
* **HIFLD Open was retired in August 2025.** Transmission lines and substations come from the Oregon
  Spatial Data Library's 2023/2022 copies.

## Not yet included (candidates for the next pass)

* PacifiCorp, Idaho Power and PGE interconnection queues; LBNL's "Queued Up" data (its site refused automated download).
* County assessor records for plant property tax (Malheur County for Neal Hot Springs).

* IHFC Global Heat Flow Database 2024 (GFZ, DOI 10.5880/fidgeo.2024.014): measured heat flow. The
  download is behind a JavaScript page, so get the file by hand into `data/raw/ihfc_heatflow/`.
* USGS Quaternary Fault and Fold Database (fault slip rates and ages). OGDC-8 faults are used for now.
* Newberry DEEPEN 3D model and microseismic catalogs (DOE Geothermal Data Repository).
* Vector tiles (PMTiles via tippecanoe) for the geology layer, if the map needs faster loading.
