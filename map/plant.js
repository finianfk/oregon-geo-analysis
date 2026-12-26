/* Geothermal plant card: an animated cross-section of the well system plus the plant's facts.
 *
 * Timeline: drill the injector and producer → stimulate the reservoir (EGS: fractures crack open;
 * hydrothermal: the naturally permeable reservoir is shown) → circulate water (blue down, red up) →
 * generate power and send it down the line to the buyer. The rock layers come from the Macrostrat
 * column under the plant; the thermometer uses the plant's reservoir temperature at well depth.
 */

const NS = "http://www.w3.org/2000/svg";
const W = 760, HSVG = 560, GROUND = 150, BOTTOM = 530;
const STEPS_EGS = ["Drill", "Fracture", "Circulate", "Power"];
const STEPS_HYD = ["Drill", "Reservoir", "Circulate", "Power"];
const T = { drill: 0, drillEnd: 5200, stim: 5400, stimEnd: 8800, circ: 9000, power: 11000 };

const el = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (t) => 1 - (1 - clamp(t, 0, 1)) ** 3;
const lerp = (a, b, t) => a + (b - a) * t;
const INFERNO = [[0, 0, 4], [87, 16, 110], [188, 55, 84], [249, 142, 9], [252, 255, 164]];
function inferno(t) {
  t = clamp(t, 0, 1);
  const x = t * (INFERNO.length - 1), i = Math.min(Math.floor(x), INFERNO.length - 2), f = x - i;
  return `rgb(${INFERNO[i].map((v, k) => Math.round(v + (INFERNO[i + 1][k] - v) * f)).join(",")})`;
}
const mix = (c1, c2, t) => `rgb(${c1.map((v, i) => Math.round(v + (c2[i] - v) * clamp(t, 0, 1))).join(",")})`;
const COLD = [47, 128, 237], HOT = [226, 59, 59];
const fmtMoney = (v) => (v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${Math.round(v / 1e3)}K` : `$${Math.round(v)}`);
const fmtDepth = (m) => (m >= 1000 ? `${(m / 1000).toFixed(m % 1000 ? 1 : 0)} km` : `${Math.round(m)} m`);

// ------------------------------------------------------------------ tax estimate
export function estimate(p, rules) {
  const e = p.estimate || {};
  const mwh = (e.mw || 0) * (e.capacity_factor || 0) * 8760, rev = mwh * (e.price_usd_mwh || 0);
  const cat = (taxable) => (e.cat_exempt || taxable <= 1e6 ? 0 : 250 + 0.0057 * (taxable - 1e6));
  const catHigh = cat(rev), catLow = cat(rev * (1 - 0.35 * 0.5)); // low: 35% subtraction of cost inputs ≈ half of receipts
  const royalty = p.federal_lease ? rev * 0.0175 * 0.5 : 0;     // 1.75% royalty (first 10 yrs), state keeps 50%
  return { mwh, rev, catLow, catHigh, royalty, low: catLow + royalty, high: catHigh + royalty, e };
}

// ------------------------------------------------------------------ modal
let modal, raf = null;
function ensureModal() {
  if (modal) return modal;
  modal = document.createElement("div");
  modal.id = "plant-modal";
  modal.className = "hidden";
  modal.innerHTML = `<div class="pm-card">
      <button class="pm-close" aria-label="Close">×</button>
      <div class="pm-anim">
        <div class="pm-steps"></div>
        <p class="pm-caption"></p>
        <div class="pm-svg"></div>
        <button class="pm-replay">↻ Replay</button>
      </div>
      <div class="pm-info"></div>
    </div>`;
  document.body.appendChild(modal);
  const close = () => { modal.classList.add("hidden"); cancelAnimationFrame(raf); };
  modal.querySelector(".pm-close").onclick = close;
  modal.addEventListener("pointerdown", (e) => e.target === modal && close());
  addEventListener("keydown", (e) => e.key === "Escape" && close());
  return modal;
}

/**
 * @param p        plant profile (config/lookups/geothermal_plants.json)
 * @param ctx      { rules, column: {col_name, bands:[{top,bot,unit,fam}]}, grid: Promise<{line, sub}> }
 */
export function openPlant(p, ctx) {
  const m = ensureModal();
  m.classList.remove("hidden");
  renderInfo(p, ctx);
  buildScene(p, ctx);
}

function renderInfo(p, ctx) {
  const est = estimate(p, ctx.rules);
  const badge = p.active ? (p.kind === "egs" ? "amber" : "green") : "gray";
  const info = m().querySelector(".pm-info");
  const depth = `${p.well_depth_approx ? "~" : ""}${fmtDepth(p.well_depth_m)}${p.well_depth_approx ? " (approx.)" : ""}`;
  const fiscal = fiscalStats(p, est, ctx);
  info.innerHTML = `
    <span class="pm-badge ${badge}">${p.status}</span>
    <h2>${p.name}</h2>
    <p class="pm-place">${p.place}</p>
    <dl>
      <dt>Operator</dt><dd><b>${p.operator}</b><span>${p.operator_note || ""}</span></dd>
      <dt>Type</dt><dd>${p.type}</dd>
      <dt>Output</dt><dd>${p.capacity_label}</dd>
      <dt>Reservoir</dt><dd>${p.reservoir_temp_label || `${p.reservoir_temp_c} °C`} at ${depth}<span>${p.reservoir}</span></dd>
      <dt>Wells</dt><dd><i class="dot cold"></i>Injector: ${p.injector}<br><i class="dot hot"></i>Producer: ${p.producer}</dd>
      <dt>Power goes to</dt><dd>${p.power_to}</dd>
      <dt>Nearest grid</dt><dd class="pm-grid">Measuring…</dd>
    </dl>
    <div class="pm-fiscal">
      <h3>Fiscal snapshot <span>estimates</span></h3>
      ${fiscal.scenario ? `<p class="pm-scenario">${fiscal.scenario}</p>` : ""}
      <ul>${fiscal.items.map((i) => `<li><span>${i.label}</span><b>${i.value}</b><p>${i.note}</p></li>`).join("")}</ul>
      <p class="fine">Estimates from the stated assumptions, not reported figures. ${ctx.rules.property_tax}</p>
    </div>
    <p class="pm-sources">Sources: ${p.sources.map((s) => `<a href="${s.url}" target="_blank" rel="noopener">${s.label}</a>`).join(" · ")}</p>`;
  ctx.grid.then((g) => {
    const d = info.querySelector(".pm-grid");
    if (!d) return;
    d.innerHTML = g.line
      ? `${g.line.kv ? `${g.line.kv} kV` : "Unknown-voltage"} line ${g.line.km < 1 ? "<1" : g.line.km.toFixed(0)} km away${g.line.owner ? ` (${titleCase(g.line.owner)})` : ""}` +
        (g.sub ? `<span>Nearest substation: ${g.sub.kv ? `${g.sub.kv} kV, ` : ""}${g.sub.km.toFixed(0)} km away</span>` : "")
      : "No line data nearby";
  });
}
/** Bulleted fiscal stats: generation, revenue, LCOE benchmark, state tax; each a headline plus a one-line summary. */
function fiscalStats(p, est, ctx) {
  const e = p.estimate || {}, running = e.mw > 0 && e.capacity_factor > 0;
  const bench = ctx.lcoe?.[p.kind === "egs" ? "egs" : "hydrothermal"];
  const usd = (v) => `$${Math.round(v)}`;
  const items = [];
  if (!running) {
    items.push({ label: "Generation", value: "≈ 0 GWh / yr", note: `${p.status}: the plant isn't generating.` });
    items.push({ label: "Revenue", value: "≈ $0 / yr", note: "No power sales." });
  } else {
    items.push({ label: "Generation", value: `≈ ${Math.round(est.mwh / 1000).toLocaleString()} GWh / yr`,
      note: `${e.mw} MW × ${Math.round(e.capacity_factor * 100)}% capacity factor × 8,760 hours.` });
    items.push({ label: e.cat_exempt ? "Value of power" : "Revenue", value: `≈ ${fmtMoney(est.rev)} / yr`,
      note: `At ~$${e.price_usd_mwh}/MWh. ${e.price_note || ""}` });
  }
  if (bench) {
    const range = bench.low === bench.high ? `~${usd(bench.low)} / MWh` : `${usd(bench.low)}–${usd(bench.high)} / MWh`;
    let cmp = "";
    if (running && e.price_usd_mwh) {
      cmp = e.price_usd_mwh > bench.high ? ` The assumed ~$${e.price_usd_mwh}/MWh price is above this range.`
        : e.price_usd_mwh < bench.low ? ` The assumed ~$${e.price_usd_mwh}/MWh price is below this cost, so the project would need cheaper drilling or a higher price.`
        : ` The assumed ~$${e.price_usd_mwh}/MWh price falls inside this range.`;
    }
    items.push({ label: "LCOE (benchmark)", value: range,
      note: `${bench.label}, not this plant's own cost.${cmp} <a href="${bench.source.url}" target="_blank" rel="noopener">${bench.source.label}</a>` });
  }
  let taxValue, taxNote;
  if (e.cat_exempt) {
    taxValue = "≈ $0 / yr";
    taxNote = "A public university isn't subject to Oregon's Corporate Activity Tax.";
  } else if (!running || est.high <= 0) {
    taxValue = "≈ $0 / yr";
    taxNote = "No operating revenue to tax.";
  } else {
    taxValue = Math.abs(est.high - est.low) < 1000 ? `≈ ${fmtMoney(est.high)} / yr` : `≈ ${fmtMoney(est.low)}–${fmtMoney(est.high)} / yr`;
    const parts = [];
    if (est.catHigh > 0) parts.push(`Corporate Activity Tax ${fmtMoney(est.catLow)}–${fmtMoney(est.catHigh)} ($250 + 0.57% above $1M, with and without the 35% cost subtraction)`);
    if (est.royalty > 0) parts.push(`the state's 50% of federal royalties, ${fmtMoney(est.royalty)} (1.75% of sales)`);
    taxNote = parts.join(" + ") + ".";
  }
  items.push({ label: "Tax to the State of Oregon", value: taxValue, note: taxNote });
  let scenario = running ? `${e.scenario}.` : "";
  if (p.kind === "egs") scenario = `Today: no power sales, so close to $0 from operations (lease rentals only). Figures below: ${e.scenario[0].toLowerCase() + e.scenario.slice(1)}.`;
  return { scenario, items };
}
const titleCase = (s) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
const m = () => modal;

