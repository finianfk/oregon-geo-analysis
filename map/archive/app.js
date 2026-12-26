/* Oregon geothermal 3D layer map.
 *
 * Loads the bundle built by scripts/ (data/web/layers.json) and renders it with deck.gl:
 *   Surface mode  - satellite/hillshade on 3D terrain, every vector layer draped on the ground.
 *   Flip mode     - the map "turns over": the ground becomes a flat floor and what is underground is
 *                   drawn upward (deeper = taller): Macrostrat rock stacks, wells, earthquakes, the
 *                   Newberry 55-29 well path, and a heat slice at a chosen depth on top.
 */
/* global deck */
const DATA = "../data/web/";
const {
  DeckGL, TerrainLayer, GeoJsonLayer, BitmapLayer, ColumnLayer, LineLayer, PathLayer,
  ScatterplotLayer, TextLayer, _TerrainExtension: TerrainExtension,
} = deck;

// ------------------------------------------------------------------ state
const state = {
  mode: "surface",
  basemap: "eox",
  terrainExag: 2.5,
  depthExag: 12,
  sliceDepth: 2000,
  stackColor: "lith",
  manifest: null,
  on: new Set(),       // enabled layer ids
  data: {},            // id -> loaded GeoJSON / JSON
  loading: new Set(),
};
const DEFAULT_ON = [
  "oregon_boundary", "counties", "population_centers", "transmission_lines", "substations",
  "hot_springs", "geothermal_power_plants", "newberry_site", "newberry_well_5529_path",
  // subsurface_columns, heat_gradient_points and geothermal_wells are switched on by Flip
];
const FLIP_ONLY = new Set(["subsurface_columns"]);
const VIEWS = {
  oregon: { longitude: -121.35, latitude: 43.75, zoom: 6.45, pitch: 50, bearing: -8 },
  newberry: { longitude: -121.26, latitude: 43.66, zoom: 10.2, pitch: 62, bearing: 20 },
  alvord: { longitude: -118.55, latitude: 42.45, zoom: 8.4, pitch: 58, bearing: -15 },
  klamath: { longitude: -121.75, latitude: 42.25, zoom: 9.6, pitch: 55, bearing: 10 },
};

