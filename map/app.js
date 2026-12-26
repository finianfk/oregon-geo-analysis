/* Oregon geothermal layers.
 *
 * The state is one matte-white 3D block (3DEP terrain on top, plain base). Click a rock-layer region
 * (a Macrostrat column area) and that chunk of earth rises out of the map in the region's exact shape,
 * splitting into its rock layers one by one, with a thermometer beside it showing estimated temperature
 * by depth. The camera orbits in a 180° cradle above the map and can never go underneath.
 *
 * Units: 1 scene unit = 1 km horizontally; terrain vertical = km × VEX. x = east, z = south, y = up.
 */
import * as THREE from "three";
import { OrbitControls } from "./vendor/three/OrbitControls.js";
import { openPlant } from "./plant.js";
import { openDrill } from "./drill.js";

const DATA = "../data/web/";
const VEX = 8;          // terrain vertical exaggeration
const BASE = 3;         // km of plain base under sea level
const STEP = 4;         // DEM pixels per surface-grid cell (~1.1 km)
const KM_LAT = 110.574;
const LAT0 = 44.15, LON0 = -120.5;
const KM_LON = 111.32 * Math.cos((LAT0 * Math.PI) / 180);
const PRINT = "#f1eee8";
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const X = (lon) => (lon - LON0) * KM_LON;
const Z = (lat) => -(lat - LAT0) * KM_LAT;
const LON = (x) => LON0 + x / KM_LON;
const LAT = (z) => LAT0 - z / KM_LAT;
const ease = (t) => 1 - (1 - clamp(t, 0, 1)) ** 3;
const easeInOut = (t) => (t = clamp(t, 0, 1), t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

// ------------------------------------------------------------------ rock families
const FAMILIES = [
  { id: "mafic", label: "Basalt & andesite", color: "#4a4560", lith: ["basalt", "andesite", "volcanic", "greenstone", "gabbro"] },
  { id: "silicic", label: "Tuff, ash & rhyolite", color: "#e2a7a3", lith: ["tuff", "welded tuff", "ash", "rhyolite", "dacite"] },
  { id: "volcsed", label: "Volcanic sediments", color: "#c39a80", lith: ["volcaniclastic", "breccia"] },
  { id: "loose", label: "Sand, gravel & silt", color: "#eedca9", lith: ["sand", "gravel", "silt", "clay", "mud"] },
  { id: "sandstone", label: "Sandstone & conglomerate", color: "#d3a15d", lith: ["sandstone", "arenite", "quartz arenite", "arkose", "litharenite", "greywacke", "graywacke", "conglomerate", "siliciclastic"] },
  { id: "shale", label: "Shale, siltstone & mudstone", color: "#9b9586", lith: ["shale", "siltstone", "mudstone", "claystone", "argillite"] },
  { id: "carbonate", label: "Limestone, chert & diatomite", color: "#a8c6d6", lith: ["limestone", "carbonate", "chert", "diatomite"] },
  { id: "intrusive", label: "Granite & intrusive", color: "#dc8463", lith: ["granite", "granodiorite", "diorite", "monzonite", "syenite", "plutonic"] },
  { id: "meta", label: "Metamorphic", color: "#628d6f", lith: ["phyllite", "schist", "amphibolite", "metamorphic"] },
];
const FAMILY_OF = {};
for (const f of FAMILIES) for (const l of f.lith) FAMILY_OF[l] = f;
const TYPE_FAMILY = { volcanic: "mafic", plutonic: "intrusive", siliciclastic: "sandstone", carbonate: "carbonate",
  chemical: "carbonate", metamorphic: "meta", metasedimentary: "meta", metavolcanic: "meta" };
const familyOf = (u) => FAMILY_OF[u.lithology] || FAMILIES.find((f) => f.id === TYPE_FAMILY[u.lith_type]) || FAMILIES[5];

const INFERNO = [[0, 0, 4], [87, 16, 110], [188, 55, 84], [249, 142, 9], [252, 255, 164]];
const TEMP = [10, 300];
function inferno(t) {
  t = clamp(Number.isFinite(t) ? t : 0, 0, 1);
  const x = t * (INFERNO.length - 1), i = Math.min(Math.floor(x), INFERNO.length - 2), f = x - i;
  return INFERNO[i].map((v, k) => Math.round(v + (INFERNO[i + 1][k] - v) * f));
}
const tempColor = (t) => {
  // keep the very coldest end off black so the tube still reads as a thermometer
  const [r, g, b] = inferno(0.12 + 0.88 * ((t - TEMP[0]) / (TEMP[1] - TEMP[0])));
  return new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
};

// ------------------------------------------------------------------ overlays painted on the top
const GROUPS = [
  ["resource", "Geothermal resource"],
  ["development", "Development & investment"],
  ["grid", "Grid"],
  ["constraints", "Constraints"],
  ["geology", "Geology & hazards"],
];
const OVERLAYS = [
  { id: "temp", group: "resource", label: "Heat at depth (3 or 5 km)", type: "temp", depth: 3, dot: "linear-gradient(135deg,#57106e,#f98e09,#fcffa4)" },
  { id: "potential", group: "resource", label: "Potential sites", type: "suit", dot: "linear-gradient(135deg,#f5d9b0,#df8a43,#b8601f)" },
  { id: "sage_grouse", group: "constraints", label: "Sage-grouse habitat", type: "habitat", file: "investment/sage_grouse.geojson", dot: "#7d9a55" },
  { id: "geothermal_leases", group: "development", label: "Geothermal leases", type: "tier", file: "pipeline/geothermal_leases.geojson", dot: "linear-gradient(135deg,#0b4a5c,#3c97a8,#8cc3cc)" },
  { id: "geothermal_pending", group: "development", parent: "geothermal_leases", label: "Pending & proposed", type: "tier", dashed: true, file: "pipeline/geothermal_pending.geojson", dot: "linear-gradient(135deg,#8cc3cc,#bcd9de)" },
  { id: "regions", group: "geology", label: "Rock-layer regions", type: "regions", dot: "#9a9a9a" },
  { id: "geology_faults", group: "geology", label: "Faults", type: "line", color: "rgba(70,60,60,0.55)", w: 1.4, dot: "#6b5f5f" },
  { id: "transmission_lines", group: "grid", label: "Transmission lines", type: "kv", dot: "linear-gradient(135deg,#c3cbd3,#5a6f84,#17222f)" },
  { id: "volcanic_vents", group: "resource", label: "Volcanic vents", type: "point", color: "#8a4a35", r: 6.5 },
  { id: "hot_springs", group: "resource", label: "Hot springs", type: "point", color: "#2f86c6", r: 4 },
  { id: "geothermal_wells", group: "resource", label: "Geothermal wells", type: "point", color: "#b07a2a", r: 2.5 },
  { id: "earthquakes", group: "geology", label: "Earthquakes", type: "point", color: "#4b4b4f", r: 7, stroke: 1.3, rOf: (p) => 7 + Math.max(0, (+p.mag || 2) - 2) * 3 },
  { id: "interconnection_queue", group: "development", label: "Grid-connection requests", type: "point", file: "investment/interconnection_queue.geojson", color: "#33475b", dot: "#33475b", r: 10, stroke: 2.5,
    rOf: (p) => (p.active ? 11 : 6.5), colorOf: (p) => (p.active ? "#33475b" : "#b5bec7") },
];
const byId = (id) => OVERLAYS.find((o) => o.id === id);
const isOn = (o) => o.on && (!o.parent || byId(o.parent).on); // a sub-layer shows only while its parent is on
const NO_FETCH = ["regions", "suit", "temp"];

// transmission voltage classes: colour + width rise with voltage
const KV = [
  { min: 0, label: "Under 69 kV", color: "#c3cbd3", w: 1.4 },
  { min: 69, label: "69–100 kV", color: "#a3afbb", w: 1.9 },
  { min: 115, label: "115–138 kV", color: "#8393a3", w: 2.5 },
  { min: 230, label: "230 kV", color: "#64788c", w: 3.4 },
  { min: 345, label: "345 kV", color: "#485c72", w: 4.2 },
  { min: 500, label: "500 kV", color: "#2f4259", w: 5.2 },
  { min: 1000, label: "1,000 kV DC (Pacific Intertie)", color: "#17222f", w: 6.5 },
];
const kvClass = (kv) => KV.reduce((c, k) => (kv >= k.min ? k : c), KV[0]);

// ------------------------------------------------------------------ loading
const statusEl = document.getElementById("status");
const setStatus = (t) => (statusEl.textContent = t || "");
const fetchJSON = async (u) => {
  const r = await fetch(u);
  if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`);
  return r.json();
};
const loadImage = (u) => new Promise((res, rej) => {
  const im = new Image();
  im.onload = () => res(im);
  im.onerror = () => rej(new Error("could not load " + u));
  im.src = u;
});

let DEM, HILL, SUIT = null, COLS, REGIONS, RINGS, PLANTS = { plants: [], tax_rules: {} }, PIPE = null, INVEST = null, TDEPTH = null;
const TEMP_IMG = {};
const tierOf = (id) => PIPE?.tiers.find((t) => t.id === id) || { label: id, color: "#999", rank: 5 };

async function loadAll() {
  const manifest = await fetchJSON(DATA + "layers.json");
  const L = (id) => manifest.layers.find((l) => l.id === id);
  const terr = L("terrain"), hill = L("hillshade");
  const [blob, cols, colPolys, oregon] = await Promise.all([
    fetch(DATA + terr.file).then((r) => r.blob()),
    fetchJSON(DATA + "subsurface/subsurface_columns.json"),
    fetchJSON(DATA + "vector/subsurface_column_polygons.geojson"),
    fetchJSON(DATA + "vector/oregon_boundary.geojson"),
  ]);
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const cv = document.createElement("canvas");
  cv.width = bmp.width; cv.height = bmp.height;
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  const px = ctx.getImageData(0, 0, cv.width, cv.height).data, d = terr.elevation_decoder;
  const z = new Float32Array(cv.width * cv.height);
  for (let i = 0; i < z.length; i++) {
    z[i] = px[4 * i + 3] < 128 ? NaN : (d.offset + px[4 * i] * d.rScaler + px[4 * i + 1] * d.gScaler + px[4 * i + 2] * d.bScaler) / 1000;
  }
  DEM = { z, W: cv.width, H: cv.height, b: terr.bounds };
  HILL = { img: await loadImage(DATA + hill.file), b: hill.bounds };
  const suit = L("suitability"), sites = L("potential_sites");
  if (suit && sites) {
    try {
      const [img, gj, meta, contours] = await Promise.all([loadImage(DATA + suit.file), fetchJSON(DATA + sites.file), fetchJSON(DATA + suit.meta),
        suit.contours ? fetchJSON(DATA + suit.contours).catch(() => null) : null]);
      SUIT = { img, b: suit.bounds, sites: gj.features, meta, contours };
    } catch (e) { console.warn("potential sites not built; run the pipeline", e); }
  }

  COLS = cols.map((c) => {
    const bands = c.units.filter((u) => u.thickness_m > 0).sort((a, b) => a.top_depth_m - b.top_depth_m)
      .map((u) => ({ top: u.top_depth_m, bot: u.bottom_depth_m, unit: u, fam: familyOf(u) }));
    return { ...c, bands, deepest: bands.length ? bands[bands.length - 1].bot : 0, skipped: c.units.filter((u) => !(u.thickness_m > 0)) };
  });
  const byId = new Map(COLS.map((c, i) => [c.col_id, i]));
  REGIONS = colPolys.features.map((f) => {
    const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
    const rings = polys.flat();
    let bb = [Infinity, Infinity, -Infinity, -Infinity];
    for (const r of rings) for (const [x, y] of r) bb = [Math.min(bb[0], x), Math.min(bb[1], y), Math.max(bb[2], x), Math.max(bb[3], y)];
    return { ci: byId.get(f.properties.col_id), polys, rings, bb };
  }).filter((p) => p.ci != null);
  try { PLANTS = await fetchJSON(DATA + "plants/geothermal_plants.json"); } catch { console.warn("no plant profiles; run the pipeline"); }
  try { PIPE = await fetchJSON(DATA + "pipeline/pipeline_meta.json"); } catch { console.warn("no lease pipeline; run the pipeline"); }
  try { [INVEST, TDEPTH] = await Promise.all([fetchJSON(DATA + "investment/investment.json"), fetchJSON(DATA + "investment/temp_at_depth.json")]); }
  catch { console.warn("no investment data; run the pipeline"); }
  RINGS = oregon.features.flatMap((f) => (f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates)).map((p) => p[0]);
}

// ------------------------------------------------------------------ geometry helpers
function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const inOregon = (lon, lat) => RINGS.some((r) => inRing(lon, lat, r));
function regionAt(lon, lat) {
  for (const R of REGIONS) {
    if (lon < R.bb[0] || lon > R.bb[2] || lat < R.bb[1] || lat > R.bb[3]) continue;
    let inside = false;
    for (const r of R.rings) if (inRing(lon, lat, r)) inside = !inside;
    if (inside) return R;
  }
  return null;
}

function blurNaN(src, W, H, r, passes = 1) {
  let v = new Float32Array(src.length), w = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) { const ok = !Number.isNaN(src[i]); v[i] = ok ? src[i] : 0; w[i] = ok ? 1 : 0; }
  const tv = new Float32Array(src.length), tw = new Float32Array(src.length);
  const pass = (a, b, horiz) => {
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += a[horiz ? j * W + clamp(i + k, 0, W - 1) : clamp(j + k, 0, H - 1) * W + i];
      b[j * W + i] = s;
    }
  };
  for (let p = 0; p < passes; p++) {
    pass(v, tv, true); pass(tv, v, false);
    pass(w, tw, true); pass(tw, w, false);
    for (let i = 0; i < v.length; i++) { v[i] = w[i] > 1e-6 ? v[i] / w[i] : NaN; w[i] = Number.isNaN(v[i]) ? 0 : 1; if (!w[i]) v[i] = 0; }
  }
  return v.map((x, i) => (w[i] ? x : NaN));
}

let GR;
function buildGrid() {
  const { z, W, H, b } = DEM;
  const GW = Math.floor((W - 1) / STEP) + 1, GH = Math.floor((H - 1) / STEP) + 1;
  const raw = new Float32Array(GW * GH);
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) raw[j * GW + i] = z[j * STEP * W + i * STEP];
  const near = blurNaN(raw, GW, GH, 3, 2);
  const elev = raw.map((v, i) => (Number.isNaN(v) ? (Number.isNaN(near[i]) ? 0 : near[i]) : v));
  const m = document.createElement("canvas");
  m.width = GW; m.height = GH;
  const mx = m.getContext("2d", { willReadFrequently: true });
  mx.fillStyle = mx.strokeStyle = "#fff"; mx.lineWidth = 3;
  mx.beginPath();
  for (const r of RINGS) r.forEach(([lon, lat], k) => {
    const x = (((lon - b[0]) / (b[2] - b[0])) * W) / STEP, y = (((b[3] - lat) / (b[3] - b[1])) * H) / STEP;
    k ? mx.lineTo(x, y) : mx.moveTo(x, y);
  });
  mx.fill(); mx.stroke();
  const mask = mx.getImageData(0, 0, GW, GH).data;
  GR = {
    GW, GH, elev,
    lonOf: (i) => b[0] + ((i * STEP + 0.5) / W) * (b[2] - b[0]),
    latOf: (j) => b[3] - ((j * STEP + 0.5) / H) * (b[3] - b[1]),
    inside: (i, j) => mask[4 * (j * GW + i)] > 0,
  };
}
function elevAt(lon, lat) {
  const { W, H, b } = DEM;
  const fi = clamp((((lon - b[0]) / (b[2] - b[0])) * W - 0.5) / STEP, 0, GR.GW - 1);
  const fj = clamp((((b[3] - lat) / (b[3] - b[1])) * H - 0.5) / STEP, 0, GR.GH - 1);
  const i0 = Math.min(Math.floor(fi), GR.GW - 2), j0 = Math.min(Math.floor(fj), GR.GH - 2), ti = fi - i0, tj = fj - j0, N = GR.GW, e = GR.elev;
  return (e[j0 * N + i0] * (1 - ti) + e[j0 * N + i0 + 1] * ti) * (1 - tj) + (e[(j0 + 1) * N + i0] * (1 - ti) + e[(j0 + 1) * N + i0 + 1] * ti) * tj;
}

// ------------------------------------------------------------------ scene
const container = document.getElementById("scene");
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.setClearColor(0xffffff);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(30, innerWidth / innerHeight, 1, 20000);

// Cradle orbit: tilt between near top-down and ~65°, swing 90° either side of north-up, never underneath.
const HOME = { target: new THREE.Vector3(25, 0, 10), pos: new THREE.Vector3(-120, 900, 1150) };
const controls = new OrbitControls(camera, renderer.domElement);
Object.assign(controls, {
  enableDamping: true, dampingFactor: 0.08, rotateSpeed: 0.6, zoomSpeed: 0.9, panSpeed: 0.8,
  minPolarAngle: 0.05, maxPolarAngle: 1.13, minAzimuthAngle: -Math.PI / 2, maxAzimuthAngle: Math.PI / 2,
  minDistance: 8, maxDistance: 2200, screenSpacePanning: false, zoomToCursor: true,
});
controls.addEventListener("change", () => {
  const t = controls.target;
  const cx = clamp(t.x, -360, 360), cy = clamp(t.y, -20, 260), cz = clamp(t.z, -260, 260);
  if (cx !== t.x || cy !== t.y || cz !== t.z) {
    const d = new THREE.Vector3(cx - t.x, cy - t.y, cz - t.z);
    t.add(d); camera.position.add(d);
  }
});

scene.add(new THREE.HemisphereLight(0xffffff, 0xd8d4cc, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(-260, 620, 300);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
Object.assign(sun.shadow.camera, { left: -440, right: 440, top: 340, bottom: -340, near: 50, far: 1800 });
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.6;
scene.add(sun);
const fill = new THREE.DirectionalLight(0xffffff, 0.5);
fill.position.set(300, 200, -300);
scene.add(fill);

const model = new THREE.Group();
scene.add(model);

// Painted top texture in lon/lat space over the DEM bounds; transparent outside Oregon.
const CW = 4096;
let CH, topCanvas, topCtx, topTex, overlayCanvas;
const px = (lon) => ((lon - DEM.b[0]) / (DEM.b[2] - DEM.b[0])) * CW;
const py = (lat) => ((DEM.b[3] - lat) / (DEM.b[3] - DEM.b[1])) * CH;

const topMat = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0, alphaTest: 0.5 });
const wallMat = new THREE.MeshStandardMaterial({ color: 0xe6e2da, roughness: 0.95, metalness: 0 });
let topMesh, wallMesh;

function buildTop() {
  const { GW, GH, elev, lonOf, latOf, inside } = GR;
  const pos = new Float32Array(GW * GH * 3), uv = new Float32Array(GW * GH * 2);
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
    const k = j * GW + i, lon = lonOf(i), lat = latOf(j);
    pos.set([X(lon), elev[k] * VEX, Z(lat)], 3 * k);
    uv.set([px(lon) / CW, 1 - py(lat) / CH], 2 * k);
  }
  const idx = [];
  for (let j = 0; j < GH - 1; j++) for (let i = 0; i < GW - 1; i++) {
    if (!(inside(i, j) || inside(i + 1, j) || inside(i, j + 1) || inside(i + 1, j + 1))) continue;
    const a = j * GW + i, b = a + 1, c = a + GW, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  topMesh = new THREE.Mesh(g, topMat);
  topMesh.castShadow = topMesh.receiveShadow = true;
  topMesh.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: topTex, alphaTest: 0.5 });
  model.add(topMesh);
}

/** Plain base: a wall all the way around the outline, from the terrain down to BASE km below sea level. */
function buildWalls() {
  const pos = [];
  for (const ring of RINGS) {
    const P = [];
    for (let k = 0; k < ring.length - 1; k++) {
      const [a, b] = [ring[k], ring[k + 1]];
      const n = Math.max(1, Math.ceil(Math.hypot((b[0] - a[0]) * KM_LON, (b[1] - a[1]) * KM_LAT) / 1.5));
      for (let s = 0; s < n; s++) P.push([a[0] + ((b[0] - a[0]) * s) / n, a[1] + ((b[1] - a[1]) * s) / n]);
    }
    P.push(P[0]);
    const pts = P.map(([lon, lat]) => [X(lon), elevAt(lon, lat) * VEX, Z(lat)]);
    const yb = -BASE * VEX;
    for (let s = 0; s < pts.length - 1; s++) {
      const [ax, ay, az] = pts[s], [bx, by, bz] = pts[s + 1];
      pos.push(ax, ay, az, ax, yb, az, bx, yb, bz, ax, ay, az, bx, yb, bz, bx, by, bz);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  wallMat.side = THREE.DoubleSide;
  wallMesh = new THREE.Mesh(g, wallMat);
  wallMesh.castShadow = true;
  model.add(wallMesh);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(5000, 5000), new THREE.ShadowMaterial({ opacity: 0.08 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -BASE * VEX - 4;
  floor.receiveShadow = true;
  model.add(floor);
}

// ------------------------------------------------------------------ painting the top
const vecCache = {};
async function loadOverlay(o) {
  if (o.type === "temp") { // the two depth images load on first use
    const d = o.depth;
    TEMP_IMG[d] ||= await loadImage(DATA + `raster/temp_${d}km.png`);
    return;
  }
  if (NO_FETCH.includes(o.type)) return;
  vecCache[o.id] ||= fetchJSON(DATA + (o.file || `vector/${o.id}.geojson`));
  o.data = await vecCache[o.id];
}
let tierScratch = null, suitScratch = null;
const TIER_STROKE = { leased_quiet: "#4f97a6", proposed: "#5f9cab" }; // pale steps get a darker outline so they read on light ground
const SUIT_BANDS = ["#f5d9b0", "#eeb575", "#df8a43", "#b8601f"];
const trace = (c, coords) => coords.forEach(([lon, lat], k) => (k ? c.lineTo(px(lon), py(lat)) : c.moveTo(px(lon), py(lat))));
/** Draw the vector/raster overlays into canvas context c. view = null: the whole-state base texture;
 *  otherwise a close-up patch, drawn in base-texture coordinates through a scale transform. PS keeps
 *  lines and dots readable but not huge at the patch's higher resolution. */
let PS = 1;
/** Dots (vents, springs, wells, quakes) shrink faster than lines in the close-up: k^-1.15 keeps them about the
 *  size they are in the state view (k^-0.5 made a vent ~40 px wide near Newberry), with no jump as the patch loads. */
let PT = 1, ZOOMED = false;
/** While zoomed in, the base texture still shows beyond the patch, where state-scale dots (~1 km wide) look
 *  like blotches; they shrink with the patch size and come back when the patch is dropped. */
let BASE_DOT = 1;
const setScale = (view) => { ZOOMED = !!view; PS = view ? 1 / Math.sqrt(view.k) : 1; PT = view ? Math.pow(view.k, -1.15) : BASE_DOT; };
const dotR = (r) => (ZOOMED ? Math.max(r * PT, 1.6 * PS * PS) : r * PT); // floor: ~1.6 patch px, so wells stay visible
function setBaseDot(f) { // repaints the base overlay only when the size changes noticeably
  if (Math.abs(f - BASE_DOT) < 0.08) return;
  BASE_DOT = f;
  paintOverlaysInto(overlayCanvas.getContext("2d"), null);
}
const viewXf = (c, view) => (view ? c.setTransform(view.k, 0, 0, view.k, -view.ox * view.k, -view.oy * view.k) : c.setTransform(1, 0, 0, 1, 0, 0));
function paintOverlays() {
  paintOverlaysInto(overlayCanvas.getContext("2d"), null);
  if (patch) paintOverlaysInto(patch.ov.getContext("2d"), patch.view);
}
function paintOverlaysInto(c, view) {
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, c.canvas.width, c.canvas.height);
  setScale(view);
  viewXf(c, view);
  for (const o of OVERLAYS) {
    if (!isOn(o) || (!o.data && !NO_FETCH.includes(o.type))) continue;
    c.save();
    if (o.type === "suit") {
      if (SUIT?.contours) { // copper bands from vector contours: crisp at any zoom
        suitScratch ||= document.createElement("canvas");
        suitScratch.width = c.canvas.width; suitScratch.height = c.canvas.height;
        const t = suitScratch.getContext("2d");
        viewXf(t, view);
        SUIT.contours.levels.forEach((L, k) => { // each level = region at or above it; higher levels paint over lower
          t.fillStyle = SUIT_BANDS[k]; t.beginPath(); L.rings.forEach((r) => trace(t, r)); t.fill("evenodd");
        });
        c.globalAlpha = 0.62;
        c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(suitScratch, 0, 0); viewXf(c, view);
        c.globalAlpha = 0.85; c.strokeStyle = "#a4561c"; c.lineJoin = "round";
        SUIT.contours.levels.forEach((L, k) => { c.lineWidth = (0.8 + k * 0.35) * PS; c.beginPath(); L.rings.forEach((r) => trace(c, r)); c.stroke(); });
      } else if (SUIT) {
        const b = SUIT.b;
        c.globalAlpha = 0.75;
        c.imageSmoothingEnabled = true;
        c.drawImage(SUIT.img, px(b[0]), py(b[3]), px(b[2]) - px(b[0]), py(b[1]) - py(b[3]));
      }
    } else if (o.type === "temp") {
      const img = TEMP_IMG[o.depth], b = TDEPTH?.bounds;
      if (img && b) {
        c.globalAlpha = 0.72; c.imageSmoothingEnabled = true;
        c.drawImage(img, px(b[0]), py(b[3]), px(b[2]) - px(b[0]), py(b[1]) - py(b[3]));
      }
    } else if (o.type === "habitat") {
      const polys = (f) => (f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates);
      for (const f of o.data.features) {
        const phma = f.properties.HMA === "PHMA";
        c.fillStyle = phma ? "rgba(92,127,58,0.38)" : "rgba(150,178,110,0.26)";
        c.strokeStyle = phma ? "rgba(70,100,40,0.75)" : "rgba(110,140,75,0.5)"; c.lineWidth = (1.2) * PS;
        for (const p of polys(f)) { c.beginPath(); p.forEach((r) => trace(c, r)); c.fill("evenodd"); c.stroke(); }
      }
    } else if (o.type === "regions") {
      c.strokeStyle = "rgba(60,60,60,0.45)"; c.lineWidth = (2) * PS; c.setLineDash([10 * PS, 7 * PS]);
      for (const R of REGIONS) for (const r of R.rings) { c.beginPath(); trace(c, r); c.stroke(); }
    } else if (o.type === "point") {
      c.fillStyle = o.color; c.strokeStyle = "rgba(255,255,255,0.9)"; c.lineWidth = (o.stroke ?? (o.r > 6 ? 3 : 0.8)) * Math.max(PT, PS * PS * 0.5);
      const feats = o.rOf ? [...o.data.features].sort((a, b) => o.rOf(a.properties) - o.rOf(b.properties)) : o.data.features;
      for (const f of feats) {
        const g = f.geometry;
        if (!g || g.type !== "Point") continue;
        const r = o.rOf ? o.rOf(f.properties) : o.r;
        if (o.colorOf) c.fillStyle = o.colorOf(f.properties);
        c.beginPath(); c.ellipse(px(g.coordinates[0]), py(g.coordinates[1]), dotR(r), dotR(r) * (KM_LON / KM_LAT), 0, 0, Math.PI * 2); c.fill(); c.stroke();
      }
    } else if (o.type === "line") {
      c.strokeStyle = o.color; c.lineWidth = (o.w) * PS; c.lineJoin = c.lineCap = "round";
      c.beginPath();
      for (const f of o.data.features) {
        const g = f.geometry;
        if (g) linesOf(g).forEach((l) => trace(c, l));
      }
      c.stroke();
    } else if (o.type === "kv") {
      c.lineJoin = c.lineCap = "round";
      for (const k of KV) { // low voltage first so the big lines draw on top
        c.strokeStyle = k.color; c.lineWidth = (k.w) * PS;
        c.beginPath();
        for (const f of o.data.features) {
          const g = f.geometry, kv = f.properties.voltage_kv;
          if (!g || kv == null || kvClass(kv) !== k) continue;
          linesOf(g).forEach((l) => trace(c, l));
        }
        c.stroke();
      }
    } else if (o.type === "tier") {
      const polys = (f) => (f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.type === "MultiPolygon" ? f.geometry.coordinates : []);
      const feats = [...o.data.features].sort((a, b) => b.properties.tier_rank - a.properties.tier_rank); // likeliest on top
      tierScratch ||= document.createElement("canvas");
      tierScratch.width = c.canvas.width; tierScratch.height = c.canvas.height;
      const t = tierScratch.getContext("2d");
      viewXf(t, view);
      for (const f of feats) {
        t.fillStyle = tierOf(f.properties.tier).color;
        for (const p of polys(f)) { t.beginPath(); p.forEach((r) => trace(t, r)); t.fill("evenodd"); }
      }
      c.globalAlpha = o.dashed ? 0.42 : 0.55;
      c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(tierScratch, 0, 0); viewXf(c, view);
      c.globalAlpha = 1; c.lineWidth = (o.dashed ? 2 : 1.8) * PS; c.lineJoin = "round";
      if (o.dashed) c.setLineDash([7 * PS, 5 * PS]);
      for (const f of feats) {
        c.strokeStyle = TIER_STROKE[f.properties.tier] || tierOf(f.properties.tier).color;
        for (const p of polys(f)) { c.beginPath(); p.forEach((r) => trace(c, r)); c.stroke(); }
      }
    } else if (o.type === "poly") {
      c.fillStyle = o.color + "55"; c.strokeStyle = o.color; c.lineWidth = (2) * PS;
      for (const f of o.data.features) {
        const g = f.geometry;
        if (!g) continue;
        for (const p of g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []) {
          c.beginPath(); p.forEach((r) => trace(c, r)); c.fill("evenodd"); c.stroke();
        }
      }
    }
    c.restore();
  }
  setScale(null);
  c.setTransform(1, 0, 0, 1, 0, 0);
}

// Shaded relief: soft hypsometric tints by elevation, multiplied by the bundled hillshade.
const TINTS = [[0, "#b9cba9"], [300, "#c8d4a6"], [700, "#dcd8aa"], [1200, "#d8c497"], [1700, "#c7a882"],
  [2200, "#b59e8a"], [2800, "#d9d4ce"], [3400, "#f5f3f0"]].map(([m, h]) => [m / 1000, [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))]);
let reliefCanvas = null;
function buildRelief() {
  const { z, W, H } = DEM;
  const tint = document.createElement("canvas");
  tint.width = W; tint.height = H;
  const tx = tint.getContext("2d"), img = tx.createImageData(W, H), d = img.data;
  for (let i = 0; i < z.length; i++) {
    const e = Number.isNaN(z[i]) ? 0 : z[i];
    let k = 0;
    while (k < TINTS.length - 2 && e > TINTS[k + 1][0]) k++;
    const [e0, c0] = TINTS[k], [e1, c1] = TINTS[k + 1], f = clamp((e - e0) / (e1 - e0), 0, 1);
    d[4 * i] = c0[0] + (c1[0] - c0[0]) * f; d[4 * i + 1] = c0[1] + (c1[1] - c0[1]) * f; d[4 * i + 2] = c0[2] + (c1[2] - c0[2]) * f; d[4 * i + 3] = 255;
  }
  tx.putImageData(img, 0, 0);
  reliefCanvas = document.createElement("canvas");
  reliefCanvas.width = CW; reliefCanvas.height = CH;
  const c = reliefCanvas.getContext("2d");
  c.drawImage(tint, 0, 0, CW, CH);
  const b = HILL.b;
  c.globalCompositeOperation = "multiply";
  c.globalAlpha = 0.55;
  c.drawImage(HILL.img, px(b[0]), py(b[3]), px(b[2]) - px(b[0]), py(b[1]) - py(b[3]));
  c.globalCompositeOperation = "source-over";
  c.globalAlpha = 0.18; // lift it a touch so overlays stay readable
  c.fillStyle = "#ffffff";
  c.fillRect(0, 0, CW, CH);
  c.globalAlpha = 1;
}

let hoverRegion = null;
function composeTop() {
  composeInto(topCtx, reliefCanvas, overlayCanvas, null);
  topTex.needsUpdate = true;
  if (patch) { composeInto(patch.ctx, patch.relief, patch.ov, patch.view); patch.tex.needsUpdate = true; }
}
/** Relief + overlays + hover/selection outlines, clipped to Oregon. relief and overlay are already in c's pixel space. */
function composeInto(c, relief, overlay, view) {
  const W = c.canvas.width, H = c.canvas.height, I = () => c.setTransform(1, 0, 0, 1, 0, 0), V = () => viewXf(c, view);
  I(); c.clearRect(0, 0, W, H);
  c.save();
  V(); setScale(view);
  c.beginPath();
  for (const r of RINGS) trace(c, r);
  c.clip("evenodd");
  I();
  if (relief) c.drawImage(relief, 0, 0, W, H);
  else { c.fillStyle = PRINT; c.fillRect(0, 0, W, H); }
  V();
  const fillRegion = (R, style) => { c.fillStyle = style; c.beginPath(); R.rings.forEach((r) => trace(c, r)); c.fill("evenodd"); };
  if (hoverRegion && hoverRegion !== chunk?.region) fillRegion(hoverRegion, "rgba(10,113,134,0.08)");
  I(); c.drawImage(overlay, 0, 0); V();
  drawSelected(c);
  const outline = (R, style, w) => { c.strokeStyle = style; c.lineWidth = w * PS; for (const r of R.rings) { c.beginPath(); trace(c, r); c.stroke(); } };
  if (hoverRegion && hoverRegion !== chunk?.region) outline(hoverRegion, "rgba(10,113,134,0.7)", 3);
  if (chunk) outline(chunk.region, "#0a7186", 3.5);
  c.restore();
  setScale(null); I();
}

// ------------------------------------------------------------------ close-up detail
// Zoomed in, a high-resolution patch replaces the base surface under the view: elevation from AWS Terrain Tiles
// (Terrarium PNGs; USGS 3DEP 1/3 arc-second in Oregon), its own shaded relief, and every overlay re-drawn at the
// patch's resolution. Zoomed out (or offline), the map falls back to the bundled ~250 m terrain.
const DETAIL = { near: 230, N: 1024, M: 449, TW: 2048, maxZ: 13, minS: 10, VEXD: 3 }; // VEXD: exaggeration of fine detail
const TILE_URL = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const tileCache = new Map();
function tileImg(z, x, y) {
  const k = `${z}/${x}/${y}`;
  if (!tileCache.has(k)) tileCache.set(k, new Promise((res) => {
    const im = new Image();
    im.crossOrigin = "anonymous";
    im.onload = () => res(im); im.onerror = () => res(null);
    im.src = TILE_URL(z, x, y);
  }));
  return tileCache.get(k);
}
const mercX = (lon, z) => ((lon + 180) / 360) * 2 ** z;
const mercY = (lat, z) => { const r = (lat * Math.PI) / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z; };

let patch = null, patchToken = 0;
const PATCH_RECT = { value: new THREE.Vector4(1e9, 1e9, -1e9, -1e9) }; // x0, z0, x1, z1 (model space) where the base surface is hidden
topMat.onBeforeCompile = (sh) => {
  sh.uniforms.uPatch = PATCH_RECT;
  sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nvarying vec2 vBaseXZ;")
    .replace("#include <begin_vertex>", "#include <begin_vertex>\nvBaseXZ = position.xz;");
  sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec2 vBaseXZ;\nuniform vec4 uPatch;")
    .replace("void main() {", "void main() {\n  if (vBaseXZ.x > uPatch.x && vBaseXZ.x < uPatch.z && vBaseXZ.y > uPatch.y && vBaseXZ.y < uPatch.w) discard;");
};

/** Elevation (km) on an N×N grid evenly spaced in lon/lat over bb = [w, s, e, n], or null if no tiles load. */
async function fetchElevation(bb, N, S) {
  const latMid = (bb[1] + bb[3]) / 2, mPer = (S * 1000) / N;
  let z = clamp(Math.ceil(Math.log2((156543 * Math.cos((latMid * Math.PI) / 180)) / mPer)), 6, DETAIL.maxZ);
  let tx0, tx1, ty0, ty1;
  for (;; z--) {
    tx0 = Math.floor(mercX(bb[0], z)); tx1 = Math.floor(mercX(bb[2], z)); ty0 = Math.floor(mercY(bb[3], z)); ty1 = Math.floor(mercY(bb[1], z));
    if ((tx1 - tx0 + 1) * (ty1 - ty0 + 1) <= 36 || z <= 6) break;
  }
  const nx = tx1 - tx0 + 1, ny = ty1 - ty0 + 1;
  const imgs = await Promise.all(Array.from({ length: nx * ny }, (_, i) => tileImg(z, tx0 + (i % nx), ty0 + Math.floor(i / nx))));
  if (!imgs.some(Boolean)) return null;
  const mc = document.createElement("canvas");
  mc.width = nx * 256; mc.height = ny * 256;
  const mx = mc.getContext("2d", { willReadFrequently: true });
  imgs.forEach((im, i) => im && mx.drawImage(im, (i % nx) * 256, Math.floor(i / nx) * 256));
  const d = mx.getImageData(0, 0, mc.width, mc.height).data, MW = mc.width, MH = mc.height;
  const ok = new Uint8Array(nx * ny); imgs.forEach((im, i) => (ok[i] = im ? 1 : 0));
  const at = (x, y) => { // decoded metres at mosaic pixel, NaN where a tile is missing
    x = clamp(x, 0, MW - 1); y = clamp(y, 0, MH - 1);
    if (!ok[Math.floor(y / 256) * nx + Math.floor(x / 256)]) return NaN;
    const k = 4 * (y * MW + x);
    return d[k] * 256 + d[k + 1] + d[k + 2] / 256 - 32768;
  };
  const out = new Float32Array(N * N);
  for (let j = 0; j < N; j++) {
    const lat = bb[3] - ((j + 0.5) / N) * (bb[3] - bb[1]), fy = (mercY(lat, z) - ty0) * 256 - 0.5, y0 = Math.floor(fy), ty = fy - y0;
    for (let i = 0; i < N; i++) {
      const lon = bb[0] + ((i + 0.5) / N) * (bb[2] - bb[0]), fx = (mercX(lon, z) - tx0) * 256 - 0.5, x0 = Math.floor(fx), tx = fx - x0;
      let v = (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty;
      if (Number.isNaN(v)) v = elevAt(lon, lat) * 1000;
      out[j * N + i] = Math.max(-5, v) / 1000;
    }
  }
  return { e: out, z };
}

/** Shaded relief for the patch, matching the base map: elevation tints × hillshade, lifted a touch. */
function patchRelief(e, N, cellKm) {
  const cv = document.createElement("canvas");
  cv.width = cv.height = N;
  const cx = cv.getContext("2d"), img = cx.createImageData(N, N), d = img.data;
  const zen = (45 * Math.PI) / 180, az = (315 * Math.PI) / 180, zf = 1.6;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const k = j * N + i, ev = e[k];
    const dzdx = (e[j * N + Math.min(N - 1, i + 1)] - e[j * N + Math.max(0, i - 1)]) / (2 * cellKm);
    const dzdy = (e[Math.max(0, j - 1) * N + i] - e[Math.min(N - 1, j + 1) * N + i]) / (2 * cellKm); // north minus south
    const slope = Math.atan(zf * Math.hypot(dzdx, dzdy)), aspect = Math.atan2(dzdy, -dzdx);
    const hs = clamp(Math.cos(zen) * Math.cos(slope) + Math.sin(zen) * Math.sin(slope) * Math.cos(az - Math.PI / 2 - aspect), 0, 1);
    let t = 0;
    while (t < TINTS.length - 2 && ev > TINTS[t + 1][0]) t++;
    const [e0, c0] = TINTS[t], [e1, c1] = TINTS[t + 1], f = clamp((ev - e0) / (e1 - e0), 0, 1), shade = 0.45 + 0.55 * hs;
    for (let ch = 0; ch < 3; ch++) d[4 * k + ch] = (c0[ch] + (c1[ch] - c0[ch]) * f) * shade * 0.82 + 255 * 0.18;
    d[4 * k + 3] = 255;
  }
  cx.putImageData(img, 0, 0);
  return cv;
}

const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
/** Scene height (exaggerated) on the patch: the base surface keeps the state-wide 8× shape; fine detail
 *  (fine minus base) is exaggerated only VEXD×, so cinder cones read as cones, not spikes. */
const fineY = (lon, lat, sample, w) => { const b = elevAt(lon, lat); return b * VEX + (sample(lon, lat) - b) * DETAIL.VEXD * w + 0.02 * w; };
async function buildPatch(cx, cz, S) {
  const token = ++patchToken;
  const lon0 = LON(cx - S / 2), lon1 = LON(cx + S / 2), lat1 = LAT(cz - S / 2), lat0 = LAT(cz + S / 2);
  const bb = [lon0, lat0, lon1, lat1], { N, M, TW } = DETAIL;
  if (!RINGS.some((r) => r.some(([lon, lat]) => lon > lon0 - 1 && lon < lon1 + 1 && lat > lat0 - 1 && lat < lat1 + 1)) && !inOregon(LON(cx), LAT(cz))) return;
  setDetailNote("Loading detailed terrain…");
  const el = await fetchElevation(bb, N, S);
  if (token !== patchToken) return;
  if (!el) { setDetailNote(""); return; }
  const { e } = el;
  const sample = (lon, lat) => { // bilinear in the patch grid
    const fi = clamp(((lon - lon0) / (lon1 - lon0)) * N - 0.5, 0, N - 1.001), fj = clamp(((lat1 - lat) / (lat1 - lat0)) * N - 0.5, 0, N - 1.001);
    const i0 = Math.floor(fi), j0 = Math.floor(fj), ti = fi - i0, tj = fj - j0, i1 = Math.min(N - 1, i0 + 1), j1 = Math.min(N - 1, j0 + 1);
    return (e[j0 * N + i0] * (1 - ti) + e[j0 * N + i1] * ti) * (1 - tj) + (e[j1 * N + i0] * (1 - ti) + e[j1 * N + i1] * ti) * tj;
  };
  // mesh: fine heights, blended into the base surface over the outer 8% so there's no step at the edge
  const pos = new Float32Array(M * M * 3), uv = new Float32Array(M * M * 2), idx = [];
  for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
    const u = i / (M - 1), v = j / (M - 1), lon = lon0 + u * (lon1 - lon0), lat = lat1 - v * (lat1 - lat0);
    const w = smooth(0, 0.08, Math.min(u, 1 - u, v, 1 - v));
    pos.set([X(lon), fineY(lon, lat, sample, w), Z(lat)], 3 * (j * M + i));
    uv.set([u, 1 - v], 2 * (j * M + i));
  }
  for (let j = 0; j < M - 1; j++) for (let i = 0; i < M - 1; i++) { const a = j * M + i, b = a + 1, c = a + M, d2 = c + 1; idx.push(a, c, b, b, c, d2); }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  // texture: the same layers as the base map, at the patch's resolution
  const ox = px(lon0), oy = py(lat1), k = TW / (px(lon1) - ox), TH = Math.round((py(lat0) - oy) * k);
  const mk = (w, h) => Object.assign(document.createElement("canvas"), { width: w, height: h });
  const canvas = mk(TW, TH), ov = mk(TW, TH);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.92, metalness: 0, alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
  const mesh = new THREE.Mesh(g, mat);
  const next = { mesh, tex, ctx: canvas.getContext("2d"), ov, relief: patchRelief(e, N, S / N), view: { k, ox, oy }, cx, cz, S, sample,
    rect: [cx - S / 2, cz - S / 2, cx + S / 2, cz + S / 2] };
  dropPatch();
  patch = next;
  model.add(mesh);
  const inset = S * 0.03; // base hidden a little inside the patch edge; the blended rim overlaps it
  PATCH_RECT.value.set(cx - S / 2 + inset, cz - S / 2 + inset, cx + S / 2 - inset, cz + S / 2 - inset);
  setBaseDot(clamp(Math.sqrt(S / 270) * 0.9, 0.3, 1));
  paintOverlaysInto(next.ov.getContext("2d"), next.view);
  composeTop();
  reground();
  setDetailNote(`Detailed terrain: USGS 3DEP via AWS Terrain Tiles (~${Math.round((S * 1000) / N)} m)`);
}
function dropPatch() {
  if (!patch) return;
  model.remove(patch.mesh);
  patch.mesh.geometry.dispose(); patch.mat?.dispose?.(); patch.mesh.material.dispose(); patch.tex.dispose();
  patch = null;
  PATCH_RECT.value.set(1e9, 1e9, -1e9, -1e9);
}
const inPatch = (x, z) => patch && x > patch.rect[0] && x < patch.rect[2] && z > patch.rect[1] && z < patch.rect[3];
/** Ground height (km, before exaggeration) under a lon/lat: the patch where it covers, else the base terrain. */
/** Scene height of the ground showing at lon/lat: the patch where it covers, else the base terrain. */
function groundY(lon, lat) {
  if (!inPatch(X(lon), Z(lat))) return elevAt(lon, lat) * VEX;
  const r = patch.rect, u = (X(lon) - r[0]) / patch.S, v = (Z(lat) - r[1]) / patch.S, w = smooth(0, 0.08, Math.min(u, 1 - u, v, 1 - v));
  return fineY(lon, lat, patch.sample, w);
}
function reground() { // rigs and pins sit on whichever surface is showing
  for (const f of flags) f.g.position.y = groundY(f.p.lon, f.p.lat);
  for (const q of pins) q.g.position.y = groundY(q.site.lon, q.site.lat);
}
/** Close in, keep the orbit target on the ground and the camera above it (never inside a mountain). */
function keepAboveGround() {
  const t = controls.target, d = camera.position.distanceTo(t);
  if (d > 400) return;
  const lonT = LON(t.x), latT = LAT(t.z);
  if (inOregon(lonT, latT) || patch) {
    const dy = (groundY(lonT, latT) - t.y) * 0.15;
    t.y += dy; camera.position.y += dy;
  }
  const lonC = LON(camera.position.x), latC = LAT(camera.position.z);
  const floor = groundY(clamp(lonC, DEM.b[0], DEM.b[2]), clamp(latC, DEM.b[1], DEM.b[3])) + Math.max(0.3, d * 0.04);
  if (camera.position.y < floor) camera.position.y = floor;
}
const detailNote = document.getElementById("detail-note");
const setDetailNote = (t) => { detailNote.textContent = t; detailNote.classList.toggle("hidden", !t); };
let detailFrame = 0, lastCam = new THREE.Vector3();
/** Every few frames, once the camera settles: build, move or drop the patch to match the view. */
function updateDetail() {
  if (++detailFrame % 12) return;
  const moved = lastCam.distanceTo(camera.position);
  lastCam.copy(camera.position);
  const d = camera.position.distanceTo(controls.target);
  camera.near = clamp(d * 0.01, 0.05, 1); camera.updateProjectionMatrix();
  if (moved > 0.02 * d || camTween) return; // still moving
  if (d > DETAIL.near) { if (patch) { patchToken++; dropPatch(); setBaseDot(1); composeTop(); reground(); setDetailNote(""); } return; }
  const S = clamp(d * 1.15, DETAIL.minS, 270), t = controls.target;
  if (patch && Math.hypot(t.x - patch.cx, t.z - patch.cz) < patch.S * 0.22 && S / patch.S > 0.62 && S / patch.S < 1.5) return;
  if (patch?.pending && Math.abs(patch.pending - S) < 1) return;
  buildPatch(t.x, t.z, S);
}

// ------------------------------------------------------------------ the lifted chunk
const FLOAT = 34;       // gap between the map's highest terrain and the bottom of a lifted chunk
const CAP = 2.2;        // the thin white "ground" slab on top of a chunk
let chunk = null;

function textSprite(text, h, { color = "#2b2d31", weight = 500, align = "left" } = {}) {
  const c = document.createElement("canvas"), x = c.getContext("2d");
  const font = `${weight} 40px -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif`;
  x.font = font;
  c.width = Math.ceil(x.measureText(text).width) + 12; c.height = 54;
  x.font = font; x.fillStyle = color; x.textBaseline = "middle";
  x.fillText(text, 6, 28);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, opacity: 0 }));
  s.scale.set((h * c.width) / c.height, h, 1);
  s.center.set(align === "left" ? 0 : align === "right" ? 1 : 0.5, 0.5);
  s.renderOrder = 20;
  return s;
}

function shapesFor(region) {
  return region.polys.map((poly) => {
    const shape = new THREE.Shape(poly[0].map(([lon, lat]) => new THREE.Vector2(X(lon), -Z(lat))));
    for (const hole of poly.slice(1)) shape.holes.push(new THREE.Path(hole.map(([lon, lat]) => new THREE.Vector2(X(lon), -Z(lat)))));
    return shape;
  });
}
function slab(shapes, height, material) {
  const g = new THREE.ExtrudeGeometry(shapes, { depth: height, bevelEnabled: false, curveSegments: 1 });
  g.rotateX(-Math.PI / 2); // extrusion now runs up +y from 0 to height
  const m = new THREE.Mesh(g, material);
  m.castShadow = true;
  return m;
}

function openChunk(region) {
  if (chunk?.region === region) return;
  if (chunk) closeChunk(true);
  const C = COLS[region.ci];
  const shapes = shapesFor(region);
  const verts = region.rings.flat().map(([lon, lat]) => new THREE.Vector2(X(lon), Z(lat)));
  const bx = [Math.min(...verts.map((v) => v.x)), Math.max(...verts.map((v) => v.x))];
  const bz = [Math.min(...verts.map((v) => v.y)), Math.max(...verts.map((v) => v.y))];
  const center = new THREE.Vector3((bx[0] + bx[1]) / 2, 0, (bz[0] + bz[1]) / 2);
  const extent = Math.max(bx[1] - bx[0], bz[1] - bz[0]);

  // Visual heights: proportional to thickness, blended with an equal share so thin layers stay visible.
  const H = clamp(extent * 0.5, 70, 150), n = C.bands.length, T = Math.max(C.deepest, 1);
  const vis = C.bands.map((b) => H * (0.6 * ((b.bot - b.top) / T) + 0.4 / Math.max(n, 1)));
  const GAP = clamp(H * 0.045, 3, 6);
  const bottomY = 3.4 * VEX + FLOAT; // just above Mt Hood

  const group = new THREE.Group();
  const cap = slab(shapes, CAP, [new THREE.MeshStandardMaterial({ map: topTex, roughness: 0.9 }), new THREE.MeshStandardMaterial({ color: 0xe6e2da, roughness: 0.95 })]);
  {
    const p = cap.geometry.attributes.position, uv = cap.geometry.attributes.uv;
    for (let i = 0; i < p.count; i++) uv.setXY(i, px(LON(p.getX(i))) / CW, 1 - py(LAT(p.getZ(i))) / CH);
    uv.needsUpdate = true;
  }
  group.add(cap);
  const bands = C.bands.map((b, i) => {
    const mat = new THREE.MeshStandardMaterial({ color: b.fam.color, roughness: 0.88, metalness: 0, emissive: 0x000000 });
    const m = slab(shapes, vis[i], mat);
    m.userData.bi = i;
    group.add(m);
    return m;
  });
  // final layout (y of each band's base, with gaps) measured from the chunk's bottom
  const totalH = CAP + vis.reduce((a, b) => a + b, 0) + GAP * n;
  const layout = (sep) => {
    // sep[i] ∈ [0,1]: how far band i has split from the one above it
    let y = totalH;
    y -= CAP; cap.position.y = y;
    bands.forEach((m, i) => { y -= GAP * sep[i] + vis[i]; m.position.y = y; });
  };
  group.position.y = bottomY;
  model.add(group);

  // thermometer: built at the final layout, grows in after the layers split
  const finalYs = []; // [{y, depth_m, temp}] boundaries, chunk-local
  {
    let y = totalH - CAP;
    C.bands.forEach((b, i) => {
      y -= GAP;
      if (i === 0) finalYs.push({ y, d: 0, t: b.unit.est_temp_top_c });
      y -= vis[i];
      finalYs.push({ y: i < n - 1 ? y - GAP / 2 : y, d: b.bot, t: b.unit.est_temp_bottom_c });
    });
  }
  const thermo = finalYs.length > 1 ? buildThermometer(finalYs, H)
    : { group: new THREE.Group(), inner: new THREE.Group(), top: 0, ticks: [], tickMat: new THREE.LineBasicMaterial() };
  group.add(thermo.group);

  chunk = { region, C, group, cap, bands, layout, n, H, totalH, center, extent, thermo, t0: performance.now(), bottomY, state: "rising" };
  layout(new Array(n).fill(0));
  composeTop();
  renderCard(C);
  // frame the chunk + thermometer a little left of centre so the info card doesn't cover them
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).setY(0).normalize();
  const dist = Math.max(extent, totalH * 1.4) * 3.3;
  focusOn(center.clone().setY(bottomY + totalH * 0.4).addScaledVector(right, dist * 0.12), dist);
  lastHoverBand = -1;
  pill.classList.add("hidden");
}

function buildThermometer(stops, H) {
  const top = stops[0].y, bot = stops[stops.length - 1].y, len = top - bot;
  const r = clamp(H * 0.03, 2, 4);
  const g = new THREE.CylinderGeometry(r, r, len, 20, 120, false);
  g.translate(0, bot + len / 2, 0);
  const colors = [], p = g.attributes.position;
  const tAt = (y) => {
    for (let i = 0; i < stops.length - 1; i++) {
      const a = stops[i], b = stops[i + 1];
      if (y <= a.y && y >= b.y) return a.t + ((a.y - y) / (a.y - b.y || 1)) * (b.t - a.t);
    }
    return y > top ? stops[0].t : stops[stops.length - 1].t;
  };
  for (let i = 0; i < p.count; i++) { const c = tempColor(tAt(p.getY(i))); colors.push(c.r, c.g, c.b); }
  g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  const tube = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, emissive: 0x111111 }));
  const glass = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.55, r * 1.55, len + r * 2, 24, 1, false),
    new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, roughness: 0.2, depthWrite: false }));
  glass.position.y = bot + len / 2 + r;
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(r * 2.3, 24, 16), new THREE.MeshStandardMaterial({ color: tempColor(stops[stops.length - 1].t), roughness: 0.45, emissive: 0x111111 }));
  bulb.position.y = bot - r * 1.6;
  const inner = new THREE.Group(); // scaled from the top while it "fills"
  inner.add(tube, bulb);
  const grp = new THREE.Group();
  grp.add(glass, inner);

  // tick marks + labels (skip ones that would overlap)
  const labelH = clamp(H * 0.06, 3.6, 7), ticks = [], minGap = labelH * 1.15;
  const tickMat = new THREE.LineBasicMaterial({ color: 0x555555, transparent: true, opacity: 0 });
  let lastY = Infinity;
  stops.forEach((s, i) => {
    const last = i === stops.length - 1;
    if (!last && lastY - s.y < minGap) return;
    if (last && lastY - s.y < minGap && ticks.length > 1) { const prev = ticks.pop(); grp.remove(prev.sprite, prev.line); }
    lastY = s.y;
    const tg = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(r * 1.6, s.y, 0), new THREE.Vector3(r * 3.2, s.y, 0)]);
    const line = new THREE.Line(tg, tickMat);
    const depth = s.d >= 1000 ? `${(s.d / 1000).toFixed(s.d % 1000 ? 1 : 0)} km` : `${Math.round(s.d)} m`;
    const sprite = textSprite(`${Math.round(s.t)} °C  ·  ${depth}`, labelH);
    sprite.position.set(r * 3.8, s.y, 0);
    grp.add(line, sprite);
    ticks.push({ sprite, line });
  });
  const title = textSprite("Est. temperature", labelH * 1.05, { weight: 650, align: "center" });
  title.position.set(0, top + r * 2 + labelH, 0);
  grp.add(title);
  ticks.push({ sprite: title, line: null });
  inner.scale.y = 0.0001;
  grp.visible = false;
  return { group: grp, inner, top, ticks, tickMat };
}

function closeChunk(instant = false) {
  if (!chunk) return;
  const c = chunk;
  chunk = null;
  composeTop();
  document.getElementById("inspect").classList.add("hidden");
  const dispose = () => {
    model.remove(c.group);
    c.group.traverse((o) => { o.geometry?.dispose(); for (const m of [o.material].flat().filter(Boolean)) { if (m.map && m.map !== topTex) m.map.dispose(); m.dispose(); } });
  };
  if (instant) return dispose();
  sinking.push({ c, t0: performance.now(), y0: c.group.position.y, done: dispose });
  focusOn(HOME.target.clone(), HOME.pos.distanceTo(HOME.target));
}
const sinking = [];

function animateChunk(now) {
  for (let i = sinking.length - 1; i >= 0; i--) {
    const s = sinking[i], t = (now - s.t0) / 550;
    s.c.group.position.y = s.y0 - ease(t) * (s.y0 + s.c.totalH + 10);
    s.c.thermo.group.visible = false;
    if (t >= 1) { s.done(); sinking.splice(i, 1); }
  }
  if (!chunk) return;
  const c = chunk, t = now - c.t0;
  // 1) rise out of the map (starts fully below the surface)
  const RISE = 1000;
  const start = -c.totalH - 6;
  c.group.position.y = start + ease(t / RISE) * (c.bottomY - start);
  // 2) layers split apart one after another, top to bottom
  const SPLIT0 = RISE - 150, PER = Math.max(70, 900 / Math.max(c.n, 1));
  const sep = c.bands.map((_, i) => easeInOut((t - SPLIT0 - i * PER) / 380));
  c.layout(sep);
  // 3) thermometer fills in alongside
  const TH0 = SPLIT0 + 200, TH = Math.max(900, c.n * PER);
  const fillT = easeInOut((t - TH0) / TH);
  c.thermo.group.visible = t > TH0;
  c.thermo.inner.scale.y = Math.max(0.0001, fillT);
  c.thermo.inner.position.y = c.thermo.top * (1 - fillT);
  const labelA = clamp((t - TH0 - TH * 0.6) / 400, 0, 1);
  for (const k of c.thermo.ticks) { k.sprite.material.opacity = labelA; }
  c.thermo.tickMat.opacity = labelA * 0.7;
  placeThermometer(c);
}

/** Keep the thermometer on the camera's right-hand side of the chunk, facing the viewer. */
const _right = new THREE.Vector3(), _toward = new THREE.Vector3(), _v = new THREE.Vector3();
function placeThermometer(c) {
  _right.setFromMatrixColumn(camera.matrixWorld, 0).setY(0).normalize();
  _toward.setFromMatrixColumn(camera.matrixWorld, 2).setY(0);
  if (_toward.lengthSq() < 1e-6) _toward.set(0, 0, 1); else _toward.normalize();
  let reach = 0, front = 0;
  for (const R of c.region.rings) for (const [lon, lat] of R) {
    _v.set(X(lon) - c.center.x, 0, Z(lat) - c.center.z);
    reach = Math.max(reach, _v.dot(_right));
    front = Math.max(front, _v.dot(_toward));
  }
  // beside the front-right of the chunk, so its ticks line up with the layers you're looking at
  const g = c.thermo.group, off = reach + c.H * 0.22, fwd = front * 0.85;
  g.position.set(c.center.x + _right.x * off + _toward.x * fwd, 0, c.center.z + _right.z * off + _toward.z * fwd);
  g.rotation.y = Math.atan2(-_right.z, _right.x);
}

// ------------------------------------------------------------------ geothermal plant drill rigs
const RIG_H = 30, RIG_BASE = 5.2, RIG_TOP = 1.3;
const flags = []; // one little drill rig per plant (kept as "flags" for picking and tests)
function strut(a, b, r, mat) { // a thin cylinder from point a to point b
  const d = new THREE.Vector3().subVectors(b, a), m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, d.length(), 6), mat);
  m.position.copy(a).addScaledVector(d, 0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
  m.castShadow = true;
  return m;
}
/** Rig colour by what's happening on site: producing power (red), drilling but not yet producing (yellow), idle (grey). */
const RIG_STATES = {
  producing: { color: 0x0b4a5c, css: "#0b4a5c", label: "Producing power" },
  drilling: { color: 0x19a7b9, css: "#19a7b9", label: "Drilling, not yet producing" },
  idle: { color: 0xb9b4ab, css: "#b9b4ab", label: "Out of service" },
};
const rigState = (p) => (p.rig || (!p.active ? "idle" : /^operating/i.test(p.status || "") ? "producing" : "drilling"));
function buildFlags() {
  for (const p of PLANTS.plants) addRig(p);
  placeRigs(performance.now());
  addLeaseRigs().catch((e) => console.warn("lease rigs", e));
}
/** A yellow rig on each "Drilling now" lease that has no plant rig already on or next to it (e.g. Quaise's Project Obsidian). */
async function addLeaseRigs() {
  const o = byId("geothermal_leases");
  await loadOverlay(o);
  for (const q of leaseProjects("geothermal_leases").filter((q) => q.tier === "drilling")) {
    const f = q.feats.reduce((a, b) => (areaOf(b) > areaOf(a) ? b : a));
    const lon = (q.bb[0] + q.bb[2]) / 2, lat = (q.bb[1] + q.bb[3]) / 2;
    const near = PLANTS.plants.some((p) => Math.hypot((p.lon - lon) * KM_LON, (p.lat - lat) * KM_LAT) < 6 || distKm(f, p.lon, p.lat) === 0);
    if (near) continue;
    addRig({ lon, lat, name: q.name, status: "Drilling, not yet producing", active: true, rig: "drilling", lease: q });
  }
  placeRigs(performance.now());
}
const _steel = new THREE.MeshStandardMaterial({ color: 0x3f4247, roughness: 0.55, metalness: 0.2 });
const _puffMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthWrite: false });
function addRig(p) {
  {
    const steel = _steel, puffMat = _puffMat, st = rigState(p);
    const g = new THREE.Group();
    g.position.set(X(p.lon), elevAt(p.lon, p.lat) * VEX, Z(p.lat));
    const paint = new THREE.MeshStandardMaterial({ color: RIG_STATES[st].color, roughness: 0.6, metalness: 0.1 });
    // derrick: four tapering legs with braces every few metres
    const at = (sx, sz, y) => { const w = RIG_BASE + (RIG_TOP - RIG_BASE) * (y / RIG_H); return new THREE.Vector3(sx * w, y + 2, sz * w); };
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    corners.forEach(([sx, sz]) => g.add(strut(at(sx, sz, 0), at(sx, sz, RIG_H), 0.42, paint)));
    const levels = [0, 6, 12, 18, 24, RIG_H];
    levels.forEach((y, li) => corners.forEach(([sx, sz], ci) => {
      const [tx, tz] = corners[(ci + 1) % 4];
      g.add(strut(at(sx, sz, y), at(tx, tz, y), 0.22, paint));
      if (li < levels.length - 1) g.add(strut(at(sx, sz, y), at(tx, tz, levels[li + 1]), 0.16, paint)); // diagonal brace
    }));
    // drill floor, crown block, doghouse and mud tank
    const floor = new THREE.Mesh(new THREE.BoxGeometry(RIG_BASE * 2 + 3, 2, RIG_BASE * 2 + 3), steel);
    floor.position.y = 1;
    const crown = new THREE.Mesh(new THREE.BoxGeometry(4.2, 1.6, 4.2), steel);
    crown.position.y = RIG_H + 2.8;
    const dog = new THREE.Mesh(new THREE.BoxGeometry(6, 4, 4.5), new THREE.MeshStandardMaterial({ color: 0xf1eee8, roughness: 0.8 }));
    dog.position.set(RIG_BASE + 5.5, 2, -2);
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(1.8, 1.8, 7, 14), steel);
    tank.rotation.z = Math.PI / 2; tank.position.set(-RIG_BASE - 4.5, 1.8, 2.5);
    // moving parts: traveling block + kelly (drill pipe) that spins and rises/falls, and the rotary table
    const block = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.6, 1.6), new THREE.MeshStandardMaterial({ color: st === "drilling" ? 0x2a2c30 : 0xe0a43a, roughness: 0.5 }));
    const line = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1, 4), steel);
    const kelly = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 1, 6), steel);
    const table = new THREE.Mesh(new THREE.CylinderGeometry(2, 2, 0.7, 6), new THREE.MeshStandardMaterial({ color: 0x222428, roughness: 0.6 }));
    table.position.y = 2.35;
    [floor, crown, dog, tank, block, kelly, table].forEach((m) => (m.castShadow = true));
    const puffs = st === "producing" ? [0, 1, 2].map(() => { const s = new THREE.Mesh(new THREE.SphereGeometry(1.6, 10, 8), puffMat.clone()); g.add(s); return s; }) : [];
    // a generous invisible hit box, so the rig is easy to click
    const hit = new THREE.Mesh(new THREE.BoxGeometry(RIG_BASE * 2 + 10, RIG_H + 8, RIG_BASE * 2 + 10), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }));
    hit.position.y = RIG_H / 2 + 2;
    hit.userData.plant = p;
    g.add(floor, crown, dog, tank, block, line, kelly, table, hit);
    g.rotation.y = -0.5;
    model.add(g);
    flags.push({ p, g, hit, block, line, kelly, table, puffs, phase: Math.random() * 6 });
  }
}
const _wp = new THREE.Vector3();
function markerScale(obj) { // shrink markers as the camera closes in, so they keep a steady size on screen
  return clamp(camera.position.distanceTo(obj.getWorldPosition(_wp)) / 1400, 0.012, 1);
}
function placeRigs(now) {
  for (const q of pins) q.g.scale.setScalar(markerScale(q.g));
  for (const f of flags) {
    f.g.scale.setScalar(markerScale(f.g));
    const t = now * 0.001 + f.phase;
    // active rigs trip pipe: the block slowly lowers while drilling, then snaps back up
    const y = f.p.active ? 9 + 18 * (1 - ((t * 0.12) % 1)) : 20;
    f.block.position.y = y;
    f.line.scale.y = RIG_H + 2 - y; f.line.position.y = (RIG_H + 2 + y) / 2 + 1.3;
    f.kelly.scale.y = y - 2.4; f.kelly.position.y = (y + 2.4) / 2 - 1.3;
    if (f.p.active) { f.kelly.rotation.y = t * 6; f.table.rotation.y = t * 6; }
    f.puffs.forEach((s, i) => { // steam drifting up from the drill floor
      const k = ((t * 0.35 + i / 3) % 1);
      s.position.set(RIG_BASE + 5.5 + k * 3, 4.5 + k * 16, -2 - k * 2);
      s.scale.setScalar(0.6 + k * 1.8);
      s.material.opacity = 0.55 * (1 - k);
    });
  }
}

// ------------------------------------------------------------------ potential-site pins
const pins = [];
function numberSprite(n) {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const x = c.getContext("2d");
  x.fillStyle = "#fff"; x.font = "700 38px -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif";
  x.textAlign = "center"; x.textBaseline = "middle"; x.fillText(String(n), 32, 35);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthTest: false }));
  sp.renderOrder = 21;
  return sp;
}
function buildPins() {
  if (!SUIT) return;
  const mat = new THREE.MeshStandardMaterial({ color: 0xc8662a, roughness: 0.45, metalness: 0.05 });
  const stem = new THREE.MeshStandardMaterial({ color: 0x6e3a17, roughness: 0.6 });
  for (const f of SUIT.sites) {
    const [lon, lat] = f.geometry.coordinates, site = { ...f.properties, lon, lat };
    const g = new THREE.Group();
    g.position.set(X(lon), elevAt(lon, lat) * VEX, Z(lat));
    const H = 16;
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, H, 8), stem);
    rod.position.y = H / 2;
    const head = new THREE.Mesh(new THREE.SphereGeometry(3.4, 24, 16), mat);
    head.position.y = H + 3;
    head.castShadow = rod.castShadow = true;
    const num = numberSprite(site.rank);
    num.scale.set(5, 5, 1);
    num.position.y = H + 3;
    const hit = new THREE.Mesh(new THREE.BoxGeometry(9, H + 9, 9), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }));
    hit.position.y = (H + 6) / 2;
    hit.userData.site = site;
    g.add(rod, head, num, hit);
    g.visible = !!byId("potential").on;
    model.add(g);
    pins.push({ site, g, hit });
  }
}
const SCORE_LABEL = { heat: "Heat", evidence: "Hot springs / young volcanoes", grid: "Grid access", faults: "Faults", land: "Land access" };
const ACCESS_LABEL = { leasable: "Leasable (federal)", leasable_with_consent: "Leasable with agency consent", private_negotiation: "Private: negotiate with owner",
  state_lease: "State lease", restricted: "Restricted", tribal_consent: "Tribal consent needed", closed: "Closed", unknown: "Unknown" };
const SCORE_SRC = {
  heat: "DOGAMI geothermal well database (GTILO, 2012), interpolated to a 5 km grid",
  grid: "HIFLD transmission lines, Oregon extract (2023)",
  evidence: "DOGAMI GTILO thermal springs; DOGAMI Volcanic Vents of Oregon",
  land: "Oregon land ownership (BLM) + this project's geothermal access rules",
  faults: "DOGAMI Oregon Geologic Data Compilation (OGDC-8) faults",
};
/** Collapsible notes on how suitability is scored; with a site, shows its own arithmetic. */
function methodHTML(site, open = false) {
  const m = SUIT.meta, keys = Object.keys(SCORE_LABEL).sort((a, b) => m.weights[b] - m.weights[a]);
  const crit = keys.map((k) => `<li><b>${SCORE_LABEL[k]} · ${Math.round(m.weights[k] * 100)}%</b>${esc(m.criteria[k]).replace(/&gt;=/g, "≥")}.<span class="src">${SCORE_SRC[k]}</span></li>`).join("");
  const land = Object.entries(m.land_scores).map(([k, v]) => `${ACCESS_LABEL[k] || k} ${v}`).join(" · ");
  const sum = site ? `<p><b>This site:</b> ${keys.map((k) => `${m.weights[k].toFixed(2)}×${site.scores[k].toFixed(2)}`).join(" + ")} ≈ <b>${site.suitability.toFixed(2)}</b> <span class="src">(weight × score; scores rounded)</span></p>` : "";
  const refs = m.existing_plants.map((p) => `${p.name} ${p.suitability.toFixed(2)}`).join(" · ");
  return `<details class="method"${open ? " open" : ""}><summary>How this is calculated</summary>` +
    `<p>Every 1 km square of Oregon gets five scores from 0 to 1, based on what today's geothermal plants have in common. Each score rises in a straight line between the two values given.</p>` +
    `<ol>${crit}</ol>` +
    `<p><b>Land scores:</b> ${land}.</p>` +
    `<p><b>Suitability</b> = the weighted average of the five scores. It is set to 0 where development is closed or needs tribal consent (wilderness, tribal lands, the Newberry monument); Areas of Critical Environmental Concern count half.</p>` + sum +
    `<p><b>Check against real plants:</b> ${refs}.</p>` +
    `<p><b>Candidates</b> must score at least ${m.threshold.toFixed(3)} (95% of the lowest operating plant, leaving out the Newberry EGS pilot), be local peaks at least 25 km apart and 15 km from existing plants. The top ${SUIT.sites.length} get pins. The copper bands show scores from 0.62 up (0.62, 0.75, 0.85, 0.92), lightly smoothed.</p>` +
    `<p><b>Limits:</b> wells were drilled where heat was already suspected, so heat leans high near known hot spots; fault mapping has gaps (none mapped near Klamath Falls); the weights are judgment, not fitted. ${esc(m.caveat)}</p>` +
    `<p class="src">Model: scripts/03b_potential_sites.py</p></details>`;
}
function showMethod() {
  closeInspect();
  document.getElementById("inspect-body").innerHTML = `<span class="pm-badge copper">Potential sites</span><h2 style="margin-top:8px">Suitability score</h2>` +
    `<div class="meta">A screening model that ranks places resembling today's geothermal sites.</div>` + methodHTML(null, true);
  document.getElementById("inspect").classList.remove("hidden");
}
function showSite(s) {
  if (chunk) closeChunk(true);
  const meta = SUIT.meta, bar = (v) => `<span class="bar"><i style="width:${Math.round(v * 100)}%"></i></span>`;
  const why = {
    heat: s.gradient_c_per_km ? `~${Math.round(s.gradient_c_per_km)} °C/km apparent gradient · ${s.wells_within_15km} wells within 15 km` : "No well data nearby",
    evidence: [s.nearest_spring && `${s.nearest_spring.name || "Thermal spring"}${s.nearest_spring.temp_c ? ` (${Math.round(s.nearest_spring.temp_c)} °C)` : ""} ${s.nearest_spring.km} km`,
      s.nearest_young_vent && s.nearest_young_vent.km < 30 && `young vent ${s.nearest_young_vent.km} km`].filter(Boolean).join(" · "),
    grid: `${s.nearest_line.kv >= 1000 ? "1,000 kV DC" : `${Math.round(s.nearest_line.kv)} kV`} line ${s.nearest_line.km < 1 ? "<1" : s.nearest_line.km} km away`,
    faults: `Mapped fault ${s.km_to_fault < 1 ? "<1" : s.km_to_fault} km away`,
    land: `${s.land_manager} · ${ACCESS_LABEL[s.geothermal_access] || s.geothermal_access}`,
  };
  const rows = Object.keys(SCORE_LABEL).map((k) => `<div class="crit"><div><b>${SCORE_LABEL[k]}</b><span>${why[k]}</span></div>${bar(s.scores[k])}</div>`).join("");
  const refs = meta.existing_plants.filter((p) => p.suitability > 0)
    .map((p) => `<div class="ref"><span>${p.name}</span>${bar(p.suitability)}<em>${p.suitability.toFixed(2)}</em></div>`).join("");
  document.getElementById("inspect-body").innerHTML =
    `<span class="pm-badge copper">Potential site #${s.rank}</span>` +
    `<h2 style="margin-top:8px">${s.county ? `${s.county} County` : "Oregon"}</h2>` +
    `<div class="meta">${s.lat.toFixed(3)}°N, ${(-s.lon).toFixed(3)}°W</div>` +
    `<div class="summary"><div><b>${s.suitability.toFixed(2)}</b><span>suitability (0–1)</span></div><div><b>${s.gradient_c_per_km ? Math.round(s.gradient_c_per_km) : "–"}</b><span>°C/km gradient</span></div><div><b>${s.nearest_line.km < 1 ? "<1" : Math.round(s.nearest_line.km)} km</b><span>to the grid</span></div></div>` +
    `<h3 class="sec">Why it looks like today's sites</h3>${rows}` +
    `<h3 class="sec">Existing plants on the same scale</h3>${refs}` +
    `<div id="site-extra"></div><p class="note"><b>Law:</b> ${s.governing_law}</p>` + methodHTML(s);
  const t = tempAt(s.lon, s.lat);
  sageAt(s.lon, s.lat).then((h) => {
    const el = document.getElementById("site-extra");
    if (!el) return;
    el.innerHTML = `<h3 class="sec">Also worth knowing</h3><dl class="facts">` +
      (t ? `<dt>Heat at depth</dt><dd>${tempTxt(t)} <span class="muted">(Stanford model; not in the score)</span></dd>` : "") +
      `<dt>Sage-grouse</dt><dd>${h ? `${esc(h.label)}: ${h.HMA === "PHMA" ? "leasing only without surface facilities" : "leasing allowed with conditions"}` : "Outside mapped habitat"}</dd></dl>`;
  });
  document.getElementById("inspect").classList.remove("hidden");
}

/** All line parts of a geometry (LineString, MultiLineString or a GeometryCollection of them). */
const linesOf = (g) => !g ? [] : g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates
  : g.type === "GeometryCollection" ? g.geometries.flatMap(linesOf) : [];

// ------------------------------------------------------------------ drill-down: click a vent, spring, well, quake, fault, line or lease
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
const num = (v) => (v == null || v === "" || Number.isNaN(+v) ? null : +v);
const title = (s) => String(s || "").toLowerCase().replace(/\b\w/g, (m) => m.toUpperCase()).replace(/(?!^)\b(Of|And|The|At|In|On|For)\b/g, (m) => m.toLowerCase());
const fmtDate = (t) => { const d = new Date(String(t).replace(" ", "T") + "Z"); return isNaN(d) ? t : d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }); };
const kmTxt = (k) => (k < 1 ? "<1 km" : k < 10 ? `${k.toFixed(1)} km` : `${Math.round(k)} km`);
const CELL = 0.05; // degrees per spatial-index cell
const cellKey = (i, j) => i * 100000 + j;