// ------------------------------------------------------------------ the animated cross-section
function buildScene(p, ctx) {
  cancelAnimationFrame(raf);
  const holder = m().querySelector(".pm-svg");
  holder.innerHTML = "";
  const svg = el("svg", { viewBox: `0 0 ${W} ${HSVG}`, role: "img", "aria-label": `${p.name} well system` }, holder);
  const defs = el("defs", {}, svg);
  const hatch = el("pattern", { id: "pm-hatch", width: 8, height: 8, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" }, defs);
  el("rect", { width: 8, height: 8, fill: "#ecebe7" }, hatch);
  el("line", { x1: 0, y1: 0, x2: 0, y2: 8, stroke: "#d9d7d1", "stroke-width": 3 }, hatch);

  const egs = p.kind === "egs";
  const TD = p.well_depth_m, maxD = TD * 1.18;
  const yOf = (d) => GROUND + (d / maxD) * (BOTTOM - GROUND);
  const grad = (p.reservoir_temp_c - 10) / (TD / 1000);
  const tempAt = (d) => 10 + grad * (d / 1000);

  // sky + ground
  el("rect", { x: 0, y: 0, width: W, height: GROUND, fill: "#f7f9fb" }, svg);
  // rock layers from the column under the plant
  let lastBot = 0;
  for (const b of ctx.column?.bands || []) {
    if (b.top >= maxD) break;
    const y0 = yOf(b.top), y1 = yOf(Math.min(b.bot, maxD));
    el("rect", { x: 0, y: y0, width: W, height: Math.max(0.5, y1 - y0), fill: b.fam.color, opacity: 0.8 }, svg);
    if (y1 - y0 > 15) el("text", { x: 14, y: (y0 + y1) / 2 + 4, class: "pm-layer" }, svg).textContent = `${b.unit.lithology} · ${fmtDepth(b.top)}–${fmtDepth(b.bot)}`;
    lastBot = b.bot;
  }
  if (lastBot < maxD) {
    const y0 = yOf(lastBot);
    el("rect", { x: 0, y: y0, width: W, height: BOTTOM - y0, fill: "url(#pm-hatch)" }, svg);
    el("text", { x: 14, y: Math.min(BOTTOM - 8, y0 + 18), class: "pm-layer muted" }, svg).textContent = `below ${fmtDepth(lastBot)}: rock layers not mapped in this region`;
  }
  el("rect", { x: 0, y: BOTTOM, width: W, height: HSVG - BOTTOM, fill: "#fff" }, svg);
  el("rect", { x: 0, y: GROUND - 4, width: W, height: 4, fill: "#8a7f6c" }, svg);

  // reservoir zone
  const injX = 255, prodX = 485, resTop = yOf(TD * 0.86), resBot = yOf(TD * 1.06);
  const injBot = { x: egs ? 300 : injX, y: yOf(TD) }, prodBot = { x: egs ? 440 : prodX, y: yOf(TD) };
  const res = el("g", { opacity: 0 }, svg);
  el("rect", { x: 200, y: resTop, width: 340, height: resBot - resTop, rx: 18, fill: egs ? "rgba(120,30,40,0.28)" : "rgba(226,120,40,0.22)", stroke: egs ? "rgba(120,30,40,0.5)" : "rgba(226,120,40,0.5)", "stroke-dasharray": "4 4" }, res);
  el("text", { x: 370, y: resBot + 16, class: "pm-tag", "text-anchor": "middle" }, res).textContent = egs ? "Engineered reservoir: hot rock, fractured open" : "Hot-water reservoir in naturally permeable rock";
  if (!egs) { // pores + natural fractures
    for (let i = 0; i < 90; i++) {
      const x = 215 + ((i * 97) % 310), y = resTop + 6 + ((i * 53) % Math.max(10, resBot - resTop - 12));
      el("circle", { cx: x, cy: y, r: 1.6 + (i % 3) * 0.6, fill: "rgba(255,255,255,0.75)" }, res);
    }
  }

  // fractures (EGS): crack polylines from the injector toward the producer, drawn during stimulation
  const fracs = [];
  if (egs) {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let k = 0; k < 9; k++) {
      const y = lerp(resTop + 10, resBot - 10, k / 8);
      let x = injBot.x - 10, yy = y, d = `M${x},${yy}`;
      while (x < prodBot.x + 25) { x += 14 + rnd() * 16; yy += (rnd() - 0.5) * 14; yy = clamp(yy, resTop + 4, resBot - 4); d += ` L${x.toFixed(1)},${yy.toFixed(1)}`; }
      const path = el("path", { d, fill: "none", stroke: "#2b1d1d", "stroke-width": k % 3 ? 1.1 : 1.8, "stroke-linecap": "round", opacity: 0.85 }, svg);
      const len = path.getTotalLength();
      path.style.strokeDasharray = len; path.style.strokeDashoffset = len;
      fracs.push({ path, len, delay: k * 180 });
    }
  }
  const pulses = el("g", {}, svg);

  // wells (drawn as they're drilled)
  const wellPath = (x0, b) => egs ? `M${x0},${GROUND} L${x0},${yOf(TD * 0.62)} Q${x0},${yOf(TD * 0.82)} ${b.x},${b.y}` : `M${x0},${GROUND} L${b.x},${b.y}`;
  const mkWell = (d, color) => {
    el("path", { d, fill: "none", stroke: "#3a3a3a", "stroke-width": 7, opacity: 0.15 }, svg);
    const w = el("path", { d, fill: "none", stroke: color, "stroke-width": 4.5, "stroke-linecap": "round" }, svg);
    const len = w.getTotalLength();
    w.style.strokeDasharray = len; w.style.strokeDashoffset = len;
    return { w, len };
  };
  const inj = mkWell(wellPath(injX, injBot), "#2f80ed"), prod = mkWell(wellPath(prodX, prodBot), "#e23b3b");
  const lbl = (x, text, color) => { const t = el("text", { x, y: GROUND + 16, class: "pm-tag", fill: color, "text-anchor": "middle" }, svg); t.textContent = text; return t; };
  lbl(injX - 46, "Injector", "#2f80ed"); lbl(prodX + 50, "Producer", "#e23b3b");

  // surface: plant, pipes, transmission
  const plant = el("g", {}, svg);
  el("path", { d: `M${prodX},${GROUND} L${prodX},${GROUND - 22} L420,${GROUND - 22}`, fill: "none", stroke: "#e23b3b", "stroke-width": 4 }, plant);
  el("path", { d: `M320,${GROUND - 22} L${injX},${GROUND - 22} L${injX},${GROUND}`, fill: "none", stroke: "#2f80ed", "stroke-width": 4 }, plant);
  el("rect", { x: 320, y: GROUND - 62, width: 100, height: 62, rx: 4, fill: "#fff", stroke: "#5b5b5b", "stroke-width": 1.5 }, plant);
  el("text", { x: 370, y: GROUND - 8, class: "pm-tag", "text-anchor": "middle" }, plant).textContent = egs ? "Pilot plant" : "Binary plant";
  const fans = [];
  for (let i = 0; i < 3; i++) {
    const g = el("g", { transform: `translate(${338 + i * 32},${GROUND - 70})` }, plant);
    el("circle", { r: 11, fill: "#f2f2f2", stroke: "#5b5b5b" }, g);
    const blades = el("g", {}, g);
    for (let b = 0; b < 3; b++) el("rect", { x: -1.5, y: -10, width: 3, height: 10, rx: 1.5, fill: "#5b5b5b", transform: `rotate(${b * 120})` }, blades);
    fans.push(blades);
  }
  const turbine = el("g", { transform: `translate(370,${GROUND - 36})` }, plant);
  const tb = el("g", {}, turbine);
  el("circle", { r: 12, fill: "none", stroke: "#888" }, turbine);
  for (let b = 0; b < 6; b++) el("path", { d: "M0,0 L3,-11 L-3,-11 Z", fill: "#c0392b", transform: `rotate(${b * 60})` }, tb);
  // transmission tower + line to the buyer
  const tx = 640;
  el("path", { d: `M${tx - 14},${GROUND} L${tx},${GROUND - 95} L${tx + 14},${GROUND} M${tx - 10},${GROUND - 30} L${tx + 10},${GROUND - 30} M${tx - 6},${GROUND - 60} L${tx + 6},${GROUND - 60} M${tx - 22},${GROUND - 85} L${tx + 22},${GROUND - 85}`, fill: "none", stroke: "#5b5b5b", "stroke-width": 1.6 }, svg);
  const lineD = `M420,${GROUND - 50} C520,${GROUND - 50} 560,${GROUND - 85} ${tx - 22},${GROUND - 85} L${tx + 22},${GROUND - 85} C690,${GROUND - 85} 720,${GROUND - 120} ${W},${GROUND - 120}`;
  const pline = el("path", { d: lineD, fill: "none", stroke: "#9a9a9a", "stroke-width": 1.5 }, svg);
  const plineLen = pline.getTotalLength();
  const dest = el("text", { x: W - 10, y: GROUND - 128, class: "pm-dest", "text-anchor": "end", opacity: 0 }, svg);
  dest.textContent = p.power_dest && p.power_dest !== "–" ? `→ ${p.power_dest}` : "";
  const mwText = el("text", { x: 370, y: GROUND - 92, class: "pm-mw", "text-anchor": "middle", opacity: 0 }, svg);
  mwText.textContent = p.capacity_mw ? `${p.capacity_mw} MW` : egs ? "~15 MW pilot" : "";
  const sparks = Array.from({ length: 10 }, () => el("circle", { r: 3, fill: "#f4b400", opacity: 0 }, svg));

  // drilling rig
  const rig = el("g", { opacity: 0 }, svg);
  el("path", { d: "M-22,0 L0,-100 L22,0 M-16,-25 L16,-25 M-11,-50 L11,-50 M-6,-75 L6,-75 M-16,-25 L11,-50 M16,-25 L-11,-50 M-11,-50 L6,-75 M11,-50 L-6,-75", fill: "none", stroke: "#444", "stroke-width": 1.8 }, rig);
  el("rect", { x: -30, y: -4, width: 60, height: 6, fill: "#444" }, rig);
  const bit = el("g", {}, svg);
  el("circle", { r: 4, fill: "#222" }, bit);
  const depthText = el("text", { class: "pm-tag", x: 10, y: 4 }, bit);

  // thermometer (right edge)
  const thX = 724;
  const tg = el("linearGradient", { id: "pm-temp", x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
  for (let i = 0; i <= 10; i++) el("stop", { offset: i / 10, "stop-color": inferno(0.12 + 0.85 * (tempAt((i / 10) * maxD) - 10) / 330) }, tg);
  el("rect", { x: thX - 5, y: GROUND, width: 10, height: BOTTOM - GROUND, rx: 5, fill: "url(#pm-temp)", stroke: "#fff", "stroke-width": 2 }, svg);
  el("circle", { cx: thX, cy: BOTTOM + 7, r: 9, fill: inferno(0.12 + 0.85 * (tempAt(maxD) - 10) / 330), stroke: "#fff", "stroke-width": 2 }, svg);
  for (const f of [0, 0.25, 0.5, 0.75, 1]) {
    const d = TD * f, y = yOf(d);
    el("line", { x1: thX - 12, x2: thX - 7, y1: y, y2: y, stroke: "#555" }, svg);
    el("text", { x: thX - 15, y: y + 4, class: "pm-tick", "text-anchor": "end" }, svg).textContent = `${Math.round(tempAt(d))} °C · ${fmtDepth(d)}`;
  }

  // circulation loop + particles
  const injLen = inj.w.getTotalLength();
  const loopD = `${wellPath(injX, injBot)} L${prodBot.x},${prodBot.y}` +
    (egs ? ` Q${prodX},${yOf(TD * 0.82)} ${prodX},${yOf(TD * 0.62)} L${prodX},${GROUND - 22}` : ` L${prodX},${GROUND - 22}`) +
    ` L420,${GROUND - 22} L320,${GROUND - 22} L${injX},${GROUND - 22} Z`;
  const loop = el("path", { d: loopD, fill: "none", stroke: "none" }, svg);
  const loopLen = loop.getTotalLength();
  const resEnd = injLen + Math.hypot(prodBot.x - injBot.x, prodBot.y - injBot.y);
  const upEnd = resEnd + (egs ? prod.w.getTotalLength() : prodBot.y - GROUND) + 22;
  const parts = Array.from({ length: 46 }, (_, i) => ({ c: el("circle", { r: 3.4, opacity: 0, stroke: "#fff", "stroke-width": 0.8 }, svg), off: i / 46 }));

  const steps = egs ? STEPS_EGS : STEPS_HYD;
  const stepsEl = m().querySelector(".pm-steps"), caption = m().querySelector(".pm-caption");
  stepsEl.innerHTML = steps.map((s, i) => `<span data-i="${i}">${i + 1}. ${s}</span>`).join("");
  const CAP = egs ? [
    `Drilling two wells ~${fmtDepth(TD)} down into rock at ~${p.reservoir_temp_c} °C.`,
    "Hot rock here is too tight for water to flow, so cold water is pumped down at high pressure to crack it open (hydraulic stimulation).",
    "Cold water goes down the injector, picks up heat in the fractures, and comes back up the producer hot.",
    `The heat drives a turbine at the surface; electricity goes out on the grid. ${p.power_to}`,
  ] : [
    `Drilling production and injection wells ~${fmtDepth(TD)} into the hot-water reservoir.`,
    "Hot water already moves through pores and natural fractures here, so no fracturing is needed.",
    "Hot brine comes up the producer; after the plant takes its heat, the cooled water goes back down the injector.",
    `In the binary plant the brine boils a second fluid that spins the turbine. ${p.power_to}`,
  ];

  const t0 = performance.now();
  let lastStep = -1;
  const frame = (now) => {
    raf = requestAnimationFrame(frame);
    const t = now - t0;
    const step = t < T.drillEnd ? 0 : t < T.stimEnd ? 1 : t < T.power ? 2 : 3;
    if (step !== lastStep) {
      lastStep = step;
      stepsEl.querySelectorAll("span").forEach((s, i) => s.classList.toggle("on", i <= step));
      caption.textContent = !p.active && step === 3 ? `${p.status}: the plant isn't generating now.` : CAP[step];
    }
    // 1) drilling: injector, then producer
    const half = (T.drillEnd - T.drill) / 2;
    const fi = ease((t - T.drill) / (half - 200)), fp = ease((t - T.drill - half) / (half - 200));
    inj.w.style.strokeDashoffset = inj.len * (1 - fi);
    prod.w.style.strokeDashoffset = prod.len * (1 - fp);
    const drillingInj = t < half, drilling = t < T.drillEnd;
    rig.setAttribute("opacity", drilling ? 1 : Math.max(0, 1 - (t - T.drillEnd) / 400));
    rig.setAttribute("transform", `translate(${drillingInj ? injX : prodX},${GROUND})`);
    const cur = drillingInj ? inj : prod, f = drillingInj ? fi : fp;
    const pt = cur.w.getPointAtLength(cur.len * f);
    bit.setAttribute("transform", `translate(${pt.x},${pt.y})`);
    bit.setAttribute("opacity", drilling ? 1 : 0);
    depthText.textContent = fmtDepth(TD * f);
    // 2) reservoir / fracturing
    res.setAttribute("opacity", clamp((t - T.stim) / 600, 0, 1));
    for (const fr of fracs) fr.path.style.strokeDashoffset = fr.len * (1 - ease((t - T.stim - fr.delay) / 1800));
    pulses.innerHTML = "";
    if (egs && t > T.stim && t < T.stimEnd + 600) {
      for (let k = 0; k < 3; k++) {
        const ph = ((t - T.stim) / 900 + k / 3) % 1;
        el("circle", { cx: injBot.x, cy: injBot.y, r: 6 + ph * 60, fill: "none", stroke: "#2f80ed", "stroke-width": 2, opacity: (1 - ph) * 0.6 }, pulses);
      }
    }
    // 3) circulation
    const flowOn = t > T.circ && (p.active || t < T.power);
    const speed = 0.00007;
    for (const q of parts) {
      if (!flowOn) { q.c.setAttribute("opacity", 0); continue; }
      const s = (((t - T.circ) * speed + q.off) % 1) * loopLen;
      const P = loop.getPointAtLength(s);
      let heat;
      if (s < injLen) heat = 0.15 * (s / injLen);
      else if (s < resEnd) heat = 0.15 + 0.85 * ((s - injLen) / (resEnd - injLen));
      else if (s < upEnd) heat = 1;
      else heat = 1 - (s - upEnd) / (loopLen - upEnd);
      q.c.setAttribute("cx", P.x); q.c.setAttribute("cy", P.y);
      q.c.setAttribute("fill", mix(COLD, HOT, heat));
      q.c.setAttribute("opacity", clamp((t - T.circ) / 500, 0, 1));
    }
    // 4) power
    const powerOn = p.active && t > T.power;
    const spin = powerOn ? (t - T.power) * 0.4 : 0;
    fans.forEach((g) => g.setAttribute("transform", `rotate(${spin})`));
    tb.setAttribute("transform", `rotate(${spin * 1.6})`);
    mwText.setAttribute("opacity", powerOn ? clamp((t - T.power) / 500, 0, 1) : 0);
    dest.setAttribute("opacity", powerOn ? clamp((t - T.power - 300) / 500, 0, 1) : 0);
    pline.setAttribute("stroke", powerOn ? "#f4b400" : "#9a9a9a");
    sparks.forEach((sp, i) => {
      if (!powerOn) return sp.setAttribute("opacity", 0);
      const P = pline.getPointAtLength((((t - T.power) * 0.00035 + i / sparks.length) % 1) * plineLen);
      sp.setAttribute("cx", P.x); sp.setAttribute("cy", P.y); sp.setAttribute("opacity", 0.9);
    });
  };
  raf = requestAnimationFrame(frame);
  m().querySelector(".pm-replay").onclick = () => buildScene(p, ctx);
}