// ------------------------------------------------------------------ color helpers
const RAMPS = {
  inferno: [[0, 0, 4], [87, 16, 110], [188, 55, 84], [249, 142, 9], [252, 255, 164]],
  plasma: [[13, 8, 135], [126, 3, 168], [204, 71, 120], [248, 149, 64], [240, 249, 33]],
  viridis: [[68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]],
};
function ramp(name, t) {
  const s = RAMPS[name] || RAMPS.inferno;
  t = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
  const x = t * (s.length - 1), i = Math.min(Math.floor(x), s.length - 2), f = x - i;
  return s[i].map((v, k) => Math.round(v + (s[i + 1][k] - v) * f));
}
const hex = (h, a = 255) => {
  const n = parseInt(h.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
};
const PALETTE = ["#4cc9f0", "#f72585", "#b5e48c", "#ffd166", "#9b5de5", "#00bbf9", "#f15bb5",
  "#fee440", "#00f5d4", "#ef476f", "#06d6a0", "#ff9f1c", "#8ecae6", "#c77dff", "#e76f51"];
const catColorCache = {};
function catColor(layerId, value) {
  const c = (catColorCache[layerId] ||= {});
  if (!(value in c)) c[value] = PALETTE[Object.keys(c).length % PALETTE.length];
  return c[value];
}
const LITH_TYPE_COLORS = {
  volcanic: "#c9184a", plutonic: "#e85d04", siliciclastic: "#e9c46a", carbonate: "#8ecae6",
  chemical: "#a8dadc", metamorphic: "#2d6a4f", metasedimentary: "#52b788", metavolcanic: "#74c69d",
  unknown: "#6c757d",
};
const TEMP_DOMAIN = [10, 250];

function styleColor(L, f, alpha = 230) {
  const s = L.style || {}, p = f.properties || {};
  if (s.color_by) {
    const v = p[s.color_by];
    if (s.categories) return hex(s.categories[v] || "#888888", alpha);
    if (s.ramp) {
      const [lo, hi] = s.domain || L._domain || [0, 1];
      return v == null ? [120, 120, 120, alpha] : [...ramp(s.ramp, (v - lo) / (hi - lo)), alpha];
    }
    return hex(catColor(L.id, v), alpha);
  }
  return hex(s.color || "#ffffff", alpha);
}

// ------------------------------------------------------------------ data loading
async function loadManifest() {
  const m = await (await fetch(DATA + "layers.json")).json();
  m.byId = Object.fromEntries(m.layers.map((l) => [l.id, l]));
  // data-driven domains for ramps without one (e.g. transmission voltage)
  return m;
}

async function ensureData(id) {
  if (state.data[id] || state.loading.has(id)) return;
  const L = state.manifest.byId[id];
  if (!L || !L.file || L.file.endsWith(".png")) return;
  state.loading.add(id);
  renderPanel();
  toast(`Loading ${L.title}…`);
  try {
    const d = await (await fetch(DATA + L.file)).json();
    if (L.style && L.style.ramp && !L.style.domain && d.features) {
      const vals = d.features.map((f) => f.properties[L.style.color_by]).filter((v) => v != null).sort((a, b) => a - b);
      L._domain = [vals[Math.floor(vals.length * 0.02)] || 0, vals[Math.floor(vals.length * 0.98)] || 1];
    }
    state.data[id] = d;
  } catch (e) {
    console.error(e);
    toast(`Could not load ${L.title}`, 4000);
  }
  state.loading.delete(id);
  toast(null);
  renderPanel();
  update();
}

// ------------------------------------------------------------------ layer builders
const terrainExt = new TerrainExtension();
// deck.gl's standalone bundle parses terrain meshes only in a worker it normally fetches from a CDN;
// point it at the vendored copy so terrain also works offline.
// Draped layers need one more frame after terrain tiles arrive; some browsers pause rAF in background tabs.
// Staggered: the terrain cover used for draping is rebuilt a frame or two after tiles arrive.
const redrawSoon = () => [60, 400, 1200, 2500].forEach((ms) => setTimeout(() => deckgl && deckgl.redraw("terrain-loaded"), ms));
const TERRAIN_LOAD = { terrain: { workerUrl: new URL("vendor/loaders-terrain-4.2.1-worker.js", location.href).href } };

function terrainLayer() {
  const k = state.terrainExag;
  if (state.basemap === "hillshade") {
    const T = state.manifest.byId.terrain, H = state.manifest.byId.hillshade, d = T.elevation_decoder;
    return new TerrainLayer({
      id: "terrain-local", bounds: T.bounds, elevationData: DATA + T.file, texture: DATA + H.file,
      elevationDecoder: { rScaler: d.rScaler * k, gScaler: d.gScaler * k, bScaler: d.bScaler * k, offset: d.offset * k },
      meshMaxError: 20, operation: "terrain+draw", updateTriggers: { elevationDecoder: k },
      loadOptions: TERRAIN_LOAD, onViewportLoad: redrawSoon, onDataLoad: redrawSoon,
    });
  }
  const texture = state.basemap === "esri"
    ? "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
    : "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg";
  return new TerrainLayer({
    id: `terrain-${state.basemap}`,
    elevationData: "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",
    // Terrarium encoding: (R*256 + G + B/256) - 32768, scaled by the exaggeration
    elevationDecoder: { rScaler: 256 * k, gScaler: 1 * k, bScaler: k / 256, offset: -32768 * k },
    texture, maxZoom: 13, minZoom: 0, strategy: "no-overlap", meshMaxError: 4,
    operation: "terrain+draw", updateTriggers: { elevationDecoder: k },
    loadOptions: TERRAIN_LOAD, onViewportLoad: redrawSoon, onTileLoad: redrawSoon,
  });
}

function vectorLayer(L, flat) {
  const d = state.data[L.id];
  if (!d) return null;
  const s = L.style || {};
  const isFill = s.type === "fill", isLine = s.type === "line" || s.type === "line3d";
  const sizeBy = s.size_by;
  let maxSize = 1;
  if (sizeBy && d.features) maxSize = Math.max(...d.features.map((f) => f.properties[sizeBy] || 0), 1);
  const op = isFill ? Math.round((s.opacity ?? 0.5) * 255) : 235;
  return new GeoJsonLayer({
    id: `v-${L.id}-${flat ? "flat" : "terrain"}`,
    data: d,
    pickable: true,
    stroked: true,
    filled: !isLine,
    pointType: "circle",
    getFillColor: (f) => styleColor(L, f, op),
    getLineColor: (f) => (isFill ? hex(s.outline || "#ffffff", 70) : isLine ? styleColor(L, f, 235) : [0, 0, 0, 160]),
    getLineWidth: (f) => (isLine ? (s.width_by ? 0.6 + Math.sqrt((f.properties[s.width_by] || 69) / 69) : (s.width || 1.2)) : 0.5),
    lineWidthUnits: "pixels",
    lineWidthMinPixels: 0.5,
    getPointRadius: (f) => {
      if (L.id === "newberry_site" || s.highlight) return 9;
      if (sizeBy === "pop_2024") return 2 + 12 * Math.sqrt((f.properties.pop_2024 || 0) / maxSize);
      if (sizeBy === "mag") return 1 + Math.pow(f.properties.mag || 2, 1.6);
      return 3.5;
    },
    pointRadiusUnits: "pixels",
    extensions: flat ? [] : [terrainExt],
    ...(flat ? {} : { terrainDrawMode: isFill || isLine ? "drape" : "offset" }),
    updateTriggers: { getFillColor: [state.mode], getLineColor: [state.mode] },
  });
}

function heatOverlay(flat) {
  const H = state.manifest.byId.heat_gradient_overlay;
  return new BitmapLayer({
    id: `heat-overlay-${flat}`, image: DATA + H.file, bounds: H.bounds, opacity: 0.75,
    extensions: flat ? [] : [terrainExt], ...(flat ? {} : { terrainDrawMode: "drape" }),
  });
}

function cityLabels(flat) {
  const d = state.data.population_centers;
  if (!d) return null;
  const big = d.features.filter((f) => f.properties.pop_2024 >= 15000);
  return new TextLayer({
    id: `labels-${flat}`, data: big,
    getPosition: (f) => f.geometry.coordinates,
    getText: (f) => f.properties.NAME,
    getSize: (f) => 11 + 4 * Math.sqrt(f.properties.pop_2024 / 650000),
    getColor: [255, 255, 255, 235], outlineWidth: 3, outlineColor: [0, 0, 0, 220],
    fontSettings: { sdf: true }, getPixelOffset: [0, -14], billboard: true,
    extensions: flat ? [] : [terrainExt], ...(flat ? {} : { terrainDrawMode: "offset" }),
  });
}

// ---------- flip-mode (underground) layers: z = depth below surface * exaggeration
const zDepth = (m) => m * state.depthExag;

function stackLayer() {
  const cols = state.data.subsurface_columns;
  if (!cols) return null;
  const rows = [];
  for (const c of cols) {
    for (const u of c.units) {
      if (u.bottom_depth_m - u.top_depth_m <= 0) continue;
      rows.push({ ...u, col: c });
    }
  }
  return new ColumnLayer({
    id: "stacks", data: rows, diskResolution: 24, radius: 14000, extruded: true, pickable: true,
    getPosition: (u) => [u.col.lon, u.col.lat, zDepth(u.top_depth_m)],
    getElevation: (u) => zDepth(u.bottom_depth_m - u.top_depth_m),
    getFillColor: (u) => state.stackColor === "temp"
      ? [...ramp("inferno", ((u.est_temp_top_c + u.est_temp_bottom_c) / 2 - TEMP_DOMAIN[0]) / (TEMP_DOMAIN[1] - TEMP_DOMAIN[0])), 245]
      : hex(LITH_TYPE_COLORS[u.lith_type] || LITH_TYPE_COLORS.unknown, 245),
    getLineColor: [0, 0, 0, 200], stroked: false, material: { ambient: 0.55, diffuse: 0.6, shininess: 12 },
    updateTriggers: { getFillColor: [state.stackColor], getPosition: [state.depthExag], getElevation: [state.depthExag] },
  });
}

function stackLabels() {
  const cols = state.data.subsurface_columns;
  if (!cols) return null;
  return new TextLayer({
    id: "stack-labels", data: cols,
    getPosition: (c) => [c.lon, c.lat, zDepth(c.total_depth_m) + 4000],
    getText: (c) => `${(c.total_depth_m / 1000).toFixed(1)} km${c.depth_truncated ? "+" : ""}`,
    getSize: 11, getColor: [255, 255, 255, 220], outlineWidth: 2, outlineColor: [0, 0, 0, 255],
    fontSettings: { sdf: true }, updateTriggers: { getPosition: [state.depthExag] },
  });
}

function heatSlice() {
  const d = state.data.heat_gradient_points;
  if (!d) return null;
  const z = state.sliceDepth;
  return new ColumnLayer({
    id: "heat-slice", data: d.features, diskResolution: 4, angle: 45, radius: 2500 * Math.SQRT2 * 0.98,
    extruded: false, pickable: true, opacity: 0.6,
    getPosition: (f) => [...f.geometry.coordinates, zDepth(z)],
    getFillColor: (f) => {
      const t = 10 + (f.properties.gradient_c_per_km * z) / 1000;
      return [...ramp("inferno", (t - TEMP_DOMAIN[0]) / (TEMP_DOMAIN[1] - TEMP_DOMAIN[0])), 200];
    },
    updateTriggers: { getPosition: [z, state.depthExag], getFillColor: [z] },
  });
}

function wellSticks() {
  const d = state.data.geothermal_wells;
  if (!d) return null;
  const rows = d.features.filter((f) => f.properties.depth_m > 30);
  return new LineLayer({
    id: "well-sticks", data: rows, pickable: true, widthUnits: "pixels", getWidth: 1.6,
    getSourcePosition: (f) => [...f.geometry.coordinates, 0],
    getTargetPosition: (f) => [...f.geometry.coordinates, zDepth(f.properties.depth_m)],
    getColor: (f) => {
      const t = f.properties.max_temp_c;
      return t == null ? [170, 170, 170, 120] : [...ramp("inferno", (t - TEMP_DOMAIN[0]) / (TEMP_DOMAIN[1] - TEMP_DOMAIN[0])), 235];
    },
    updateTriggers: { getTargetPosition: [state.depthExag] },
  });
}

function quakesAtDepth() {
  const d = state.data.earthquakes;
  if (!d) return null;
  return new ScatterplotLayer({
    id: "quakes-depth", data: d.features, pickable: true, radiusUnits: "pixels",
    getPosition: (f) => [...f.geometry.coordinates, zDepth((f.properties.depth_km || 0) * 1000)],
    getRadius: (f) => 1 + Math.pow(f.properties.mag || 2, 1.5),
    getFillColor: [120, 200, 255, 180],
    updateTriggers: { getPosition: [state.depthExag] },
  });
}

function newberryWellPath(flat) {
  const d = state.data.newberry_well_5529_path;
  if (!d) return null;
  const f = d.features[0], head = f.properties.wellhead_elev_m;
  const pts = f.geometry.coordinates;
  // flip: depth below wellhead drawn upward; surface: shown as a beacon above the wellhead
  const path = flat ? pts.map(([x, y, z]) => [x, y, zDepth(head - z)]) : null;
  if (flat) {
    return new PathLayer({
      id: "nwg5529-flip", data: [{ path, props: f.properties }], getPath: (r) => r.path, pickable: true,
      getColor: [0, 245, 212, 255], widthUnits: "pixels", getWidth: 5, capRounded: true,
      updateTriggers: { getPath: [state.depthExag] },
    });
  }
  const [x, y] = pts[0];
  return new LineLayer({
    id: "nwg5529-beacon", data: [{ props: f.properties }], pickable: true,
    getSourcePosition: () => [x, y, 0], getTargetPosition: () => [x, y, 6000],
    getColor: [0, 245, 212, 230], widthUnits: "pixels", getWidth: 3,
    extensions: [terrainExt], terrainDrawMode: "offset",
  });
}

function depthRuler() {
  const x = -124.9, y = 42.05, ticks = [];
  for (let km = 0; km <= 10; km++) ticks.push(km);
  return [
    new LineLayer({
      id: "ruler", data: [0], getSourcePosition: () => [x, y, 0], getTargetPosition: () => [x, y, zDepth(10000)],
      getColor: [255, 255, 255, 200], widthUnits: "pixels", getWidth: 2, updateTriggers: { getTargetPosition: [state.depthExag] },
    }),
    new TextLayer({
      id: "ruler-labels", data: ticks, getPosition: (km) => [x, y, zDepth(km * 1000)],
      getText: (km) => (km % 2 === 0 ? `— ${km} km deep` : "—"), getSize: 12, getColor: [255, 255, 255, 230],
      getTextAnchor: "start", outlineWidth: 2, outlineColor: [0, 0, 0, 255], fontSettings: { sdf: true },
      updateTriggers: { getPosition: [state.depthExag] },
    }),
  ];
}

// ------------------------------------------------------------------ compose
function buildLayers() {
  const m = state.manifest, flat = state.mode === "flip", out = [];
  if (!flat) out.push(terrainLayer());
  else {
    // flat floor so the flipped view still has geography under the stacks
    const H = m.byId.hillshade;
    out.push(new BitmapLayer({ id: "floor", image: DATA + H.file, bounds: H.bounds, opacity: 0.55 }));
  }
  const order = m.layers.filter((l) => l.file && l.file.endsWith(".geojson"));
  // polygons first, then lines, then points so small things stay on top
  const rank = (l) => ({ fill: 0, grid: 1, line: 2, line3d: 3, point: 4 }[(l.style || {}).type] ?? 2);
  order.sort((a, b) => rank(a) - rank(b));
  for (const L of order) {
    if (!state.on.has(L.id)) continue;
    if (L.id === "heat_gradient_points") { if (!flat) out.push(heatOverlay(false)); continue; }
    if (L.id === "newberry_well_5529_path") { out.push(newberryWellPath(flat)); continue; }
    if (flat && (L.id === "geothermal_wells" || L.id === "earthquakes")) continue; // drawn at depth below
    out.push(vectorLayer(L, flat));
  }
  if (state.on.has("population_centers")) out.push(cityLabels(flat));
  if (flat) {
    if (state.on.has("subsurface_columns")) out.push(stackLayer(), stackLabels());
    if (state.on.has("heat_gradient_points")) out.push(heatSlice());
    if (state.on.has("geothermal_wells")) out.push(wellSticks());
    if (state.on.has("earthquakes")) out.push(quakesAtDepth());
    out.push(...depthRuler());
  }
  return out.filter(Boolean);
}

// ------------------------------------------------------------------ tooltips
const fmt = (v) => {
  if (v == null || v === "" || v === "None") return "–";
  if (typeof v === "number") return Math.abs(v) >= 1000 ? v.toLocaleString(undefined, { maximumFractionDigits: 0 }) : +v.toFixed(2);
  if (typeof v === "string" && v.startsWith("http")) return `<a href="${v}" target="_blank">link</a>`;
  return String(v).replace(/</g, "&lt;");
};
const label = (k) => ({
  voltage_kv: "Voltage (kV)", volt_band: "Voltage band", typical_capacity_mw: "Typical capacity (MW)",
  new_line_cost_musd_per_mile_low: "New line $M/mi (low)", new_line_cost_musd_per_mile_high: "New line $M/mi (high)",
  interconnect_note: "Interconnect", geothermal_access: "Geothermal access", governing_law: "Governing law",
  manager_name: "Land manager", temp_c: "Temp (°C)", flow_lpm: "Flow (L/min)", max_temp_c: "Max temp (°C)",
  depth_m: "Depth (m)", gradient_c_per_km: "Gradient (°C/km)", pop_2024: "Population (2024)",
  temp_at_1km_c: "Est. temp @1 km (°C)", temp_at_3km_c: "Est. temp @3 km (°C)", nearest_well_km: "Nearest well (km)",
  max_volt_kv: "Max voltage (kV)", n_lines: "Lines", area_km2: "Area (km²)", lith_class: "Rock class",
  ThematicRockType: "Rock type", ThematicAge: "Age", ThematicLithology: "Lithology", young_volcanic: "Young volcanic",
}[k] || k);

function tooltip({ object, layer }) {
  if (!object || !layer) return null;
  const id = layer.id;
  let title, rows = [];
  if (id === "stacks") {
    const u = object;
    title = `${u.name} <span style="opacity:.7">(${u.col.col_name})</span>`;
    rows = [["Lithology", `${u.lithology || "–"} (${u.lith_type || "–"})`], ["Age (Ma)", `${u.top_age_ma}–${u.bottom_age_ma}`],
      ["Depth (m)", `${u.top_depth_m}–${u.bottom_depth_m}`], ["Est. temp (°C)", `${u.est_temp_top_c}–${u.est_temp_bottom_c}`],
      ["Column gradient", `${u.col.gradient_c_per_km} °C/km (${u.col.gradient_source})`]];
  } else if (id === "heat-slice") {
    const p = object.properties, z = state.sliceDepth;
    title = `Heat slice @ ${(z / 1000).toFixed(2)} km`;
    rows = [["Est. temp (°C)", fmt(10 + (p.gradient_c_per_km * z) / 1000)], ["Gradient (°C/km)", fmt(p.gradient_c_per_km)],
      ["Nearest well (km)", fmt(p.nearest_well_km)]];
  } else if (id.startsWith("nwg5529")) {
    const p = object.props || object.properties;
    title = p.name;
    rows = [["Wellhead elev (m)", fmt(p.wellhead_elev_m)], ["Total depth TVD (m)", fmt(p.total_depth_tvd_m)], ["Note", p.note]];
  } else {
    const lid = id.replace(/^v-/, "").replace(/-(flat|terrain)$/, "").replace("well-sticks", "geothermal_wells").replace("quakes-depth", "earthquakes");
    const L = state.manifest.byId[lid];
    const p = object.properties || {};
    if (!L) return null;
    title = L.title;
    rows = (L.tooltip || []).map((k) => [label(k), fmt(p[k])]);
  }
  const html = `<b>${title}</b><br/>` + rows.map(([k, v]) => `<span style="opacity:.7">${k}:</span> ${v}`).join("<br/>");
  return { html, style: { backgroundColor: "rgba(14,17,22,0.95)", color: "#e8ecf1", border: "1px solid #333" } };
}

// ------------------------------------------------------------------ UI: panel, legend, toast
function swatch(L) {
  const s = L.style || {};
  if (s.color) return s.color;
  if (s.categories) return Object.values(s.categories)[0];
  if (s.ramp) return `rgb(${ramp(s.ramp, 0.7).join(",")})`;
  return "#aaa";
}

function renderPanel() {
  const m = state.manifest, box = document.getElementById("layers");
  const groups = {};
  for (const L of m.layers) {
    if (!L.file || L.file.endsWith(".png")) continue;
    (groups[L.group] ||= []).push(L);
  }
  box.innerHTML = "";
  for (const [g, title] of Object.entries(m.groups)) {
    if (!groups[g]) continue;
    const div = document.createElement("div");
    div.className = "group";
    div.innerHTML = `<h3>${title}</h3>`;
    for (const L of groups[g]) {
      const flipOnly = FLIP_ONLY.has(L.id);
      const row = document.createElement("label");
      row.className = "item" + (state.loading.has(L.id) ? " loading" : "");
      const count = L.features != null ? L.features.toLocaleString() : "";
      row.innerHTML = `<input type="checkbox" ${state.on.has(L.id) ? "checked" : ""}/>` +
        `<span class="sw" style="background:${swatch(L)}"></span><span>${L.title}${flipOnly ? " <em style='opacity:.6'>(flip view)</em>" : ""}</span>` +
        `<span class="count">${count}</span>`;
      row.querySelector("input").addEventListener("change", (e) => {
        if (e.target.checked) { state.on.add(L.id); ensureData(L.id); } else state.on.delete(L.id);
        update();
      });
      div.appendChild(row);
    }
    box.appendChild(div);
  }
}

function renderLegend() {
  const m = state.manifest, el = document.getElementById("legend"), parts = [];
  const rampBar = (name, lo, hi, units) =>
    `<div class="ramp" style="background:linear-gradient(90deg,${RAMPS[name].map((c) => `rgb(${c})`).join(",")})"></div>` +
    `<div class="ends"><span>${lo}</span><span>${units || ""}</span><span>${hi}</span></div>`;
  const flat = state.mode === "flip";
  for (const L of m.layers) {
    if (!state.on.has(L.id)) continue;
    const s = L.style || {};
    if (L.id === "subsurface_columns" && flat) {
      if (state.stackColor === "temp") parts.push(`<h4>Rock stacks – est. temperature</h4>` + rampBar("inferno", TEMP_DOMAIN[0], TEMP_DOMAIN[1], "°C"));
      else parts.push(`<h4>Rock stacks – rock type</h4>` + Object.entries(LITH_TYPE_COLORS).map(([k, c]) => `<div class="cat"><i style="background:${c}"></i>${k}</div>`).join(""));
      parts.push(`<div class="caveat">Macrostrat column depths are approximate; units with unknown thickness are hidden.</div>`);
      continue;
    }
    if (L.id === "heat_gradient_points") {
      if (flat) parts.push(`<h4>Heat slice @ ${(state.sliceDepth / 1000).toFixed(2)} km – est. temperature</h4>` + rampBar("inferno", TEMP_DOMAIN[0], TEMP_DOMAIN[1], "°C"));
      else parts.push(`<h4>Apparent geothermal gradient</h4>` + rampBar("inferno", 20, 150, "°C/km"));
      parts.push(`<div class="caveat">${s.caveat || ""}</div>`);
      continue;
    }
    if (L.id === "geothermal_wells" && flat) {
      parts.push(`<h4>Wells (stick = depth) – max temperature</h4>` + rampBar("inferno", TEMP_DOMAIN[0], TEMP_DOMAIN[1], "°C"));
      continue;
    }
    if (s.categories) {
      parts.push(`<h4>${L.title}</h4>` + Object.entries(s.categories).map(([k, c]) => `<div class="cat"><i style="background:${c}"></i>${k.replace(/_/g, " ")}</div>`).join(""));
    } else if (s.ramp) {
      const [lo, hi] = s.domain || L._domain || ["", ""];
      parts.push(`<h4>${L.title} – ${label(s.color_by)}</h4>` + rampBar(s.ramp, fmt(lo), fmt(hi)));
    }
  }
  el.innerHTML = parts.join("");
}

let toastTimer;
function toast(msg, ms) {
  const el = document.getElementById("toast");
  clearTimeout(toastTimer);
  if (!msg) { el.classList.add("hidden"); return; }
  el.textContent = msg;
  el.classList.remove("hidden");
  if (ms) toastTimer = setTimeout(() => el.classList.add("hidden"), ms);
}

function setModeNote() {
  document.getElementById("mode-note").innerHTML = state.mode === "flip"
    ? `Flipped: the ground is a flat floor and everything underground is drawn <b>upward</b> — taller = deeper (×${state.depthExag}). Heat slice floats at the chosen depth.`
    : `Surface layers draped on 3D terrain (×${state.terrainExag}). Click <b>Flip</b> to turn the map over and see rock layers, wells and heat at depth.`;
  document.getElementById("surface-controls").classList.toggle("hidden", state.mode === "flip");
  document.getElementById("flip-controls").classList.toggle("hidden", state.mode !== "flip");
  document.getElementById("mode-surface").classList.toggle("active", state.mode === "surface");
  document.getElementById("mode-flip").classList.toggle("active", state.mode === "flip");
  document.getElementById("terrain-exag-val").textContent = `×${state.terrainExag}`;
  document.getElementById("depth-exag-val").textContent = `×${state.depthExag}`;
  document.getElementById("slice-val").textContent = `${(state.sliceDepth / 1000).toFixed(2)} km`;
}

// ------------------------------------------------------------------ main
let deckgl;
function update() {
  if (!deckgl) return;
  deckgl.setProps({ layers: buildLayers() });
  redrawSoon();
  renderLegend();
  setModeNote();
}

function flyTo(key) {
  let v = VIEWS[key];
  // flipped objects are tens of km tall, so pull the camera back to see them from outside
  if (state.mode === "flip" && key !== "oregon") v = { ...v, zoom: v.zoom - 2.3, pitch: 60 };
  deckgl.setProps({
    initialViewState: { ...v, maxPitch: 85, transitionDuration: 1800, transitionInterpolator: new deck.FlyToInterpolator() },
  });
}

async function main() {
  state.manifest = await loadManifest();
  DEFAULT_ON.forEach((id) => state.on.add(id));
  document.getElementById("attrib").innerHTML =
    "Data: DOGAMI (GTILO, OGDC-8, VVO), USGS (3DEP, ComCat), U.S. Census, HIFLD via Oregon Spatial Data Library, BLM, USFS, Wilderness Connect, Macrostrat (CC-BY 4.0), DOE GDR. " +
    "Imagery: Sentinel-2 cloudless 2016 © EOX (CC-BY 4.0, contains modified Copernicus data) / Esri World Imagery. Terrain: AWS Terrain Tiles. Built " + state.manifest.built + ".";

  deckgl = new DeckGL({
    container: "map",
    initialViewState: { ...VIEWS.oregon, maxPitch: 85 },
    controller: { inertia: true },
    getTooltip: tooltip,
    layers: [],
    parameters: { clearColor: [0.02, 0.03, 0.04, 1] },
  });
  window.deckgl = deckgl; // for debugging in the console
  // deck.gl does not always schedule a frame when the draping cover for newly loaded terrain/imagery
  // tiles becomes ready, which leaves the ground black until the next interaction. A 1 fps heartbeat
  // (one cheap redraw per second) keeps the view current.
  setInterval(() => deckgl.redraw("heartbeat"), 1000);

  // controls
  // Flip switches on the underground layers it needs and switches them back off on return,
  // leaving alone any the user had already turned on.
  let autoOn = [];
  document.getElementById("mode-surface").onclick = () => {
    if (state.mode === "surface") return;
    state.mode = "surface";
    autoOn.forEach((id) => state.on.delete(id));
    autoOn = [];
    renderPanel(); update();
  };
  document.getElementById("mode-flip").onclick = () => {
    if (state.mode === "flip") return;
    state.mode = "flip";
    autoOn = ["subsurface_columns", "heat_gradient_points", "geothermal_wells"].filter((id) => !state.on.has(id));
    autoOn.forEach((id) => { state.on.add(id); ensureData(id); });
    renderPanel(); update();
  };
  const bind = (id, key, num = true) => document.getElementById(id).addEventListener("input", (e) => {
    state[key] = num ? Number(e.target.value) : e.target.value; update();
  });
  bind("basemap", "basemap", false);
  bind("terrain-exag", "terrainExag");
  bind("depth-exag", "depthExag");
  bind("slice-depth", "sliceDepth");
  bind("stack-color", "stackColor", false);
  document.getElementById("panel-toggle").onclick = () => document.getElementById("panel").classList.toggle("collapsed");
  if (window.innerWidth <= 760) document.getElementById("panel").classList.add("collapsed");
  document.querySelectorAll(".fly").forEach((b) => (b.onclick = () => flyTo(b.dataset.fly)));

  renderPanel();
  update();
  await Promise.all([...state.on].map(ensureData));
}

main().catch((e) => { console.error(e); toast("Failed to start: " + e.message); });