/** Bucket a layer's features into 0.05° cells so hover/click lookups only test nearby features. */
function indexOf(o) {
  if (o.index) return o.index;
  const idx = new Map(), add = (lon, lat, it) => { const k = cellKey(Math.floor(lon / CELL), Math.floor(lat / CELL)); (idx.get(k) || idx.set(k, new Set()).get(k)).add(it); };
  for (const f of o.data.features) {
    const g = f.geometry;
    if (!g) continue;
    if (g.type === "Point") add(g.coordinates[0], g.coordinates[1], f);
    else {
      const rings = g.type === "Polygon" ? g.coordinates : g.type === "MultiPolygon" ? g.coordinates.flat() : linesOf(g);
      for (const r of rings) {
        let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
        for (const [x, y] of r) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
        for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++)
          for (let j = Math.floor(y0 / CELL); j <= Math.floor(y1 / CELL); j++) (idx.get(cellKey(i, j)) || idx.set(cellKey(i, j), new Set()).get(cellKey(i, j))).add(f);
      }
    }
  }
  return (o.index = idx);
}
function segKm(lon, lat, [ax, ay], [bx, by]) { // distance from a point to a segment, in km on a local flat plane
  const px_ = (lon - ax) * KM_LON, py_ = (lat - ay) * KM_LAT, vx = (bx - ax) * KM_LON, vy = (by - ay) * KM_LAT;
  const t = clamp((px_ * vx + py_ * vy) / (vx * vx + vy * vy || 1), 0, 1);
  return Math.hypot(px_ - t * vx, py_ - t * vy);
}
function distKm(f, lon, lat) {
  const g = f.geometry;
  if (g.type === "Point") return Math.hypot((lon - g.coordinates[0]) * KM_LON, (lat - g.coordinates[1]) * KM_LAT);
  if (g.type === "Polygon" || g.type === "MultiPolygon") {
    const polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
    return polys.some((p) => inRing(lon, lat, p[0]) && !p.slice(1).some((h) => inRing(lon, lat, h))) ? 0 : Infinity;
  }
  let best = Infinity;
  for (const l of linesOf(g)) for (let k = 1; k < l.length; k++) best = Math.min(best, segKm(lon, lat, l[k - 1], l[k]));
  return best;
}
/** Nearest visible feature under the cursor: points win over lines, lines over lease areas. */
function featureAt(lon, lat, kmPerPx) {
  const texKm = ((DEM.b[2] - DEM.b[0]) * KM_LON) / CW;
  for (const kinds of [["point"], ["line", "kv"], ["poly", "tier"], ["habitat"]]) {
    let best = null;
    for (const o of OVERLAYS) {
      if (!isOn(o) || !o.data || !kinds.includes(o.type)) continue;
      const rMax = o.rOf ? 19 : o.r, tol = 7 * kmPerPx + (o.type === "point" ? rMax * texKm : 0);
      const idx = indexOf(o), di = Math.ceil(tol / KM_LON / CELL), dj = Math.ceil(tol / KM_LAT / CELL);
      const i0 = Math.floor(lon / CELL), j0 = Math.floor(lat / CELL), seen = new Set();
      for (let i = i0 - di; i <= i0 + di; i++) for (let j = j0 - dj; j <= j0 + dj; j++) for (const f of idx.get(cellKey(i, j)) || []) {
        if (seen.has(f)) continue;
        seen.add(f);
        const ft = o.rOf ? 7 * kmPerPx + o.rOf(f.properties) * texKm : tol, d = distKm(f, lon, lat) * (tol / ft);
        const score = d / tol + (d === 0 ? areaOf(f) * 1e-3 : 0);
        if (d <= tol && (!best || score < best.d)) best = { o, f, d: score };
      }
    }
    if (best) return best;
  }
  return null;
}
function areaOf(f) { // rough area in deg², cached: only used to rank overlapping polygons
  if (f._area != null) return f._area;
  const g = f.geometry, rings = g.type === "Polygon" ? [g.coordinates[0]] : g.type === "MultiPolygon" ? g.coordinates.map((p) => p[0]) : [];
  let a = 0;
  for (const r of rings) for (let k = 1; k < r.length; k++) a += r[k - 1][0] * r[k][1] - r[k][0] * r[k - 1][1];
  return (f._area = Math.abs(a / 2));
}
function lengthKm(g) {
  let s = 0;
  for (const l of linesOf(g)) for (let k = 1; k < l.length; k++) s += Math.hypot((l[k][0] - l[k - 1][0]) * KM_LON, (l[k][1] - l[k - 1][1]) * KM_LAT);
  return s;
}
function anchorOf(g) { // a representative lon/lat for the coordinates line
  if (g.type === "Point") return g.coordinates;
  const pts = (g.type === "Polygon" ? g.coordinates[0] : g.type === "MultiPolygon" ? g.coordinates[0][0] : linesOf(g).flat());
  return pts[Math.floor(pts.length / 2)];
}
async function nearestSpring(lon, lat) {
  const d = await vecFetch("hot_springs");
  let best = null;
  for (const f of d.features) { const k = distKm(f, lon, lat); if (!best || k < best.k) best = { p: f.properties, k }; }
  return best;
}

