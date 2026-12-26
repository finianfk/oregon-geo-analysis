/* Oregon geothermal – "layer cake" block view.
 *
 * Cuts a square slice of Oregon out of the bundled 3DEP DEM, drapes imagery on top, and builds the four
 * side walls from the Macrostrat rock-layer stacks (data/web/subsurface/subsurface_columns.json), so the
 * slice reads like a cut cake. TrackballControls give unrestricted rotation (over the top and underneath).
 *
 * Units: 1 scene unit = 1 km horizontally; vertical = km × exaggeration. x = east, z = south, y = up.
 */
import * as THREE from "three";
import { TrackballControls } from "./vendor/three/TrackballControls.js";

const DATA = "../data/web/";
const KM_LAT = 110.574;
const kmPerLon = (lat) => 111.32 * Math.cos((lat * Math.PI) / 180);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const PRESETS = {
  newberry: { lon: -121.25, lat: 43.7, size: 40 },
  sisters: { lon: -121.77, lat: 44.12, size: 50 },
  alvord: { lon: -118.55, lat: 42.45, size: 60 },
  klamath: { lon: -121.75, lat: 42.25, size: 40 },
  coast: { lon: -124.05, lat: 43.37, size: 40 },
  johnday: { lon: -119.4, lat: 44.6, size: 60 },
};

const S = { ...PRESETS.newberry, depth: 6, vex: 2, drape: "satellite", walls: "lith", spin: false, explode: false };

// ------------------------------------------------------------------ colors
const LITH = {
  basalt: "#3b3551", andesite: "#6d4c6f", dacite: "#a8657f", rhyolite: "#d6869f", "welded tuff": "#d99aa3",
  tuff: "#ebb5b0", ash: "#f3d0c4", volcanic: "#7a4a66", volcaniclastic: "#c49a7f",
  sand: "#f2dfab", gravel: "#e3c98f", silt: "#e8d9b5", clay: "#cdbf9f", mud: "#bfb39a",
  sandstone: "#d8a35f", arenite: "#d8a35f", "quartz arenite": "#e2b878", arkose: "#cf9455", litharenite: "#c99359",
  greywacke: "#b08a5e", graywacke: "#b08a5e", siliciclastic: "#c9a46e", conglomerate: "#b7814f", breccia: "#a9764c",
  siltstone: "#a89f8a", mudstone: "#8f8878", shale: "#75716a", claystone: "#8a8273", argillite: "#6c6a66",
  limestone: "#9fc2d4", carbonate: "#9fc2d4", diatomite: "#ece6d2", chert: "#c4b7a0",
  granite: "#e48a6a", granodiorite: "#d9785a", diorite: "#c96b52", monzonite: "#e09a74", syenite: "#e8a682",
  gabbro: "#8c4a3c", plutonic: "#d97b5b",
  phyllite: "#5e8a6e", schist: "#4f7a5c", amphibolite: "#3f6450", greenstone: "#6a9a5b", metamorphic: "#4f7a5c",
};
const TYPE_FALLBACK = {
  volcanic: "#7a4a66", plutonic: "#d97b5b", siliciclastic: "#c9a46e", carbonate: "#9fc2d4", chemical: "#ddd5bf",
  metamorphic: "#4f7a5c", metasedimentary: "#5e8a6e", metavolcanic: "#6a9a5b",
};
const NODATA_COLOR = "#4a525e";
const lithColor = (u) => (u ? LITH[u.lithology] || TYPE_FALLBACK[u.lith_type] || "#8a8f98" : NODATA_COLOR);

const INFERNO = [[0, 0, 4], [87, 16, 110], [188, 55, 84], [249, 142, 9], [252, 255, 164]];
const TEMP_DOMAIN = [10, 300];
function inferno(t) {
  t = clamp(Number.isFinite(t) ? t : 0, 0, 1);
  const x = t * (INFERNO.length - 1), i = Math.min(Math.floor(x), INFERNO.length - 2), f = x - i;
  return INFERNO[i].map((v, k) => Math.round(v + (INFERNO[i + 1][k] - v) * f));
}
const tmpColor = new THREE.Color();
function linearRGB(hexOrRgb) {
  if (Array.isArray(hexOrRgb)) tmpColor.setRGB(hexOrRgb[0] / 255, hexOrRgb[1] / 255, hexOrRgb[2] / 255, THREE.SRGBColorSpace);
  else tmpColor.set(hexOrRgb);
  return [tmpColor.r, tmpColor.g, tmpColor.b];
}
const tempRGB = (t) => linearRGB(inferno((t - TEMP_DOMAIN[0]) / (TEMP_DOMAIN[1] - TEMP_DOMAIN[0])));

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
  im.crossOrigin = "anonymous";
  im.onload = () => res(im);
  im.onerror = () => rej(new Error("could not load " + u));
  im.src = u;
});

let DEM, HS, HEAT, COLS, COLPOLYS, OREGON;