const VENT_KIND = {
  cone: "A small, steep hill of cinders built by one eruption.",
  dome: "Thick, sticky lava that piled up over its vent instead of flowing away.",
  shield: "A broad, gently sloped volcano built from runny basalt lava.",
  "remnant shield volcano": "The eroded remains of a broad basalt shield volcano.",
  maar: "A crater blasted out when rising magma hit groundwater.",
  stratovolcano: "A tall cone of alternating lava and ash layers.",
  fissure: "Lava that erupted along a crack rather than from one point.",
  vent: "An opening where lava or ash reached the surface.",
};
function ventHeat(p) {
  const a = p.youngestag;
  if (a === "Holocene" || a === "Recent") return "Erupted within the last ~12,000 years, among Oregon's youngest volcanoes. Magma this young can still heat the rock below.";
  if (a === "Pleistocene" || a === "Quaternary") return "Active within the last 2.6 million years. Some of its heat may still linger at depth.";
  if (a === "Pliocene") return "2.6 to 5.3 million years old. Most of its heat has long since faded.";
  return "Over 5 million years old: a record of past volcanism, not a heat source today.";
}
function quakeSize(m) {
  return m < 3 ? "Small: rarely felt." : m < 4 ? "Minor: felt nearby, no damage." : m < 5 ? "Light: noticeable shaking, little damage." : "Moderate: can damage weak buildings near the epicenter.";
}

async function featureCard(o, f) {
  const p = f.properties, g = f.geometry, [lon, lat] = anchorOf(g);
  const tile = (b, s) => `<div><b>${b}</b><span>${s}</span></div>`;
  const facts = (rows) => `<dl class="facts">${rows.filter((r) => r && r[1] != null && r[1] !== "").map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
  const link = (u, t = "Source report (PDF)") => (u ? `<a class="src" href="${esc(u)}" target="_blank" rel="noopener">${t} ↗</a>` : "");
  const spring = async () => { const s = await nearestSpring(lon, lat); return s && ["Nearest hot spring", `${esc(s.p.name)}${num(s.p.temp_c) != null ? ` (${Math.round(s.p.temp_c)} °C)` : ""}, ${kmTxt(s.k)}`]; };
  let badge, name, tiles = [], lead = "", rows = [], extra = "";
  if (o.id === "volcanic_vents") {
    const ma = num(p.young_ma) > 0 ? num(p.young_ma) : null, old = num(p.old_ma) > 0 ? num(p.old_ma) : null;
    const ageMa = ma == null ? "age not dated" : p.oldestage && old && old > ma ? `${ma}–${old} Ma` : `~${ma} Ma`;
    const elev = num(p.vent_elev) ? Math.round(p.elev_ft_m === "feet" ? p.vent_elev * 0.3048 : p.vent_elev) : null;
    const unit = String(p.geol_unit || "").split("/").filter((s) => s && s !== "No data");
    badge = ["Volcanic vent", "red"]; name = p.vent_name;
    tiles = [tile(cap(p.feat_type), "type"), tile(esc(p.youngestag || "?"), ageMa), elev && tile(`${elev.toLocaleString()} m`, "elevation")];
    lead = `${VENT_KIND[p.feat_type] || ""} ${ventHeat(p)}`;
    rows = [["Rock", esc(p.mat_comp)], ["Deposits", p.descriptio && esc(cap(p.descriptio))],
      ["Geologic unit", unit.length && esc(unit.length > 1 ? `${unit.at(-1)} (${unit[0]})` : unit[0])],
      ["Location", p.loc_uncert && cap(String(p.loc_uncert).split("-")[0].replace("probably", "probable"))], await spring()];
  } else if (o.id === "hot_springs") {
    const t = num(p.temp_c), fl = num(p.flow_lpm);
    badge = ["Thermal spring", "blue"]; name = p.name;
    tiles = [tile(t != null ? `${Math.round(t)} °C` : "–", t != null ? `${Math.round(t * 1.8 + 32)} °F` : "temp not recorded"), fl && tile(`${Math.round(fl).toLocaleString()}`, "litres / min"), tile(esc(p.county), "county")];
    lead = t == null ? "Water temperature was not recorded." : t >= 60 ? "Hot water at the surface is a strong sign of a geothermal system below, the same clue that led to Oregon's existing plants."
      : t >= 35 ? "Warm enough for direct use such as space heating, greenhouses or pools." : "Only mildly warm, which points to a modest heat source.";
    rows = [["Class", p.spring_class && esc(cap(p.spring_class))]];
    extra = link(p.report_url);
  } else if (o.id === "geothermal_wells") {
    const d = num(p.depth_m) || null, t = num(p.max_temp_c), gr = num(p.gradient_c_per_km);
    badge = ["Well", "amber"]; name = p.well_name && p.well_name !== "WATER WELL" ? title(p.well_name) : `${title(p.well_type || "Well")}`;
    tiles = [tile(d ? fmtM(d) : "–", "depth"), tile(t != null ? `${Math.round(t)} °C` : "–", "max temp"), tile(gr != null ? `${Math.round(gr)}` : "–", "°C / km")];
    lead = gr == null ? "No temperature gradient was measured in this well." : gr >= 60 ? `Heats up ~${(gr / 30).toFixed(1)}× faster with depth than typical crust (~30 °C/km), a sign of extra heat below.`
      : gr >= 40 ? "Somewhat warmer than typical crust (~30 °C/km)." : "About normal for continental crust (~30 °C/km).";
    rows = [["Type", esc(p.well_type)], ["Operator", p.operator && esc(title(p.operator))]];
    extra = link(p.report_url);
  } else if (o.id === "earthquakes") {
    const m = num(p.mag), dk = num(p.depth_km);
    badge = ["Earthquake", "gray"]; name = `M${m.toFixed(1)} earthquake`;
    tiles = [tile(`M${m.toFixed(1)}`, p.magType ? `magnitude (${esc(p.magType)})` : "magnitude"), tile(dk <= 0.5 ? "<1 km" : `${dk.toFixed(1)} km`, "depth"), tile(fmtDate(p.time_utc).split(", ").pop(), "year")];
    lead = `${quakeSize(m)} ${dk < 10 ? "Shallow quakes like this often mark active faults, which can open paths for hot water." : ""}`;
    rows = [["Where", esc(p.place)], ["When", `${fmtDate(p.time_utc)} (UTC)`], await spring()];
  } else if (o.id === "geology_faults") {
    const L = lengthKm(g);
    badge = ["Fault", "gray"]; name = p.Label || "Unnamed fault";
    tiles = [tile(kmTxt(L), "mapped length"), (p.IsConcealed === "Y" || p.IsConcealed === "N") && tile(p.IsConcealed === "Y" ? "Buried" : "Exposed", "at surface"), p.ExistenceConfidence && tile(cap(p.ExistenceConfidence), "confidence")];
    lead = "Faults fracture the rock so hot water can rise. Most of Oregon's hot springs and geothermal plants sit on or near one.";
    rows = [p.Type !== "Fault" && ["Type", esc(p.Type)], await spring()];
  } else if (o.id === "transmission_lines") {
    const kv = num(p.voltage_kv), L = lengthKm(g), k = kvClass(kv ?? 0);
    badge = ["Transmission line", "gray"]; name = p.OWNER ? title(p.OWNER) : "Transmission line";
    tiles = [tile(kv >= 1000 ? "1,000 kV DC" : kv != null ? `${Math.round(kv)} kV` : "–", "voltage"), p.typical_capacity_mw && tile(esc(p.typical_capacity_mw), "MW typical"), tile(kmTxt(L), "segment length")];
    lead = esc(p.interconnect_note || "") + (num(p.new_line_cost_musd_per_mile_low) != null ? ` Building a new line at this voltage runs about $${p.new_line_cost_musd_per_mile_low}–${p.new_line_cost_musd_per_mile_high}M per mile.` : "");
    rows = [["Voltage class", `<i class="sw" style="background:${k.color}"></i>${k.label}`], ["Status", p.STATUS && p.STATUS !== "NOT AVAILABLE" ? esc(cap(p.STATUS.toLowerCase())) : null]];
  } else if (o.id === "blm_geothermal_leases") {
    const ac = num(p.GIS_ACRES);
    badge = ["BLM geothermal lease", "green"]; name = p.CSE_NM ? title(p.CSE_NM) : `Lease ${p.CSE_NR}`;
    tiles = [tile(ac ? Math.round(ac).toLocaleString() : "–", `acres (${ac ? (ac * 0.004047).toFixed(1) : "–"} km²)`), tile(esc(p.CSE_DISP || "–"), "status"), p.CSE_EXP_DT && tile(String(p.CSE_EXP_DT).slice(0, 4), "expires")];
    lead = "A federal lease gives the holder the right to explore for and develop geothermal steam here under the Geothermal Steam Act of 1970.";
    rows = [["Holder", p.CSE_NM ? null : "Not listed in BLM records"], ["Case number", esc(p.CSE_NR)], ["Expires", p.CSE_EXP_DT && fmtDate(p.CSE_EXP_DT)]];
  } else if (o.type === "tier") {
    return pipelineCard(p, f);
  } else if (o.id === "interconnection_queue") {
    return queueCard(o, f);
  } else if (o.id === "sage_grouse") {
    return sageCard(p, lon, lat);
  } else return;
  return `<span class="pm-badge ${badge[1]}">${badge[0]}</span>` +
    `<h2 style="margin-top:8px">${esc(name)}</h2>` +
    `<div class="meta">${lat.toFixed(3)}°N, ${(-lon).toFixed(3)}°W</div>` +
    `<div class="summary">${tiles.filter(Boolean).join("")}</div>` +
    (lead ? `<p class="lead">${lead}</p>` : "") + facts(rows) + extra;
}
function tierBadge(tier) {
  const t = tierOf(tier);
  return `<span class="pm-badge tier" style="background:${t.color}22;color:${t.color === "#e3cf63" ? "#8a7400" : t.color}"><i style="background:${t.color}"></i>${t.label}</span>`;
}
function tierScale(tier) { // five steps, likeliest first; the lease's own step is filled in
  const t = tierOf(tier);
  return `<div class="tiers">${PIPE.tiers.map((x) => `<i title="${esc(x.label)}" style="background:${x.rank === t.rank ? x.color : "#e8e4dd"}"></i>`).join("")}</div>` +
    `<div class="tiers-ends"><span>Drilling now</span><span>Proposed</span></div>`;
}
const fmtDay = (d) => (d ? new Date(d + "T00:00Z").toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }) : null);
function pipelineCard(p, f) {
  if (f) { const [lon, lat] = anchorOf(f.geometry); p._temp = tempTxt(tempAt(lon, lat)); }
  const t = tierOf(p.tier), ac = num(p.acres);
  const tiles = [`<div><b>${ac ? Math.round(ac).toLocaleString() : "–"}</b><span>acres (${ac ? (ac * 0.004047).toFixed(1) : "–"} km²)</span></div>`,
    p.expires ? `<div><b>${p.expires.slice(0, 4)}</b><span>lease expires</span></div>` : p.pending ? `<div><b>${p.lease_number ? "Pending" : "Review"}</b><span>${p.lease_number ? "lease not yet issued" : "decision ~Apr 2027"}</span></div>` : ""];
  const facts = [["Lease", p.lease_number && `${esc(p.lease_number)}${p.legacy_number ? ` <span class="muted">(${esc(p.legacy_number)})</span>` : ""}`],
    ["Type", p.lease_type && esc(p.lease_type)], p.holder ? ["Holder", esc(title(p.holder))] : ["Developer", esc(p.developer || "Not listed")],
    ["Unit", p.unit_name && esc(title(p.unit_name))], ["Issued", fmtDay(p.effective)], ["Expires", fmtDay(p.expires)], ["Heat at depth", p._temp]]
    .filter((r) => r[1]).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");
  return tierBadge(p.tier) +
    `<h2 style="margin-top:8px">${esc(p.project)}</h2>` +
    `<div class="meta">${esc(t.means)}</div>` +
    tierScale(p.tier) +
    `<div class="summary">${tiles.join("")}</div>` +
    `<p class="lead">${esc(p.summary)}</p>` +
    (p.status?.length ? `<ul class="status">${p.status.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "") +
    `<dl class="facts">${facts}</dl>` +
    [p.match_note, p.geometry_note].filter(Boolean).map((n) => `<p class="note">${esc(n)}</p>`).join("") +
    (p.sources?.length ? `<h3 class="sec">Sources</h3><ul class="srcs">${p.sources.map((x) => `<li><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)} ↗</a></li>`).join("")}</ul>` : "") +
    `<p class="note">Status as of ${fmtDay(PIPE.as_of)}. The likelihood step is a judgment from each project's stage, not a statistical probability.</p>`;
}
/** Lease projects across the lease and pending layers: name, tier, features and lon/lat bounds. */
function leaseProjects(only) {
  const out = new Map();
  for (const o of OVERLAYS.filter((q) => q.type === "tier" && q.data && (!only || q.id === only))) {
    for (const f of o.data.features) {
      const p = f.properties, id = p.project_id === "unassigned" ? p.lease_number : p.project_id;
      const q = out.get(id) || out.set(id, { id, name: p.project, tier: p.tier, rank: p.tier_rank, o, feats: [], bb: [Infinity, Infinity, -Infinity, -Infinity] }).get(id);
      q.feats.push(f);
      const g = f.geometry, rings = g.type === "Polygon" ? g.coordinates : g.coordinates.flat();
      for (const r of rings) for (const [x, y] of r) q.bb = [Math.min(q.bb[0], x), Math.min(q.bb[1], y), Math.max(q.bb[2], x), Math.max(q.bb[3], y)];
    }
  }
  return [...out.values()].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
}
/** Fly the camera to a lease project, outline its biggest piece and open its card. */
async function zoomToProject(q) {
  if (!q) return;
  for (const x of [byId(q.o.parent), q.o]) if (x && !x.on) x.li.click(); // turn its layer (and parent) back on if hidden
  const [x0, y0, x1, y1] = q.bb, lon = (x0 + x1) / 2, lat = (y0 + y1) / 2;
  const spanKm = Math.max((x1 - x0) * KM_LON, (y1 - y0) * KM_LAT);
  const f = q.feats.reduce((a, b) => (areaOf(b) > areaOf(a) ? b : a));
  await showFeature({ o: q.o, f }); // also closes any open chunk
  focusOn(model.localToWorld(new THREE.Vector3(X(lon), elevAt(lon, lat) * VEX, Z(lat))), clamp(spanKm * 4.5, 70, 420));
}
// ------------------------------------------------------------------ investment & development context
const money = (v) => (v >= 1e6 ? `$${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M` : v >= 1e3 ? `$${Math.round(v / 1e3).toLocaleString()}K` : `$${v}`);
const srcList = (arr) => `<ul class="srcs">${arr.map((x) => `<li><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)} ↗</a></li>`).join("")}</ul>`;
/** Stanford Thermal Earth Model temperature (°C) at 3 and 5 km for a point, or null outside the grid. */
function tempAt(lon, lat) {
  if (!TDEPTH) return null;
  const i = Math.round((TDEPTH.y1 - lat) / TDEPTH.step), j = Math.round((lon - TDEPTH.x0) / TDEPTH.step);
  if (i < 0 || j < 0 || i >= TDEPTH.H || j >= TDEPTH.W) return null;
  const k = i * TDEPTH.W + j, t3 = TDEPTH.t3[k], t5 = TDEPTH.t5[k];
  return t3 == null && t5 == null ? null : { t3, t5 };
}
const tempTxt = (t) => (t ? `~${t.t3 ?? "–"} °C at 3 km · ~${t.t5 ?? "–"} °C at 5 km` : null);
/** Which BLM sage-grouse habitat (PHMA / GHMA) a point falls in, or null. */
async function sageAt(lon, lat) {
  const o = byId("sage_grouse");
  o.data ||= await fetchJSON(DATA + o.file);
  const f = o.data.features.find((q) => distKm(q, lon, lat) === 0);
  return f ? f.properties : null;
}
function queueCard(o, f) {
  const p = f.properties, [lon, lat] = f.geometry.coordinates;
  const here = o.data.features.filter((q) => q !== f && q.geometry.coordinates[0] === lon && q.geometry.coordinates[1] === lat).map((q) => q.properties);
  const tiles = [`<div><b>${p.mw} MW</b><span>requested</span></div>`, `<div><b>${esc(p.status)}</b><span>queue status</span></div>`,
    p.in_service ? `<div><b>${p.in_service.slice(0, 4)}</b><span>target in-service</span></div>` : ""];
  const lead = p.active
    ? `A developer has asked BPA to connect ${p.mw} MW of geothermal power. BPA doesn't publish who, but a connection request is the clearest public sign of a planned power plant beyond a lease.`
    : "Withdrawn: an earlier attempt to connect geothermal power here that didn't go ahead.";
  const facts = [["Request", `BPA ${esc(p.request)}${p.project ? ` · ${esc(p.project)}` : ""}`], ["Requester", esc(p.requestor || "Not published")], ["Filed", fmtDay(p.requested)],
    ["County", esc(p.county)], ["Connects at", esc(p.poi)], ["Marker", `${esc(p.mapped_to)}: the connection point, not the plant site`]]
    .filter((r) => r[1]).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");
  return `<span class="pm-badge teal">Grid-connection request</span><h2 style="margin-top:8px">${p.mw} MW geothermal → BPA</h2>` +
    `<div class="summary">${tiles.join("")}</div><p class="lead">${lead}</p><dl class="facts">${facts}</dl>` +
    (p.note ? `<p class="note">${esc(p.note)}</p>` : "") +
    (here.length ? `<h3 class="sec">Other requests at this connection point</h3><ul class="status">${here.map((q) => `<li>${esc(q.request)}: ${q.mw} MW, filed ${q.requested.slice(0, 4)}, ${esc(q.status.toLowerCase())}</li>`).join("")}</ul>` : "") +
    `<h3 class="sec">Source</h3>${srcList([{ title: "BPA Interconnection Request Queue (updated daily)", url: "https://www.bpa.gov/energy-and-services/transmission/interconnection" }])}`;
}
function sageCard(p, lon, lat) {
  const phma = p.HMA === "PHMA", sg = INVEST?.sage_grouse;
  return `<span class="pm-badge sage">Constraint</span><h2 style="margin-top:8px">Sage-grouse ${esc(p.label)}</h2>` +
    `<div class="meta">${lat.toFixed(3)}°N, ${(-lon).toFixed(3)}°W</div>` +
    `<p class="lead">${phma ? "Priority habitat: the strictest category. Geothermal leasing is allowed only without surface facilities on the parcel, so wells and plants must sit outside it." : "General habitat: development is allowed with conditions, but BLM steers leasing outside sage-grouse habitat first."}</p>` +
    (sg ? `<p class="note">${esc(sg.text)}</p><h3 class="sec">Sources</h3>${srcList(sg.sources)}` : "");
}