async function loadAll() {
  const manifest = await fetchJSON(DATA + "layers.json");
  const L = (id) => manifest.layers.find((l) => l.id === id);
  const terr = L("terrain"), hs = L("hillshade"), heat = L("heat_gradient_overlay");
  const [terrBlob, hsImg, heatImg, cols, colPolys, oregon] = await Promise.all([
    fetch(DATA + terr.file).then((r) => r.blob()),
    loadImage(DATA + hs.file),
    loadImage(DATA + heat.file),
    fetchJSON(DATA + "subsurface/subsurface_columns.json"),
    fetchJSON(DATA + "vector/subsurface_column_polygons.geojson"),
    fetchJSON(DATA + "vector/oregon_boundary.geojson"),
  ]);
  // Decode Terrain-RGB without any color management touching the encoded values.
  const bmp = await createImageBitmap(terrBlob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const c = document.createElement("canvas");
  c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  const px = ctx.getImageData(0, 0, c.width, c.height).data;
  const d = terr.elevation_decoder, W = c.width, H = c.height;
  const z = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    z[i] = px[4 * i + 3] < 128 ? NaN : d.offset + px[4 * i] * d.rScaler + px[4 * i + 1] * d.gScaler + px[4 * i + 2] * d.bScaler;
  }
  DEM = { z, W, H, b: terr.bounds };
  HS = { img: hsImg, b: hs.bounds };
  HEAT = { img: heatImg, b: heat.bounds };

  COLS = cols.map((col) => {
    const known = col.units.filter((u) => u.thickness_m > 0).sort((a, b) => a.top_depth_m - b.top_depth_m);
    const bands = known.map((u) => ({ top: u.top_depth_m, bot: u.bottom_depth_m, unit: u, color: lithColor(u) }));
    const deepest = bands.length ? bands[bands.length - 1].bot : 0;
    bands.push({ top: deepest, bot: 1e7, unit: null, color: NODATA_COLOR });
    return { ...col, bands, deepest, skipped: col.units.filter((u) => !(u.thickness_m > 0)) };
  });
  const byId = new Map(COLS.map((c, i) => [c.col_id, i]));
  COLPOLYS = colPolys.features.map((f) => {
    const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
    const rings = polys.flat();
    let bb = [Infinity, Infinity, -Infinity, -Infinity];
    for (const r of rings) for (const [x, y] of r) bb = [Math.min(bb[0], x), Math.min(bb[1], y), Math.max(bb[2], x), Math.max(bb[3], y)];
    return { idx: byId.get(f.properties.col_id), rings, bb };
  }).filter((p) => p.idx != null);
  OREGON = oregon.features.flatMap((f) => (f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates)).flat();
}

// ------------------------------------------------------------------ sampling helpers
function demAt(lon, lat) {
  const { z, W, H, b } = DEM;
  const fx = ((lon - b[0]) / (b[2] - b[0])) * W - 0.5, fy = ((b[3] - lat) / (b[3] - b[1])) * H - 0.5;
  const x0 = clamp(Math.floor(fx), 0, W - 2), y0 = clamp(Math.floor(fy), 0, H - 2);
  const tx = clamp(fx - x0, 0, 1), ty = clamp(fy - y0, 0, 1);
  const v = [z[y0 * W + x0], z[y0 * W + x0 + 1], z[(y0 + 1) * W + x0], z[(y0 + 1) * W + x0 + 1]];
  const w = [(1 - tx) * (1 - ty), tx * (1 - ty), (1 - tx) * ty, tx * ty];
  let s = 0, sw = 0;
  for (let k = 0; k < 4; k++) if (!Number.isNaN(v[k])) { s += v[k] * w[k]; sw += w[k]; }
  return sw > 1e-6 ? s / sw : NaN;
}

function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function colAt(lon, lat) {
  for (const p of COLPOLYS) {
    if (lon < p.bb[0] || lon > p.bb[2] || lat < p.bb[1] || lat > p.bb[3]) continue;
    let inside = false;
    for (const r of p.rings) if (inRing(lon, lat, r)) inside = !inside;
    if (inside) return p.idx;
  }
  // outside every column polygon: nearest column center
  let best = 0, bd = Infinity;
  const k = Math.cos((lat * Math.PI) / 180);
  COLS.forEach((c, i) => {
    const d = ((c.lon ?? lon) - lon) ** 2 * k * k + (c.lat - lat) ** 2;
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}

function boxBlur(src, N, r, passes = 2) {
  let a = Float32Array.from(src), b = new Float32Array(src.length);
  for (let p = 0; p < passes; p++) {
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      let s = 0, n = 0;
      for (let k = -r; k <= r; k++) { s += a[j * N + clamp(i + k, 0, N - 1)]; n++; }
      b[j * N + i] = s / n;
    }
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      let s = 0, n = 0;
      for (let k = -r; k <= r; k++) { s += b[clamp(j + k, 0, N - 1) * N + i]; n++; }
      a[j * N + i] = s / n;
    }
  }
  return a;
}