/** Investment overview: headline numbers, a dated timeline, grid requests, jobs and local revenue. */
const KIND = { private: { label: "Private capital", color: "#008ba3" }, public: { label: "Public funding", color: "#d06a26" },
  lease: { label: "Lease sales", color: "#5b6fd0" }, milestone: { label: "Milestones", color: "#b08f00" } };
const yearOf = (d) => { const [y, m] = d.split("-").map(Number); return y + (m ? (m - 0.5) / 12 : 0.5); };
function timelineSVG(events) {
  const W = 780, H = 176, L = 118, R = 14, T = 10, lanes = Object.keys(KIND), lh = 34;
  const y0 = 2010, y1 = 2027, x = (v) => L + ((v - y0) / (y1 - y0)) * (W - L - R);
  const ticks = []; for (let y = y0; y <= y1; y += 2) ticks.push(y);
  const grid = ticks.map((y) => `<line x1="${x(y)}" x2="${x(y)}" y1="${T}" y2="${T + lanes.length * lh}" class="tg"/><text x="${x(y)}" y="${T + lanes.length * lh + 14}" class="tt">${y}</text>`).join("");
  const rows = lanes.map((k, i) => `<text x="${L - 10}" y="${T + i * lh + lh / 2 + 4}" class="tl">${KIND[k].label}</text><line x1="${L}" x2="${W - R}" y1="${T + i * lh + lh / 2}" y2="${T + i * lh + lh / 2}" class="tr"/>`).join("");
  const dots = events.map((e, n) => {
    const cy = T + lanes.indexOf(e.kind) * lh + lh / 2, cx = x(yearOf(e.date));
    const same = events.slice(0, n).filter((q) => q.kind === e.kind && Math.abs(yearOf(q.date) - yearOf(e.date)) < 0.4).length; // nudge overlapping dots
    const left = cx > W - 90; // keep late labels inside the chart
    const lab = e.usd ? `<text x="${cx + same * 9 + (left ? -10 : 10)}" y="${cy - 8}" class="tv" text-anchor="${left ? "end" : "start"}">${money(e.usd)}</text>` : "";
    return `<g class="ev" data-n="${n}"><circle cx="${cx + same * 9}" cy="${cy}" r="12" fill="transparent"/><circle cx="${cx + same * 9}" cy="${cy}" r="6" fill="${KIND[e.kind].color}" stroke="#fff" stroke-width="2"/>${lab}</g>`;
  }).join("");
  return `<svg viewBox="0 0 ${W} ${H}" class="tl-svg" role="img" aria-label="Timeline of Oregon geothermal investment events">${grid}${rows}${dots}</svg>`;
}
async function openInvest() {
  if (!INVEST) return;
  const S = INVEST.summary, tl = [...INVEST.timeline].sort((a, b) => yearOf(a.date) - yearOf(b.date));
  const sites = SUIT?.sites || [];
  const sage = await Promise.all(sites.map((f) => sageAt(...f.geometry.coordinates)));
  const inP = sage.filter((h) => h?.HMA === "PHMA").length, inG = sage.filter((h) => h?.HMA === "GHMA").length;
  const split = INVEST.local_revenue.federal_split, rot = INVEST.jobs.rule_of_thumb;
  const sales = tl.filter((e) => e.kind === "lease");
  const kpi = (b, s, sub = "") => `<div class="kpi"><b>${b}</b><span>${s}</span>${sub ? `<em>${sub}</em>` : ""}</div>`;
  const qrows = INVEST.queue.map((r) => `<tr class="${r.active ? "act" : ""}"><td>${esc(r.request)}</td><td>${r.requested.slice(0, 7)}</td><td class="n">${r.mw}</td><td>${esc(r.county)}</td><td>${esc(r.poi || "–")}</td><td>${r.active ? `<b>${esc(r.status)}</b>` : esc(r.status)}</td></tr>`).join("");
  const host = document.createElement("div");
  host.id = "invest-modal";
  host.innerHTML = `<div class="iv-card" role="dialog" aria-label="Investment overview">
    <button class="iv-close" aria-label="Close">×</button>
    <h2>Geothermal in Oregon: development &amp; investment</h2>
    <div class="meta">Status as of ${fmtDay(INVEST.as_of)}. Every figure links to its source below; estimates are marked.</div>
    <div class="kpis">
      ${kpi(`${S.operating_mw} MW`, "operating today", S.operating_plants.join(" · "))}
      ${kpi(`${S.queue_active_mw} MW`, "asking to connect to the grid", `${S.queue_active_n} active BPA requests, both near Newberry`)}
      ${kpi(`${Math.round(S.leased_acres / 1000)}K acres`, "under federal lease", `+${Math.round(S.pending_acres / 1000)}K sold, pending · ~${Math.round(S.proposed_acres / 1000)}K proposed`)}
      ${kpi(money(S.private_usd + S.public_usd + S.lease_bids_usd), "committed or offered since 2010", `${money(S.private_usd)} private · ${money(S.public_usd)} public · ${money(S.lease_bids_usd)} lease bids`)}
    </div>
    <h3 class="sec">Timeline</h3>
    <div class="tl-wrap">${timelineSVG(tl)}<div class="tl-tip hidden"></div></div>
    <details class="method"><summary>All events (table)</summary><table class="iv-t"><tr><th>When</th><th>Type</th><th>Event</th><th class="n">Amount</th></tr>
      ${tl.map((e) => `<tr><td>${e.date}</td><td>${KIND[e.kind].label}</td><td><a href="${esc(e.source.url)}" target="_blank" rel="noopener">${esc(e.label)}</a></td><td class="n">${e.usd ? money(e.usd) : "–"}</td></tr>`).join("")}</table></details>
    <div class="iv-cols">
      <section>
        <h3 class="sec">Lease bids are rising</h3>
        <div class="kpis two">${S.bid_per_acre.map((b, i) => kpi(`$${b.usd_per_acre}/acre`, `${b.date.slice(0, 4)} · ${esc(sales[i].label.split(":")[1] || sales[i].label)}`)).join("")}</div>
        <h3 class="sec">Where lease money goes</h3>
        <p>${esc(INVEST.local_revenue.federal_split.text)}</p>
        <ul class="status"><li>State of Oregon: about <b>${money(S.lease_state_share_usd)}</b> from the 2025 and 2026 sales.</li>
          <li>Counties: about <b>${money(Math.round(sales[0].usd * split.county))}</b> to Malheur (2025) and <b>${money(Math.round(sales[1].usd * split.county))}</b> to Marion (2026); future rents and royalties split the same way.</li></ul>
        <h3 class="sec">Property tax &amp; state tax</h3>
        <p>${esc(INVEST.local_revenue.property_tax.text)}</p><p>${esc(INVEST.local_revenue.state_tax.text)}</p>
      </section>
      <section>
        <h3 class="sec">Jobs</h3>
        <ul class="status">${INVEST.jobs.facts.map((j) => `<li><b>${esc(j.title)}:</b> ${esc(j.text)}</li>`).join("")}</ul>
        <div class="est"><b>Estimate if both queued projects are built (${S.queue_active_mw} MW):</b> about <b>${S.est_permanent_jobs_queue}</b> permanent jobs and <b>${S.est_construction_person_years_queue.toLocaleString()}</b> person-years of construction and manufacturing work, roughly ${rot.total_multiplier}× that counting suppliers and local spending.
          <span class="src">${esc(rot.text)}</span></div>
        <h3 class="sec">Constraint: sage-grouse habitat</h3>
        <p><b>${inP}</b> of the ${sites.length} potential sites sit in priority habitat and <b>${inG}</b> in general habitat. ${esc(INVEST.sage_grouse.text)}</p>
      </section>
    </div>
    <h3 class="sec">Grid-connection requests (BPA, geothermal, Oregon)</h3>
    <table class="iv-t q"><tr><th>Request</th><th>Filed</th><th class="n">MW</th><th>County</th><th>Connects at</th><th>Status</th></tr>${qrows}</table>
    <p class="note">BPA doesn't publish requesters for recent requests. Other utilities' queues (PacifiCorp, Idaho Power, PGE) aren't included yet.</p>
    <h3 class="sec">Sources</h3>
    ${srcList([...tl.map((e) => e.source), ...INVEST.jobs.facts.flatMap((j) => j.sources), rot.source, INVEST.local_revenue.federal_split.source, INVEST.local_revenue.property_tax.source, INVEST.local_revenue.state_tax.source, ...INVEST.sage_grouse.sources]
      .filter((x, i, a) => a.findIndex((y) => y.url === x.url) === i))}
  </div>`;
  document.body.appendChild(host);
  const close = () => host.remove();
  host.querySelector(".iv-close").onclick = close;
  host.onclick = (e) => e.target === host && close();
  const tip = host.querySelector(".tl-tip"), wrap = host.querySelector(".tl-wrap");
  host.querySelectorAll(".ev").forEach((g) => {
    const e = tl[+g.dataset.n];
    g.onmouseenter = (ev) => {
      tip.innerHTML = `<b>${esc(e.label)}</b><br>${e.date}${e.usd ? ` · ${money(e.usd)}` : ""}<br><span>${KIND[e.kind].label} · click for source</span>`;
      tip.classList.remove("hidden");
      const r = wrap.getBoundingClientRect(), c = g.querySelector("circle").getBoundingClientRect();
      tip.style.left = `${Math.min(c.left - r.left + 14, r.width - 250)}px`; tip.style.top = `${c.top - r.top - 8}px`;
    };
    g.onmouseleave = () => tip.classList.add("hidden");
    g.onclick = () => window.open(e.source.url, "_blank", "noopener");
  });
}

function showUnmapped(i) {
  const u = PIPE.unmapped[i];
  closeInspect();
  document.getElementById("inspect-body").innerHTML = tierBadge(u.tier) +
    `<h2 style="margin-top:8px">${esc(u.name)}</h2><div class="meta">Location not public, so it isn't drawn on the map.</div>` +
    tierScale(u.tier) + `<p class="lead">${esc(u.summary)}</p>` +
    `<h3 class="sec">Sources</h3><ul class="srcs">${u.sources.map((x) => `<li><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)} ↗</a></li>`).join("")}</ul>`;
  document.getElementById("inspect").classList.remove("hidden");
}
function featureLabel(o, f) {
  const p = f.properties;
  if (o.type === "tier") return `${p.project} · ${tierOf(p.tier).label}`;
  if (o.id === "interconnection_queue") return `BPA ${p.request} · ${p.mw} MW geothermal · ${p.status}`;
  if (o.id === "sage_grouse") return `Sage-grouse ${p.label}`;
  switch (o.id) {
    case "volcanic_vents": return `${p.vent_name} · ${p.feat_type} · ${p.youngestag}`;
    case "hot_springs": return `${p.name}${num(p.temp_c) != null ? ` · ${Math.round(p.temp_c)} °C` : ""}`;
    case "geothermal_wells": return `${p.well_name && p.well_name !== "WATER WELL" ? title(p.well_name) : title(p.well_type || "Well")}${num(p.gradient_c_per_km) != null ? ` · ${Math.round(p.gradient_c_per_km)} °C/km` : ""}`;
    case "earthquakes": return `M${(+p.mag).toFixed(1)} · ${String(p.time_utc).slice(0, 4)}`;
    case "geology_faults": return `${p.Label || "Fault"} · ${kmTxt(lengthKm(f.geometry))}`;
    case "transmission_lines": return `${num(p.voltage_kv) != null ? `${Math.round(p.voltage_kv)} kV` : "Line"} · ${title(p.OWNER || "")}`;
    case "blm_geothermal_leases": return `BLM lease · ${p.CSE_NM ? title(p.CSE_NM) : p.CSE_NR}`;
  }
  return "";
}
let selected = null;
async function showFeature(hit) {
  if (chunk) closeChunk(true);
  selected = hit;
  composeTop();
  const html = await featureCard(hit.o, hit.f);
  if (selected !== hit || !html) return;
  document.getElementById("inspect-body").innerHTML = html;
  document.getElementById("inspect").classList.remove("hidden");
  document.getElementById("inspect").scrollTop = 0;
}
function drawSelected(c) {
  if (!selected) return;
  const { o, f } = selected, g = f.geometry;
  c.save();
  c.strokeStyle = "#1d1f23"; c.lineJoin = c.lineCap = "round";
  if (g.type === "Point") {
    const r = dotR(o.rOf ? o.rOf(f.properties) : o.r) + 7 * PS * PS; // ring hugs the dot at any zoom
    c.lineWidth = 3.5 * PS * PS;
    c.beginPath(); c.ellipse(px(g.coordinates[0]), py(g.coordinates[1]), r, r * (KM_LON / KM_LAT), 0, 0, Math.PI * 2); c.stroke();
  } else if (g.type === "Polygon" || g.type === "MultiPolygon") {
    c.lineWidth = (o.type === "tier" ? 2.6 : 5) * PS;
    for (const p of g.type === "Polygon" ? [g.coordinates] : g.coordinates) { c.beginPath(); p.forEach((r) => trace(c, r)); c.stroke(); }
  } else {
    c.strokeStyle = "rgba(255,255,255,0.9)"; c.lineWidth = (9) * PS;
    c.beginPath(); linesOf(g).forEach((l) => trace(c, l)); c.stroke();
    c.strokeStyle = "#1d1f23"; c.lineWidth = (4.5) * PS; c.stroke();
  }
  c.restore();
}
function closeInspect() {
  if (chunk) closeChunk();
  document.getElementById("inspect").classList.add("hidden");
  if (selected) { selected = null; composeTop(); }
}