// ------------------------------------------------------------------ slice grid
let G; // current grid

function clampCenter() {
  const b = DEM.b, half = S.size / 2;
  const dLat = half / KM_LAT;
  S.lat = clamp(S.lat, b[1] + dLat, b[3] - dLat);
  const dLon = half / kmPerLon(S.lat);
  S.lon = clamp(S.lon, b[0] + dLon, b[2] - dLon);
}

function buildGrid() {
  clampCenter();
  const half = S.size / 2, kLon = kmPerLon(S.lat);
  const bbox = [S.lon - half / kLon, S.lat - half / KM_LAT, S.lon + half / kLon, S.lat + half / KM_LAT];
  const n = clamp(Math.round(S.size / 0.25), 80, 240), N = n + 1, cell = S.size / n;
  const elev = new Float32Array(N * N);
  const lonOf = (i) => bbox[0] + (i / n) * (bbox[2] - bbox[0]);
  const latOf = (j) => bbox[3] - (j / n) * (bbox[3] - bbox[1]);
  let missing = 0;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    let e = demAt(lonOf(i), latOf(j));
    if (Number.isNaN(e) && lonOf(i) < -123.6) e = 0; // Pacific: sea level
    if (Number.isNaN(e)) missing++;
    elev[j * N + i] = e / 1000;
  }
  // Fill no-data cells (outside Oregon) from their valid neighbours.
  for (let pass = 0; missing && pass < 2 * N; pass++) {
    missing = 0;
    const next = Float32Array.from(elev);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const k = j * N + i;
      if (!Number.isNaN(elev[k])) continue;
      let s = 0, c = 0;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ii = i + di, jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= N || jj >= N) continue;
        const v = elev[jj * N + ii];
        if (!Number.isNaN(v)) { s += v; c++; }
      }
      if (c) next[k] = s / c; else missing++;
    }
    elev.set(next);
  }
  for (let k = 0; k < elev.length; k++) if (Number.isNaN(elev[k])) elev[k] = 0;

  const ref = boxBlur(elev, N, Math.max(1, Math.round(3 / cell)));
  let maxE = -Infinity, minE = Infinity;
  for (const e of elev) { maxE = Math.max(maxE, e); minE = Math.min(minE, e); }

  // column share inside the slice (for the legend)
  const share = new Map(), step = Math.max(1, Math.ceil(n / 24));
  let tot = 0;
  for (let j = 0; j < N; j += step) for (let i = 0; i < N; i += step) {
    const c = colAt(lonOf(i), latOf(j));
    share.set(c, (share.get(c) || 0) + 1); tot++;
  }
  G = { n, N, cell, half, bbox, elev, ref, maxE, minE, lonOf, latOf, kLon,
        share: [...share.entries()].sort((a, b) => b[1] - a[1]).map(([c, k]) => ({ c, f: k / tot })) };
}

const xOf = (i) => -G.half + i * G.cell;
const zOf = (j) => -G.half + j * G.cell;
function gridSample(arr, x, z) {
  const fi = clamp((x + G.half) / G.cell, 0, G.n), fj = clamp((z + G.half) / G.cell, 0, G.n);
  const i0 = Math.min(Math.floor(fi), G.n - 1), j0 = Math.min(Math.floor(fj), G.n - 1), ti = fi - i0, tj = fj - j0, N = G.N;
  return (arr[j0 * N + i0] * (1 - ti) + arr[j0 * N + i0 + 1] * ti) * (1 - tj) +
         (arr[(j0 + 1) * N + i0] * (1 - ti) + arr[(j0 + 1) * N + i0 + 1] * ti) * tj;
}
const lonLatOf = (x, z) => [S.lon + x / G.kLon, S.lat - z / KM_LAT];

// ------------------------------------------------------------------ three.js scene
const container = document.getElementById("scene");
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.setClearColor(0x05070a);
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.05, 10000);
const controls = new TrackballControls(camera, renderer.domElement);
Object.assign(controls, { rotateSpeed: 2.6, zoomSpeed: 1.1, panSpeed: 0.7, dynamicDampingFactor: 0.14, minDistance: 2, maxDistance: 2000 });

scene.add(new THREE.AmbientLight(0xffffff, 1.1));
const sun = new THREE.DirectionalLight(0xffffff, 2.0);
sun.position.set(1, 2.2, 1.4);
scene.add(sun);
const fill = new THREE.DirectionalLight(0xbfd4ff, 0.7);
fill.position.set(-1.2, -1, -0.8);
scene.add(fill);

const cake = new THREE.Group();
scene.add(cake);

const surfMat = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
const wallMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
const lineMat = new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.4 });
const isoMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75 });
const bottomMat = new THREE.MeshLambertMaterial({ color: 0x1a1d22, side: THREE.DoubleSide });
const scaleMat = new THREE.LineBasicMaterial({ color: 0xe8ecf1, transparent: true, opacity: 0.8 });