/** Nearest transmission line and substation to a plant (km), from the web bundle. */
const vecFetch = (id) => (vecCache[id] ||= fetchJSON(DATA + `vector/${id}.geojson`));
async function nearestGrid(p) {
  const [lines, subs] = await Promise.all([vecFetch("transmission_lines"), vecFetch("substations")]);
  const P = [X(p.lon), Z(p.lat)];
  const segDist = (a, b) => {
    const dx = b[0] - a[0], dz = b[1] - a[1], L = dx * dx + dz * dz || 1;
    const t = clamp(((P[0] - a[0]) * dx + (P[1] - a[1]) * dz) / L, 0, 1);
    return Math.hypot(P[0] - (a[0] + t * dx), P[1] - (a[1] + t * dz));
  };
  let line = null;
  for (const f of lines.features) {
    const g = f.geometry;
    if (!g) continue;
    for (const l of linesOf(g)) {
      for (let i = 0; i < l.length - 1; i++) {
        const d = segDist([X(l[i][0]), Z(l[i][1])], [X(l[i + 1][0]), Z(l[i + 1][1])]);
        if (!line || d < line.km) line = { km: d, kv: f.properties.voltage_kv, owner: f.properties.OWNER };
      }
    }
  }
  let sub = null;
  for (const f of subs.features) {
    const c = f.geometry?.coordinates;
    if (!c) continue;
    const d = Math.hypot(X(c[0]) - P[0], Z(c[1]) - P[1]);
    if (!sub || d < sub.km) sub = { km: d, kv: f.properties.max_volt_kv };
  }
  return { line, sub };
}
/** Animated drilling card for a lease project with a curated drill profile (e.g. Quaise's Project Obsidian). */
function showDrill(id) {
  const q = leaseProjects().find((x) => x.id === id), d = PIPE?.drill_profiles?.[id];
  if (!q || !d) return;
  const f = q.feats.reduce((a, b) => (areaOf(b) > areaOf(a) ? b : a)), lon = (q.bb[0] + q.bb[2]) / 2, lat = (q.bb[1] + q.bb[3]) / 2;
  const R = regionAt(lon, lat);
  openDrill(d, { project: f.properties, column: R ? COLS[R.ci] : null, temp: tempAt(lon, lat), asOf: fmtDay(PIPE.as_of) });
}
function showPlant(p) {
  if (p.lease) return PIPE?.drill_profiles?.[p.lease.id] ? (zoomToProject(p.lease), showDrill(p.lease.id)) : zoomToProject(p.lease);
  const R = regionAt(p.lon, p.lat);
  openPlant(p, { rules: PLANTS.tax_rules, lcoe: PLANTS.lcoe_benchmarks, column: R ? COLS[R.ci] : null, grid: nearestGrid(p) });
}

// ------------------------------------------------------------------ camera tween
let camTween = null;
function focusOn(target, dist, pos = null) {
  const dir = camera.position.clone().sub(controls.target).normalize();
  camTween = { t0: performance.now(), dur: 1100, g0: controls.target.clone(), p0: camera.position.clone(),
    g1: target, p1: pos ?? target.clone().add(dir.multiplyScalar(dist)) };
}
/** Reset view: north-up and centred, camera due south of the map and tilted ~30° from overhead,
 *  so the north edge leans slightly away from the viewer. */
const NORTH_UP_D = HOME.pos.distanceTo(HOME.target), NORTH_UP_TILT = 0.52; // radians from straight down
/** Computed at click time: the map (centred on LON0/LAT0 = world origin) is centred in the space right of the
 *  layer panel, by aiming the camera half the panel's width to the left of the map's middle. */
function northUpView() {
  const panel = document.getElementById("layers").getBoundingClientRect();
  const leftPx = panel.right > innerWidth * 0.6 ? 0 : panel.right; // panel stacked full-width on phones: no shift
  const wpp = (2 * NORTH_UP_D * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / innerHeight; // world units per pixel
  const target = new THREE.Vector3(-(leftPx / 2) * wpp, 0, 0);
  return { target, pos: target.clone().add(new THREE.Vector3(0, NORTH_UP_D * Math.cos(NORTH_UP_TILT), NORTH_UP_D * Math.sin(NORTH_UP_TILT))) };
}
/** Back to the north-up view: drops any lifted chunk and closes the card. */
function resetView() {
  closeChunk();
  closeInspect();
  const v = northUpView();
  focusOn(v.target, 0, v.pos);
}
document.getElementById("reset-view").addEventListener("click", resetView);
addEventListener("keydown", (e) => { if (e.key === "Home" && !e.target.closest?.("input,textarea")) resetView(); });
function stepCamera(now) {
  if (!camTween) return;
  const t = easeInOut((now - camTween.t0) / camTween.dur);
  controls.target.lerpVectors(camTween.g0, camTween.g1, t);
  camera.position.lerpVectors(camTween.p0, camTween.p1, t);
  if (t >= 1) camTween = null;
}

// ------------------------------------------------------------------ UI
function layerMini(o) {
  const mini = document.createElement("li");
  mini.className = "mini" + (isOn(o) ? "" : " hidden");
  const projLinks = (list) => list.map((q) => `<div class="link proj" data-p="${esc(q.id)}"><i class="sq" style="background:${tierOf(q.tier).color}"></i>${esc(q.name)}</div>`).join("");
  if (o.type === "suit") {
    mini.innerHTML = `<div class="steps">${SUIT_BANDS.map((c) => `<i style="background:${c}"></i>`).join("")}</div>` +
      `<div class="ends"><span>Like today's plants</span><span>Better</span></div><div>Pins: top ${SUIT?.sites.length ?? 0} candidates</div>` +
      (SUIT ? `<div class="link" data-m="1">How is this scored?</div>` : "");
    mini.querySelector("[data-m]")?.addEventListener("click", (e) => { e.stopPropagation(); showMethod(); });
  } else if (o.type === "temp" && TDEPTH) {
    mini.innerHTML = `<div class="seg">${[3, 5].map((d) => `<button data-d="${d}" class="${o.depth === d ? "sel" : ""}">${d} km</button>`).join("")}</div>` +
      `<div><i style="height:7px;width:150px;background:linear-gradient(90deg,#000004,#57106e,#bc3754,#f98e09,#fcffa4)"></i></div>` +
      `<div class="ends"><span>${TDEPTH.domain[0]} °C</span><span>${TDEPTH.domain[1]} °C</span></div><div>Stanford Thermal Earth Model, ~4 km grid</div>`;
    mini.querySelectorAll("[data-d]").forEach((el) => (el.onclick = async (e) => {
      e.stopPropagation();
      o.depth = +el.dataset.d;
      mini.querySelectorAll("[data-d]").forEach((x) => x.classList.toggle("sel", x === el));
      await loadOverlay(o); paintOverlays(); composeTop();
    }));
  } else if (o.id === "geothermal_leases" && PIPE) {
    mini.innerHTML = `<div class="cap">Likelihood of breaking ground</div><div class="tiers-key">` +
      PIPE.tiers.map((t) => `<span><i class="sq" style="background:${t.color}"></i>${t.label}</span>`).join("") + `</div>` +
      `<div class="cap" style="margin-top:5px">Drill rigs</div><div class="tiers-key">` +
      Object.values(RIG_STATES).map((r) => `<span><svg width="10" height="12" viewBox="0 0 10 12" aria-hidden="true"><path d="M5 0.8 L9 11.2 M5 0.8 L1 11.2 M2.6 7 H7.4 M3.6 3.8 H6.4" stroke="${r.css}" stroke-width="1.6" fill="none" stroke-linecap="round"/></svg>${r.label}</span>`).join("") + `</div>` +
      `<div class="cap" style="margin-top:5px">Leases · click to zoom</div>` + projLinks(leaseProjects("geothermal_leases"));
  } else if (o.id === "geothermal_pending" && PIPE) {
    mini.innerHTML = `<div class="cap">Sold, pending or under review · click to zoom</div>` + projLinks(leaseProjects("geothermal_pending")) +
      `<div class="cap" style="margin-top:5px">Announced, no public site</div>` +
      PIPE.unmapped.map((u, i) => `<div class="link" data-u="${i}"><i class="sq" style="background:${tierOf(u.tier).color}"></i>${esc(u.name)}</div>`).join("");
  } else if (o.id === "interconnection_queue") {
    mini.innerHTML = `<div><i class="sq round" style="background:#0f766e"></i>Active request (marker at connection point)</div><div><i class="sq round small" style="background:#a3a3a3"></i>Withdrawn</div>`;
  } else if (o.type === "habitat") {
    mini.innerHTML = `<div><i class="sq" style="background:rgba(92,127,58,0.6)"></i>Priority habitat (PHMA)</div><div><i class="sq" style="background:rgba(150,178,110,0.5)"></i>General habitat (GHMA)</div>`;
  } else if (o.type === "kv") {
    mini.innerHTML = [...KV].reverse().map((k) => `<div><i style="background:${k.color};height:${Math.max(2, k.w * 0.8)}px"></i>${k.label}</div>`).join("");
  } else return null;
  mini.querySelectorAll(".link[data-u]").forEach((el) => (el.onclick = (e) => { e.stopPropagation(); showUnmapped(+el.dataset.u); }));
  mini.querySelectorAll(".link[data-p]").forEach((el) => (el.onclick = (e) => { e.stopPropagation(); zoomToProject(leaseProjects().find((q) => q.id === el.dataset.p)); }));
  return mini;
}
function renderLayerList() {
  const ul = document.getElementById("layer-list");
  ul.innerHTML = "";
  const rows = new Map();
  const sync = () => { // show/hide rows and legends after any toggle (sub-layers follow their parent)
    for (const [o, { li, mini }] of rows) {
      li.classList.toggle("on", !!o.on);
      if (o.parent) li.classList.toggle("hidden", !byId(o.parent).on);
      mini?.classList.toggle("hidden", !isOn(o));
    }
    pins.forEach((q) => (q.g.visible = !!byId("potential").on));
  };
  for (const [gid, gname] of GROUPS) {
    const head = document.createElement("li");
    head.className = "group";
    head.textContent = gname;
    ul.appendChild(head);
    const members = OVERLAYS.filter((o) => o.group === gid && !o.parent);
    for (const o of members) for (const q of [o, ...OVERLAYS.filter((c) => c.parent === o.id)]) {
      const li = document.createElement("li");
      li.className = "layer" + (q.parent ? " sub" : "");
      li.innerHTML = `<span class="dot" style="background:${q.dot || q.color}"></span><span class="name">${q.label}</span>`;
      const mini = layerMini(q);
      rows.set(q, { li, mini });
      q.li = li;
      li.onclick = async () => {
        q.on = !q.on;
        sync();
        const need = [q, ...OVERLAYS.filter((c) => c.parent === q.id)].filter((x) => isOn(x) && !x.data && !NO_FETCH.includes(x.type) || x.type === "temp" && isOn(x));
        if (need.length) { li.classList.add("loading"); await Promise.all(need.map(loadOverlay)); li.classList.remove("loading"); }
        paintOverlays(); composeTop();
      };
      ul.appendChild(li);
      if (mini) ul.appendChild(mini);
    }
    if (gid === "development" && INVEST) {
      const btn = document.createElement("li");
      btn.className = "panel-link";
      btn.innerHTML = `<button>Investment, jobs &amp; local revenue →</button>`;
      btn.querySelector("button").onclick = () => openInvest();
      ul.appendChild(btn);
    }
  }
  sync();
}

const fmtM = (m) => (m >= 1000 ? `${(m / 1000).toFixed(2).replace(/\.?0+$/, "")} km` : `${Math.round(m)} m`);
const unitName = (u) => (u.name && u.name !== "Unnamed" ? u.name : u.strat_name || "Unnamed unit");
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "–");
const age = (a) => (a == null ? "?" : a < 10 ? +a.toFixed(1) : Math.round(a));

function renderCard(C) {
  const g = C.gradient_c_per_km || 30;
  const at = (km) => Math.round(10 + g * km);
  const rows = C.bands.map((b, i) => {
    const u = b.unit;
    return `<div class="band" data-bi="${i}"><i style="background:${b.fam.color}"></i>` +
      `<div><b>${cap(u.lithology)}</b><span>${unitName(u)} · ${age(u.top_age_ma)}–${age(u.bottom_age_ma)} Ma</span></div>` +
      `<div class="d"><span>${fmtM(b.top)}–${fmtM(b.bot)}</span><br><span>${Math.round(u.est_temp_top_c)}–${Math.round(u.est_temp_bottom_c)} °C</span></div></div>`;
  }).join("");
  document.getElementById("inspect-body").innerHTML =
    `<h2>${C.col_name}</h2>` +
    `<div class="summary"><div><b>${Math.round(g)} °C/km</b><span>heat gradient</span></div><div><b>~${at(1)} °C</b><span>at 1 km</span></div><div><b>~${at(3)} °C</b><span>at 3 km</span></div></div>` +
    (C.bands.length ? `<div class="stack">${rows}</div>` : `<p class="note">No layers with a known thickness for this region.</p>`) +
    `<p class="note">Mapped layers reach ${fmtM(C.deepest)}. ` +
    (C.skipped.length ? `${C.skipped.length} more units are listed here with no known thickness, so they aren't drawn. ` : "") +
    `Layer heights in the 3D chunk are stretched so thin layers stay visible; the depths above are the real ones. Regional Macrostrat column, so depths are approximate.</p>`;
  document.getElementById("inspect").classList.remove("hidden");
  document.querySelectorAll("#inspect .band").forEach((el) => {
    el.onmouseenter = () => highlightBand(+el.dataset.bi);
    el.onmouseleave = () => highlightBand(-1);
  });
}
function highlightBand(bi) {
  if (!chunk) return;
  chunk.bands.forEach((m, i) => m.material.emissive.setHex(i === bi ? 0x3a3a3a : 0x000000));
  document.querySelectorAll("#inspect .band").forEach((el) => el.classList.toggle("sel", +el.dataset.bi === bi));
  if (bi >= 0) document.querySelector(`#inspect .band[data-bi="${bi}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}
document.getElementById("inspect-close").onclick = () => closeInspect();
addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  const m = document.getElementById("invest-modal");
  if (m) m.remove(); else closeInspect();
});

// pointer: hover a region (tint + name), click to lift it out; hover a lifted layer to highlight it
const ray = new THREE.Raycaster(), mouse = new THREE.Vector2(), pill = document.getElementById("pill");
let down = null, lastHoverBand = -1;
function pick(e) {
  mouse.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(mouse, camera);
  const fh = ray.intersectObjects(flags.map((f) => f.hit), false)[0];
  if (fh) return { plant: fh.object.userData.plant };
  const ph = ray.intersectObjects(pins.filter((q) => q.g.visible).map((q) => q.hit), false)[0];
  if (ph) return { site: ph.object.userData.site };
  if (chunk) {
    const h = ray.intersectObjects(chunk.bands, false)[0];
    if (h) return { band: h.object.userData.bi };
  }
  const h = ray.intersectObjects(patch ? [patch.mesh, topMesh] : [topMesh], false)
    .find((x) => { if (x.object !== topMesh) return true; const q = model.worldToLocal(x.point.clone()); return !inPatch(q.x, q.z); }); // base is hidden under the patch
  if (!h) return null;
  const p = model.worldToLocal(h.point.clone()), lon = LON(p.x), lat = LAT(p.z);
  if (!inOregon(lon, lat)) return null;
  const kmPerPx = (h.distance * 2 * Math.tan((camera.fov * Math.PI) / 360)) / innerHeight / model.scale.x;
  const feat = featureAt(lon, lat, kmPerPx);
  return feat ? { feat } : { region: regionAt(lon, lat) };
}
renderer.domElement.addEventListener("pointerdown", (e) => (down = [e.clientX, e.clientY]));
renderer.domElement.addEventListener("pointerup", (e) => {
  if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
  const hit = pick(e);
  if (hit?.plant) showPlant(hit.plant);
  else if (hit?.site) { if (selected) { selected = null; composeTop(); } showSite(hit.site); }
  else if (hit?.feat) showFeature(hit.feat);
  else if (hit?.region) { if (selected) { selected = null; } openChunk(hit.region); }
  else if (hit?.band != null) highlightBand(hit.band);
});
let hoverPending = false;
renderer.domElement.addEventListener("pointermove", (e) => {
  if (e.buttons || hoverPending) return;
  hoverPending = true;
  requestAnimationFrame(() => {
    hoverPending = false;
    const hit = pick(e);
    const R = hit?.region || null;
    if (R !== hoverRegion) { hoverRegion = R; composeTop(); }
    const bi = hit?.band ?? -1;
    if (bi !== lastHoverBand) { lastHoverBand = bi; highlightBand(bi); }
    renderer.domElement.style.cursor = hit ? "pointer" : "grab";
    const label = hit?.plant ? `${hit.plant.name} · ${hit.plant.lease ? RIG_STATES.drilling.label : hit.plant.status}` : hit?.site ? `Potential site #${hit.site.rank} · ${hit.site.county || ""} · ${hit.site.suitability.toFixed(2)}` : hit?.feat ? featureLabel(hit.feat.o, hit.feat.f) : R && R !== chunk?.region ? COLS[R.ci].col_name : bi >= 0 ? `${cap(chunk.C.bands[bi].unit.lithology)} · ${fmtM(chunk.C.bands[bi].top)}–${fmtM(chunk.C.bands[bi].bot)}` : "";
    pill.textContent = label;
    pill.classList.toggle("hidden", !label);
    pill.style.left = `${e.clientX + 14}px`;
    pill.style.top = `${e.clientY + 12}px`;
  });
});
renderer.domElement.addEventListener("pointerleave", () => pill.classList.add("hidden"));

addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ------------------------------------------------------------------ go
(async () => {
  try {
    await loadAll();
    CH = Math.round(CW * ((DEM.b[3] - DEM.b[1]) / (DEM.b[2] - DEM.b[0])));
    topCanvas = document.createElement("canvas"); topCanvas.width = CW; topCanvas.height = CH;
    topCtx = topCanvas.getContext("2d");
    overlayCanvas = document.createElement("canvas"); overlayCanvas.width = CW; overlayCanvas.height = CH;
    topTex = new THREE.CanvasTexture(topCanvas);
    topTex.colorSpace = THREE.SRGBColorSpace;
    topTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    topMat.map = topTex;

    buildRelief();
    buildGrid();
    buildTop();
    buildWalls();
    buildFlags();
    buildPins();
    await Promise.all(OVERLAYS.filter((o) => o.on).map((o) => loadOverlay(o).catch((e) => { console.warn(o.id, e); o.on = false; })));
    paintOverlays();
    composeTop();
    renderLayerList();
    camera.position.copy(HOME.pos);
    controls.target.copy(HOME.target);
    controls.update();
    setStatus("");
    const loop = (now) => {
      requestAnimationFrame(loop);
      stepCamera(now);
      controls.update();
      animateChunk(now);
      placeRigs(now);
      keepAboveGround();
      updateDetail();
      renderer.render(scene, camera);
    };
    requestAnimationFrame(loop);
    window.__app = { // for testing
      openChunk: (name) => openChunk(REGIONS.find((R) => COLS[R.ci].col_name.startsWith(name))),
      screenOf: (lon, lat) => { const v = model.localToWorld(new THREE.Vector3(X(lon), elevAt(lon, lat) * VEX, Z(lat))).project(camera); return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight]; },
      openInvest: () => openInvest(),
      zoomTo: (id) => zoomToProject(leaseProjects().find((q) => q.id === id)),
      lookAt: (lon, lat, dist = 160) => focusOn(new THREE.Vector3(X(lon), elevAt(lon, lat) * VEX, Z(lat)), dist),
      openPlant: (id) => showPlant(PLANTS.plants.find((p) => p.id === id)),
      showDrill,
      showFeature: (id, i = 0) => { const o = OVERLAYS.find((q) => q.id === id); return showFeature({ o, f: o.data.features[i] }); },
      featureAt: (lon, lat) => { const h = featureAt(lon, lat, 0.5); return h && featureLabel(h.o, h.f); },
      showSite: (rank) => showSite(pins.find((q) => q.site.rank === rank).site),
      flagScreen: (id) => { const f = flags.find((q) => q.p.id === id); const v = f.hit.getWorldPosition(new THREE.Vector3()).project(camera); return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight]; },
    };
  } catch (err) {
    console.error(err);
    setStatus("Could not load data: " + err.message + " (open this page through run.py)");
  }
})();