let parts = {};

function disposeParts() {
  cake.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.isSprite) { o.material.map?.dispose(); o.material.dispose(); }
  });
  cake.clear();
  parts = {};
}

/** Perimeter edges as sample-index sequences + outward direction (for nudging lines off the wall). */
function perimeter() {
  const { n, N } = G, seq = (f, m) => Array.from({ length: m + 1 }, (_, t) => f(t));
  return [
    { idx: seq((t) => [t, 0], n), out: [0, -1] },          // north, west→east
    { idx: seq((t) => [n, t], n), out: [1, 0] },           // east, north→south
    { idx: seq((t) => [n - t, n], n), out: [0, 1] },       // south, east→west
    { idx: seq((t) => [0, n - t], n), out: [-1, 0] },      // west, south→north
  ].map((e) => ({ ...e, k: e.idx.map(([i, j]) => j * N + i), xz: e.idx.map(([i, j]) => [xOf(i), zOf(j)]) }));
}

const gapY = () => (S.explode ? S.size * 0.025 : 0);

/** y (scene units) of a boundary at depth_m below the smoothed surface, clamped into the block. */
function boundaryY(k, depth_m, isTop) {
  const e = G.elev[k];
  let y = isTop ? e : Math.min(e, G.ref[k] - depth_m / 1000);
  return clamp(y, -S.depth, e) * S.vex;
}

function buildTop() {
  const { n, N, elev } = G;
  const pos = new Float32Array(N * N * 3), uv = new Float32Array(N * N * 2);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const k = j * N + i;
    pos.set([xOf(i), elev[k] * S.vex, zOf(j)], 3 * k);
    uv.set([i / n, 1 - j / n], 2 * k);
  }
  const idx = new Uint32Array(n * n * 6);
  let p = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = j * N + i, b = a + 1, c = a + N, d = c + 1;
    idx.set([a, c, b, b, c, d], p); p += 6;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, surfMat);
  m.name = "top";
  return m;
}

function buildLithWalls(edges) {
  const pos = [], col = [], lines = [], tri = [];
  let maxBands = 0;
  const eps = S.size * 0.0015;
  for (const e of edges) {
    for (let s = 0; s < e.k.length - 1; s++) {
      const ka = e.k[s], kb = e.k[s + 1], [xa, za] = e.xz[s], [xb, zb] = e.xz[s + 1];
      const [lon, lat] = lonLatOf((xa + xb) / 2, (za + zb) / 2);
      const c = colAt(lon, lat), bands = COLS[c].bands;
      maxBands = Math.max(maxBands, bands.length);
      bands.forEach((band, bi) => {
        const off = bi * gapY();
        const at = boundaryY(ka, band.top, bi === 0) - off, ab = boundaryY(ka, band.bot, false) - off;
        const bt = boundaryY(kb, band.top, bi === 0) - off, bb = boundaryY(kb, band.bot, false) - off;
        if (at - ab < 1e-6 && bt - bb < 1e-6) return;
        pos.push(xa, at, za, xa, ab, za, xb, bb, zb, xa, at, za, xb, bb, zb, xb, bt, zb);
        const rgb = linearRGB(band.color);
        for (let v = 0; v < 6; v++) col.push(...rgb);
        tri.push({ c, bi }, { c, bi });
        if (band.unit) {
          const ox = e.out[0] * eps, oz = e.out[1] * eps;
          lines.push(xa + ox, ab, za + oz, xb + ox, bb, zb + oz);
          if (S.explode) lines.push(xa + ox, at, za + oz, xb + ox, bt, zb + oz);
        }
      });
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, wallMat);
  mesh.name = "walls";
  mesh.userData.tri = tri;
  const lg = new THREE.BufferGeometry();
  lg.setAttribute("position", new THREE.Float32BufferAttribute(lines, 3));
  return { mesh, lines: new THREE.LineSegments(lg, lineMat), maxBands };
}

function buildTempWalls(edges) {
  const pos = [], col = [], iso = [], R = 48, eps = S.size * 0.0015;
  const ISO = [50, 100, 150, 200, 250, 300];
  for (const e of edges) {
    for (let s = 0; s < e.k.length - 1; s++) {
      const ka = e.k[s], kb = e.k[s + 1], [xa, za] = e.xz[s], [xb, zb] = e.xz[s + 1];
      const [lon, lat] = lonLatOf((xa + xb) / 2, (za + zb) / 2);
      const grad = COLS[colAt(lon, lat)].gradient_c_per_km || 30;
      const col_ = (k, yKm) => tempRGB(10 + grad * Math.max(0, G.ref[k] - yKm));
      const ya = (r) => G.elev[ka] + (r / R) * (-S.depth - G.elev[ka]);
      const yb = (r) => G.elev[kb] + (r / R) * (-S.depth - G.elev[kb]);
      for (let r = 0; r < R; r++) {
        const a0 = ya(r), a1 = ya(r + 1), b0 = yb(r), b1 = yb(r + 1);
        pos.push(xa, a0 * S.vex, za, xa, a1 * S.vex, za, xb, b1 * S.vex, zb, xa, a0 * S.vex, za, xb, b1 * S.vex, zb, xb, b0 * S.vex, zb);
        col.push(...col_(ka, a0), ...col_(ka, a1), ...col_(kb, b1), ...col_(ka, a0), ...col_(kb, b1), ...col_(kb, b0));
      }
      for (const T of ISO) {
        const d = (T - 10) / grad;
        const yA = G.ref[ka] - d, yB = G.ref[kb] - d;
        if (yA > G.elev[ka] || yB > G.elev[kb] || yA < -S.depth || yB < -S.depth) continue;
        const ox = e.out[0] * eps, oz = e.out[1] * eps;
        iso.push(xa + ox, yA * S.vex, za + oz, xb + ox, yB * S.vex, zb + oz);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, wallMat);
  mesh.name = "walls";
  const lg = new THREE.BufferGeometry();
  lg.setAttribute("position", new THREE.Float32BufferAttribute(iso, 3));
  return { mesh, lines: new THREE.LineSegments(lg, isoMat) };
}

function textSprite(text, h, align = "left") {
  const c = document.createElement("canvas"), ctx = c.getContext("2d");
  const font = "500 44px -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif";
  ctx.font = font;
  c.width = Math.ceil(ctx.measureText(text).width) + 16; c.height = 60;
  ctx.font = font;
  ctx.fillStyle = "#e8ecf1"; ctx.textBaseline = "middle";
  ctx.shadowColor = "rgba(0,0,0,0.9)"; ctx.shadowBlur = 6;
  ctx.fillText(text, 8, 31);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sp.scale.set((h * c.width) / c.height, h, 1);
  sp.center.set(align === "left" ? 0 : align === "right" ? 1 : 0.5, 0.5);
  sp.renderOrder = 10;
  return sp;
}

function buildScale(bottomY) {
  const grp = new THREE.Group(), h = S.size * 0.028, off = S.size * 0.04;
  const x = G.half + off, z = G.half + off;
  const top = Math.max(0, Math.ceil(G.maxE)), step = S.depth > 6 ? 2 : 1;
  const pts = [x, top * S.vex, z, x, -S.depth * S.vex, z];
  for (let km = top; km >= -S.depth; km -= km > 0 ? 1 : step) {
    const y = km * S.vex;
    pts.push(x, y, z, x + off * 0.35, y, z);
    const s = textSprite(km === 0 ? "0 km (sea level)" : `${km > 0 ? "+" : "−"}${Math.abs(km)} km`, h, "left");
    s.position.set(x + off * 0.5, y, z);
    grp.add(s);
  }
  const lg = new THREE.BufferGeometry();
  lg.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  grp.add(new THREE.LineSegments(lg, scaleMat));
  const north = textSprite("N ↑", h * 1.4, "center");
  north.position.set(0, (G.maxE + 0.3) * S.vex + h, -G.half - off);
  grp.add(north);
  const size = textSprite(`${S.size} km × ${S.size} km`, h, "center");
  size.position.set(0, bottomY - h * 1.5, G.half + off);
  grp.add(size);
  return grp;
}

function rebuild() {
  if (!DEM) return;
  buildGrid();
  disposeParts();
  const edges = perimeter();
  parts.top = buildTop();
  const walls = S.walls === "lith" ? buildLithWalls(edges) : buildTempWalls(edges);
  parts.walls = walls.mesh;
  const bottomY = -S.depth * S.vex - (S.walls === "lith" ? (walls.maxBands - 1) * gapY() : 0);
  const bottom = new THREE.Mesh(new THREE.PlaneGeometry(S.size, S.size), bottomMat);
  bottom.rotation.x = -Math.PI / 2;
  bottom.position.y = bottomY;
  cake.add(parts.top, parts.walls, walls.lines, bottom);
  if (!S.explode) cake.add(buildScale(bottomY));
  applyDrape();
  renderLegend();
  drawOverview();
}

// ------------------------------------------------------------------ top-of-cake imagery
let satTimer = null, satKey = "";
const texCache = new Map();

function cropCanvas(src, b) {
  const c = document.createElement("canvas");
  c.width = c.height = 1024;
  const ctx = c.getContext("2d");
  const W = src.naturalWidth, H = src.naturalHeight, bb = G.bbox;
  const sx = ((bb[0] - b[0]) / (b[2] - b[0])) * W, sw = ((bb[2] - bb[0]) / (b[2] - b[0])) * W;
  const sy = ((b[3] - bb[3]) / (b[3] - b[1])) * H, sh = ((bb[3] - bb[1]) / (b[3] - b[1])) * H;
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, 1024, 1024);
  return { c, ctx, sx, sy, sw, sh };
}

function canvasTexture(c) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}

function setTopTexture(tex) {
  if (surfMat.map && surfMat.map !== tex && !texCache.has(surfMat.map.userData.key)) surfMat.map.dispose();
  surfMat.map = tex;
  surfMat.needsUpdate = true;
}

function hillshadeTexture(withHeat) {
  const { c, ctx } = cropCanvas(HS.img, HS.b);
  if (withHeat) {
    const bb = G.bbox, b = HEAT.b, W = HEAT.img.naturalWidth, H = HEAT.img.naturalHeight;
    ctx.globalAlpha = 0.7;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(HEAT.img, ((bb[0] - b[0]) / (b[2] - b[0])) * W, ((b[3] - bb[3]) / (b[3] - b[1])) * H,
      ((bb[2] - bb[0]) / (b[2] - b[0])) * W, ((bb[3] - bb[1]) / (b[3] - b[1])) * H, 0, 0, 1024, 1024);
  }
  return canvasTexture(c);
}

function applyDrape() {
  clearTimeout(satTimer);
  if (S.drape !== "satellite") return setTopTexture(hillshadeTexture(S.drape === "heat"));
  const bb = G.bbox, key = bb.map((v) => v.toFixed(4)).join(",");
  if (texCache.has(key)) return setTopTexture(texCache.get(key));
  if (key !== satKey || !surfMat.map) setTopTexture(hillshadeTexture(false)); // placeholder while loading
  satKey = key;
  satTimer = setTimeout(() => {
    const url = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?" +
      `bbox=${bb.join(",")}&bboxSR=4326&imageSR=4326&size=2048,2048&format=jpg&f=image`;
    setStatus("Loading satellite imagery…");
    new THREE.TextureLoader().setCrossOrigin("anonymous").load(url, (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
      tex.userData.key = key;
      texCache.set(key, tex);
      if (texCache.size > 12) { const [k0, t0] = texCache.entries().next().value; texCache.delete(k0); if (t0 !== surfMat.map) t0.dispose(); }
      if (satKey === key && S.drape === "satellite") setTopTexture(tex);
      setStatus("");
    }, undefined, () => setStatus("Satellite imagery unavailable (offline?). Showing hillshade."));
  }, 350);
}

// ------------------------------------------------------------------ camera views
let tween = null;
function setView(name, instant = false) {
  const midY = ((G.maxE + G.minE) / 2 - S.depth) * S.vex / 2;
  const target = new THREE.Vector3(0, midY, 0), dist = S.size * 2.9;
  const V = {
    oblique: [[0.85, 0.62, 1.0], [0, 1, 0]],
    top: [[0, 1, 0.0001], [0, 0, -1]],
    side: [[0, 0.05, 1], [0, 1, 0]],
    under: [[0.7, -0.75, 0.9], [0, 1, 0]],
  }[name];
  cake.rotation.set(0, 0, 0);
  const endPos = new THREE.Vector3(...V[0]).normalize().multiplyScalar(dist).add(target);
  const endUp = new THREE.Vector3(...V[1]);
  if (instant) {
    camera.position.copy(endPos); camera.up.copy(endUp); controls.target.copy(target); camera.lookAt(target);
    return;
  }
  tween = { t0: performance.now(), dur: 650, p0: camera.position.clone(), u0: camera.up.clone(), g0: controls.target.clone(), endPos, endUp, target };
}
function stepTween(now) {
  if (!tween) return;
  const t = clamp((now - tween.t0) / tween.dur, 0, 1), e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
  camera.position.lerpVectors(tween.p0, tween.endPos, e);
  camera.up.lerpVectors(tween.u0, tween.endUp, e).normalize();
  controls.target.lerpVectors(tween.g0, tween.target, e);
  camera.lookAt(controls.target);
  if (t >= 1) tween = null;
}

// ------------------------------------------------------------------ hover
const tip = document.getElementById("tip");
const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
const fmtM = (m) => `${Math.round(m).toLocaleString()} m`;
const unitName = (u) => (u.name && u.name !== "Unnamed" ? u.name : u.strat_name || `Unnamed ${u.lithology || "unit"}`);

function onHover(ev) {
  if (ev.buttons || !G) { tip.classList.add("hidden"); return; }
  mouse.set((ev.clientX / innerWidth) * 2 - 1, -(ev.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(mouse, camera);
  const hit = ray.intersectObjects([parts.top, parts.walls].filter(Boolean), false)[0];
  if (!hit) { tip.classList.add("hidden"); return; }
  const p = cake.worldToLocal(hit.point.clone());
  const [lon, lat] = lonLatOf(p.x, p.z);
  const c = COLS[colAt(lon, lat)];
  const ll = `<span class="m">${lat.toFixed(3)}°N, ${(-lon).toFixed(3)}°W</span>`;
  let html;
  if (hit.object.name === "top") {
    html = `<b>Ground surface</b><br>Elevation ${fmtM((p.y / S.vex) * 1000)}<br>${ll}<br><span class="m">Column: ${c.col_name}</span>`;
  } else {
    const info = hit.object.userData.tri?.[hit.faceIndex];
    const off = info ? info.bi * gapY() : 0;
    const depthM = Math.max(0, (gridSample(G.ref, p.x, p.z) - (p.y + off) / S.vex) * 1000);
    const grad = c.gradient_c_per_km || 30;
    const estT = 10 + (grad * depthM) / 1000;
    const band = info ? COLS[info.c].bands[info.bi] : COLS[colAt(lon, lat)].bands.find((b) => depthM >= b.top && depthM < b.bot);
    if (band && band.unit) {
      const u = band.unit;
      html = `<b>${unitName(u)}</b><br>${u.lithology || "–"} <span class="m">(${u.lith_type || "–"}${u.environment ? ", " + u.environment : ""})</span>` +
        `<br>Age ${u.top_age_ma}–${u.bottom_age_ma} Ma<br>Depth ${fmtM(band.top)} – ${fmtM(band.bot)}` +
        `<br>Est. temperature ${Math.round(u.est_temp_top_c)}–${Math.round(u.est_temp_bottom_c)} °C`;
    } else {
      html = `<b>Below the deepest mapped unit</b><br><span class="m">No layer data under ${fmtM(c.deepest)} in this column</span>`;
    }
    html += `<br><span class="m">At cursor: ~${fmtM(depthM)} deep, ~${Math.round(estT)} °C (${grad} °C/km)</span><br>${ll}<br><span class="m">Column: ${c.col_name}</span>`;
  }
  tip.innerHTML = html;
  tip.classList.remove("hidden");
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = `${Math.min(ev.clientX + 14, innerWidth - w - 8)}px`;
  tip.style.top = `${Math.min(ev.clientY + 14, innerHeight - h - 8)}px`;
}
renderer.domElement.addEventListener("pointermove", onHover);
renderer.domElement.addEventListener("pointerleave", () => tip.classList.add("hidden"));

// ------------------------------------------------------------------ legend
function renderLegend() {
  const el = document.getElementById("legend");
  const parts_ = [];
  if (S.walls === "temp") {
    const stops = Array.from({ length: 11 }, (_, i) => `rgb(${inferno(i / 10).join(",")})`).join(",");
    parts_.push(`<h4>Estimated temperature</h4><div class="ramp" style="background:linear-gradient(90deg,${stops})"></div>` +
      `<div class="ends"><span>${TEMP_DOMAIN[0]} °C</span><span>${TEMP_DOMAIN[1]} °C</span></div>` +
      `<p class="skip">White lines are isotherms every 50 °C (50–300 °C). T = 10 °C + gradient × depth.</p>`);
  }
  parts_.push(`<h4>Rock layers in this slice</h4>`);
  for (const { c: ci, f } of G.share) {
    const c = COLS[ci];
    parts_.push(`<div class="col">${c.col_name} · ${Math.round(f * 100)}% · ${c.gradient_c_per_km ?? "–"} °C/km</div>`);
    for (const b of c.bands) {
      if (!b.unit) {
        parts_.push(`<div class="band"><i style="background:${NODATA_COLOR};outline:1px solid #555"></i><span>No mapped units below</span><span class="d">${fmtM(b.top)}</span></div>`);
        continue;
      }
      if (b.top / 1000 > S.depth + G.maxE) continue;
      parts_.push(`<div class="band"><i style="background:${b.color}"></i><span><b>${b.unit.lithology}</b> · ${unitName(b.unit)}</span><span class="d">${fmtM(b.top)}–${fmtM(b.bot)}</span></div>`);
    }
    if (c.skipped.length) parts_.push(`<div class="skip">Not drawn (thickness unknown): ${c.skipped.map(unitName).join(", ")}</div>`);
  }
  el.innerHTML = parts_.join("");
}

// ------------------------------------------------------------------ overview picker
const ov = document.getElementById("overview"), ovx = ov.getContext("2d");
function ovSetup() {
  const b = HS.b, midLat = (b[1] + b[3]) / 2;
  ov.height = Math.round((ov.width * ((b[3] - b[1]) * KM_LAT)) / ((b[2] - b[0]) * kmPerLon(midLat)));
}
const ovXY = (lon, lat) => [((lon - HS.b[0]) / (HS.b[2] - HS.b[0])) * ov.width, ((HS.b[3] - lat) / (HS.b[3] - HS.b[1])) * ov.height];
function drawOverview() {
  ovx.clearRect(0, 0, ov.width, ov.height);
  ovx.globalAlpha = 0.9;
  ovx.drawImage(HS.img, 0, 0, ov.width, ov.height);
  ovx.globalAlpha = 1;
  const path = (rings, stroke, w) => {
    ovx.beginPath();
    for (const r of rings) r.forEach(([x, y], i) => { const [px, py] = ovXY(x, y); i ? ovx.lineTo(px, py) : ovx.moveTo(px, py); });
    ovx.strokeStyle = stroke; ovx.lineWidth = w; ovx.stroke();
  };
  path(COLPOLYS.flatMap((p) => p.rings), "rgba(255,255,255,0.18)", 1);
  path(OREGON, "rgba(255,255,255,0.7)", 1.5);
  if (!G) return;
  const [x0, y0] = ovXY(G.bbox[0], G.bbox[3]), [x1, y1] = ovXY(G.bbox[2], G.bbox[1]);
  ovx.fillStyle = "rgba(255,140,66,0.25)"; ovx.fillRect(x0, y0, x1 - x0, y1 - y0);
  ovx.strokeStyle = "#ff8c42"; ovx.lineWidth = 2; ovx.strokeRect(x0, y0, x1 - x0, y1 - y0);
}
let ovDrag = false, rebuildQueued = false;
function queueRebuild() {
  if (rebuildQueued) return;
  rebuildQueued = true;
  requestAnimationFrame(() => { rebuildQueued = false; rebuild(); });
}
function ovPick(ev) {
  const r = ov.getBoundingClientRect();
  const fx = (ev.clientX - r.left) / r.width, fy = (ev.clientY - r.top) / r.height;
  S.lon = HS.b[0] + fx * (HS.b[2] - HS.b[0]);
  S.lat = HS.b[3] - fy * (HS.b[3] - HS.b[1]);
  queueRebuild();
}
ov.addEventListener("pointerdown", (e) => { ovDrag = true; ov.setPointerCapture(e.pointerId); ovPick(e); });
ov.addEventListener("pointermove", (e) => ovDrag && ovPick(e));
ov.addEventListener("pointerup", () => { ovDrag = false; setView("oblique"); });

// ------------------------------------------------------------------ controls wiring
function bindRange(id, key, fmt, refit = false) {
  const el = document.getElementById(id), val = document.getElementById(id + "-val");
  el.value = S[key];
  val.textContent = fmt(S[key]);
  el.oninput = () => { S[key] = Number(el.value); val.textContent = fmt(S[key]); queueRebuild(); };
  if (refit) el.onchange = () => setView("oblique");
}
function wire() {
  bindRange("size", "size", (v) => `${v} km`, true);
  bindRange("depth", "depth", (v) => `${v} km`, true);
  bindRange("vex", "vex", (v) => `${v}×`, true);
  document.getElementById("drape").onchange = (e) => { S.drape = e.target.value; applyDrape(); };
  const seg = (mode) => {
    S.walls = mode;
    document.getElementById("walls-lith").classList.toggle("active", mode === "lith");
    document.getElementById("walls-temp").classList.toggle("active", mode === "temp");
    rebuild();
  };
  document.getElementById("walls-lith").onclick = () => seg("lith");
  document.getElementById("walls-temp").onclick = () => seg("temp");
  document.querySelectorAll("[data-view]").forEach((b) => (b.onclick = () => setView(b.dataset.view)));
  document.querySelectorAll("[data-preset]").forEach((b) => (b.onclick = () => {
    Object.assign(S, PRESETS[b.dataset.preset]);
    const sz = document.getElementById("size"); sz.value = S.size; document.getElementById("size-val").textContent = `${S.size} km`;
    rebuild(); setView("oblique");
  }));
  const spin = document.getElementById("spin");
  spin.onclick = () => { S.spin = !S.spin; spin.textContent = `Auto-spin: ${S.spin ? "on" : "off"}`; spin.classList.toggle("on", S.spin); };
  const ex = document.getElementById("explode");
  ex.onclick = () => {
    S.explode = !S.explode;
    ex.textContent = `Separate layers: ${S.explode ? "on" : "off"}`;
    if (S.explode && S.walls !== "lith") seg("lith"); else rebuild();
  };
  document.getElementById("panel-toggle").onclick = () => document.getElementById("panel").classList.toggle("collapsed");
  addEventListener("resize", () => {
    camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight); controls.handleResize();
  });
}

// ------------------------------------------------------------------ go
function loop(now) {
  requestAnimationFrame(loop);
  stepTween(now);
  if (!tween) controls.update();
  if (S.spin) cake.rotation.y += 0.0035;
  renderer.render(scene, camera);
}

(async () => {
  try {
    await loadAll();
    ovSetup();
    wire();
    rebuild();
    setView("oblique", true);
    controls.handleResize();
    setStatus(S.drape === "satellite" ? "Loading satellite imagery…" : "");
    requestAnimationFrame(loop);
  } catch (err) {
    console.error(err);
    setStatus("Could not load data: " + err.message + " (open this page through run.py)");
  }
})();
