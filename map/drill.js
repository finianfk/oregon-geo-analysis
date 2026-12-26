/* Drilling-project card: an animated cross-section for a project that is drilling but not producing yet,
 * driven by a curated profile (config/lookups/geothermal_pipeline.json → drill_profile).
 *
 * Built for Quaise's Project Obsidian: (1) a conventional rig drills the confirmation well, which is where
 * the project is today → (2) millimeter-wave drilling: a surface gyrotron beams energy down a waveguide and
 * vaporizes the rock below → (3) water circulates through superhot rock → (4) power to the buyer.
 * The step that is happening now is marked "Now"; later steps are marked as planned.
 */

const NS = "http://www.w3.org/2000/svg";
const W = 760, H = 560, GROUND = 150, BOTTOM = 528, MAXD = 7000;
const T = { drill: 0, drillEnd: 5600, mmw: 5900, mmwEnd: 11400, loop: 11700, power: 14600 };
const el = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (t) => 1 - (1 - clamp(t, 0, 1)) ** 3;
const lerp = (a, b, t) => a + (b - a) * t;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const fmtDepth = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);
const yOf = (d) => GROUND + (d / MAXD) * (BOTTOM - GROUND);
const mix = (a, b, t) => `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * clamp(t, 0, 1))).join(",")})`;
const COLD = [47, 128, 237], HOT = [226, 59, 59];

let modal, raf = null;
function ensureModal() {
  if (modal) return modal;
  modal = document.createElement("div");
  modal.id = "drill-modal";
  modal.className = "hidden";
  modal.innerHTML = `<div class="pm-card">
      <button class="pm-close" aria-label="Close">×</button>
      <div class="pm-anim">
        <div class="pm-steps dm-steps"></div>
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
 * @param d    drill profile
 * @param ctx  { project: {acres, lease_number, expires}, column: {bands}, temp: {t3, t5} | null, asOf }
 */
export function openDrill(d, ctx) {
  const m = ensureModal();
  m.classList.remove("hidden");
  renderInfo(d, ctx);
  buildScene(d, ctx);
}

function renderInfo(d, ctx) {
  const info = modal.querySelector(".pm-info"), p = ctx.project || {};
  const tl = d.timeline.map((e) => `<li class="${e.state}"><span>${esc(e.when)}</span>${esc(e.text)}</li>`).join("");
  const facts = [["Developer", d.developer], ["Lease", p.lease_number && `${p.lease_number} · ${Math.round(p.acres).toLocaleString()} acres${p.expires ? ` · expires ${p.expires.slice(0, 4)}` : ""}`],
    ...d.facts, ctx.temp && ["Heat at depth", `~${Math.round(ctx.temp.t3)} °C at 3 km · ~${Math.round(ctx.temp.t5)} °C at 5 km <span>Stanford Thermal Earth Model, at this lease</span>`]]
    .filter((f) => f && f[1]);
  info.innerHTML = `
    <span class="pm-badge teal">${esc(d.badge)}</span>
    <h2>${esc(d.title)} <span class="dm-dev">${esc(d.developer)}</span></h2>
    <p class="pm-place">${esc(d.place)}</p>
    <h3 class="dm-h">Where it stands</h3>
    <ul class="dm-tl">${tl}</ul>
    <div class="dm-tech">
      <h3>${esc(d.tech.title)}</h3>
      <ul>${d.tech.points.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
      <p class="dm-rec">${esc(d.tech.record)}</p>
    </div>
    <dl>${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${k === "Heat at depth" ? v : esc(v)}</dd>`).join("")}</dl>
    <p class="pm-sources">Status as of ${esc(ctx.asOf || "")}. Targets are the company's, not guarantees. Sources: ${d.sources.map((s) => `<a href="${s.url}" target="_blank" rel="noopener">${esc(s.title)}</a>`).join(" · ")}</p>`;
}

function buildScene(d, ctx) {
  cancelAnimationFrame(raf);
  const holder = modal.querySelector(".pm-svg");
  holder.innerHTML = "";
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `${d.title}: conventional and millimeter-wave drilling` }, holder);
  const defs = el("defs", {}, svg);
  const CD = d.conventional_depth_m, yC = yOf(CD), yEnd = yOf(6500);

  // sky, rock column (to the conventional depth), superhot zone below
  el("rect", { x: 0, y: 0, width: W, height: GROUND, fill: "#f7f9fb" }, svg);
  let last = 0;
  for (const b of ctx.column?.bands || []) {
    if (b.top >= CD) break;
    const y0 = yOf(b.top), y1 = yOf(Math.min(b.bot, CD));
    el("rect", { x: 0, y: y0, width: W, height: Math.max(0.5, y1 - y0), fill: b.fam.color, opacity: 0.8 }, svg);
    if (y1 - y0 > 15) el("text", { x: 14, y: (y0 + y1) / 2 + 4, class: "pm-layer" }, svg).textContent = `${b.unit.lithology} · ${fmtDepth(b.top)}–${fmtDepth(b.bot)}`;
    last = Math.min(b.bot, CD);
  }
  if (last < CD) el("rect", { x: 0, y: yOf(last), width: W, height: yC - yOf(last), fill: "#d9d2c6" }, svg);
  const hotG = el("linearGradient", { id: "dm-hot", x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
  el("stop", { offset: 0, "stop-color": "#c9a27e" }, hotG);
  el("stop", { offset: 0.5, "stop-color": "#d9683a" }, hotG);
  el("stop", { offset: 1, "stop-color": "#a8231c" }, hotG);
  el("rect", { x: 0, y: yC, width: W, height: BOTTOM - yC, fill: "url(#dm-hot)", opacity: 0.85 }, svg);
  el("text", { x: 14, y: yC + 20, class: "pm-layer" }, svg).textContent = `Hot basement rock below ~${fmtDepth(CD)}`;
  el("text", { x: 14, y: yC + 38, class: "pm-layer" }, svg).textContent = `Target: ${d.target_temp_label} (exact depth not published)`;
  el("rect", { x: 0, y: BOTTOM, width: W, height: H - BOTTOM, fill: "#fff" }, svg);
  el("rect", { x: 0, y: GROUND - 4, width: W, height: 4, fill: "#8a7f6c" }, svg);
  // "today" line at the conventional target depth
  el("line", { x1: 0, x2: W - 70, y1: yC, y2: yC, stroke: "#1d1f23", "stroke-width": 1, "stroke-dasharray": "5 4", opacity: 0.6 }, svg);
  el("text", { x: 470, y: yC - 6, class: "pm-tag" }, svg).textContent = `Conventional well target: ${d.conventional_depth_label}`;

  // thermometer: Stanford model at 3 and 5 km, if available
  const thX = 724;
  el("rect", { x: thX - 5, y: GROUND, width: 10, height: BOTTOM - GROUND, rx: 5, fill: "url(#dm-therm)", stroke: "#fff", "stroke-width": 2 }, svg);
  const th = el("linearGradient", { id: "dm-therm", x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
  [["0", "#2b1a4a"], ["0.45", "#8e2c6a"], ["0.75", "#e0592c"], ["1", "#f7d24a"]].forEach(([o, c]) => el("stop", { offset: o, "stop-color": c }, th));
  const ticks = [[0, "~10 °C"]];
  if (ctx.temp) ticks.push([3000, `~${Math.round(ctx.temp.t3)} °C`], [5000, `~${Math.round(ctx.temp.t5)} °C`]);
  for (const [dd, lab] of ticks) {
    const y = yOf(dd);
    el("line", { x1: thX - 12, x2: thX - 7, y1: y, y2: y, stroke: "#555" }, svg);
    el("text", { x: thX - 15, y: y + 4, class: "pm-tick", "text-anchor": "end" }, svg).textContent = `${lab} · ${fmtDepth(dd)}`;
  }

  // wells: the confirmation well (conventional, then millimeter-wave below it) and a later producer
  const wx = 300, px2 = 470;
  const mkPath = (dAttr, color, w) => {
    const pth = el("path", { d: dAttr, fill: "none", stroke: color, "stroke-width": w, "stroke-linecap": "round" }, svg);
    const len = pth.getTotalLength();
    pth.style.strokeDasharray = len; pth.style.strokeDashoffset = len;
    return { pth, len };
  };
  el("path", { d: `M${wx},${GROUND} L${wx},${yC}`, stroke: "#3a3a3a", "stroke-width": 8, opacity: 0.12, fill: "none" }, svg);
  const conv = mkPath(`M${wx},${GROUND} L${wx},${yC}`, "#555b63", 5);
  // millimeter-wave section: glassy (vitrified) wall drawn as a pale double line
  const mmwWall = mkPath(`M${wx},${yC} L${wx},${yEnd}`, "#e8f3f6", 9);
  const mmwCore = mkPath(`M${wx},${yC} L${wx},${yEnd}`, "#2a2d33", 4);
  const prod = mkPath(`M${px2},${GROUND} L${px2},${yC} L${px2},${yEnd}`, "#e23b3b", 4.5);
  const loopZone = el("rect", { x: wx - 20, y: yEnd - 60, width: px2 - wx + 40, height: 90, rx: 16, fill: "rgba(255,210,120,0.28)", stroke: "rgba(255,240,200,0.8)", "stroke-dasharray": "4 4", opacity: 0 }, svg);
  const loopTag = el("text", { x: (wx + px2) / 2, y: yEnd - 68, class: "pm-tag dm-light", "text-anchor": "middle", opacity: 0 }, svg);
  loopTag.textContent = "Supercritical water (> 374 °C) picks up heat";

  // surface: conventional rig (yellow: drilling, not producing)
  const rig = el("g", { transform: `translate(${wx},${GROUND})` }, svg);
  el("path", { d: "M-22,0 L0,-100 L22,0 M-16,-25 L16,-25 M-11,-50 L11,-50 M-6,-75 L6,-75 M-16,-25 L11,-50 M16,-25 L-11,-50 M-11,-50 L6,-75 M11,-50 L-6,-75", fill: "none", stroke: "#19a7b9", "stroke-width": 2.2 }, rig);
  el("rect", { x: -30, y: -4, width: 60, height: 6, fill: "#444" }, rig);
  el("text", { x: 0, y: -108, class: "pm-tag", "text-anchor": "middle" }, rig).textContent = "Conventional rig";
  const bit = el("g", {}, svg);
  el("circle", { r: 4.5, fill: "#222" }, bit);
  const depthText = el("text", { class: "pm-tag", x: 10, y: 4 }, bit);

  // surface: gyrotron + waveguide (phase 2)
  const gyro = el("g", { opacity: 0 }, svg);
  el("rect", { x: wx - 92, y: GROUND - 46, width: 64, height: 42, rx: 5, fill: "#fff", stroke: "#5b5b5b", "stroke-width": 1.5 }, gyro);
  el("circle", { cx: wx - 60, cy: GROUND - 25, r: 11, fill: "none", stroke: "#c2185b", "stroke-width": 2 }, gyro);
  el("text", { x: wx - 60, y: GROUND - 52, class: "pm-tag", "text-anchor": "middle" }, gyro).textContent = "Gyrotron";
  el("path", { d: `M${wx - 28},${GROUND - 25} L${wx},${GROUND - 25} L${wx},${GROUND}`, fill: "none", stroke: "#8a8f96", "stroke-width": 5 }, gyro);
  el("text", { x: wx + 10, y: GROUND - 30, class: "pm-tag" }, gyro).textContent = "Waveguide";
  const beam = el("path", { d: `M${wx},${GROUND} L${wx},${yC}`, fill: "none", stroke: "#ff4fa0", "stroke-width": 2.4, "stroke-dasharray": "3 9", opacity: 0 }, svg);
  const glow = el("circle", { cx: wx, cy: yC, r: 0, fill: "#fff2a8", opacity: 0 }, svg);
  const glowHalo = el("circle", { cx: wx, cy: yC, r: 0, fill: "none", stroke: "#ffb347", "stroke-width": 3, opacity: 0 }, svg);
  const vapor = Array.from({ length: 22 }, (_, i) => ({ c: el("circle", { r: 2.4, fill: "#d8d8d8", opacity: 0 }, svg), off: i / 22 }));
  const mmwTag = el("text", { x: wx + 18, y: yC + 60, class: "pm-tag dm-light", opacity: 0 }, svg);
  mmwTag.textContent = "Beam melts and vaporizes rock; gas carries it up";

  // surface: plant + line to the buyer (phase 4)
  const plant = el("g", { opacity: 0 }, svg);
  el("path", { d: `M${px2},${GROUND} L${px2},${GROUND - 22} L${px2 + 24},${GROUND - 22}`, fill: "none", stroke: "#e23b3b", "stroke-width": 4 }, plant);
  el("rect", { x: px2 + 24, y: GROUND - 62, width: 92, height: 62, rx: 4, fill: "#fff", stroke: "#5b5b5b", "stroke-width": 1.5 }, plant);
  el("text", { x: px2 + 70, y: GROUND - 8, class: "pm-tag", "text-anchor": "middle" }, plant).textContent = "Power plant";
  const turb = el("g", { transform: `translate(${px2 + 70},${GROUND - 36})` }, plant);
  const tb = el("g", {}, turb);
  for (let b = 0; b < 6; b++) el("path", { d: "M0,0 L3,-11 L-3,-11 Z", fill: "#c0392b", transform: `rotate(${b * 60})` }, tb);
  const tx = 655;
  el("path", { d: `M${tx - 14},${GROUND} L${tx},${GROUND - 95} L${tx + 14},${GROUND} M${tx - 10},${GROUND - 30} L${tx + 10},${GROUND - 30} M${tx - 22},${GROUND - 85} L${tx + 22},${GROUND - 85}`, fill: "none", stroke: "#5b5b5b", "stroke-width": 1.6 }, plant);
  const pline = el("path", { d: `M${px2 + 116},${GROUND - 50} C615,${GROUND - 50} 620,${GROUND - 85} ${tx - 22},${GROUND - 85} L${tx + 22},${GROUND - 85} C700,${GROUND - 85} 725,${GROUND - 120} ${W},${GROUND - 120}`, fill: "none", stroke: "#f4b400", "stroke-width": 1.5 }, plant);
  const plen = pline.getTotalLength();
  el("text", { x: W - 10, y: GROUND - 128, class: "pm-dest", "text-anchor": "end" }, plant).textContent = "→ Google · 50 MW (target 2030)";
  const sparks = Array.from({ length: 8 }, () => el("circle", { r: 3, fill: "#f4b400", opacity: 0 }, plant));

  // circulation particles (phase 3): down the first well, across the hot zone, up the producer
  const loop = el("path", { d: `M${wx},${GROUND} L${wx},${yEnd} L${px2},${yEnd} L${px2},${GROUND}`, fill: "none", stroke: "none" }, svg);
  const loopLen = loop.getTotalLength(), downLen = yEnd - GROUND, crossLen = px2 - wx;
  const parts = Array.from({ length: 34 }, (_, i) => ({ c: el("circle", { r: 3.3, stroke: "#fff", "stroke-width": 0.8, opacity: 0 }, svg), off: i / 34 }));

  // step chips: the step happening now is marked; later ones read as planned
  const stepsEl = modal.querySelector(".pm-steps"), caption = modal.querySelector(".pm-caption");
  stepsEl.innerHTML = d.steps.map((s, i) => `<span data-i="${i}" class="${i === d.phase_now ? "now" : i > d.phase_now ? "plan" : ""}">${i + 1}. ${esc(s.label)}<small>${esc(s.when)}</small></span>`).join("");

  const t0 = performance.now();
  let lastStep = -1;
  const frame = (now) => {
    raf = requestAnimationFrame(frame);
    const t = now - t0;
    const step = t < T.drillEnd ? 0 : t < T.mmwEnd ? 1 : t < T.power ? 2 : 3;
    if (step !== lastStep) {
      lastStep = step;
      stepsEl.querySelectorAll("span").forEach((s, i) => s.classList.toggle("on", i === step));
      caption.innerHTML = `<b>${step === d.phase_now ? "Now" : esc(d.steps[step].when)}:</b> ${esc(d.steps[step].caption)}`;
    }
    // 1) conventional drilling to the confirmation depth
    const f1 = ease((t - T.drill) / (T.drillEnd - 400));
    conv.pth.style.strokeDashoffset = conv.len * (1 - f1);
    rig.setAttribute("opacity", t < T.mmw ? 1 : Math.max(0.25, 1 - (t - T.mmw) / 500));
    // 2) millimeter-wave drilling below it
    const f2 = ease((t - T.mmw - 600) / (T.mmwEnd - T.mmw - 900));
    mmwWall.pth.style.strokeDashoffset = mmwWall.len * (1 - f2);
    mmwCore.pth.style.strokeDashoffset = mmwCore.len * (1 - f2);
    const inMMW = t > T.mmw && t < T.mmwEnd;
    gyro.setAttribute("opacity", clamp((t - T.mmw) / 500, 0, 1));
    const bitY = t < T.mmw ? lerp(GROUND, yC, f1) : lerp(yC, yEnd, f2);
    bit.setAttribute("transform", `translate(${wx},${bitY})`);
    bit.setAttribute("opacity", t < T.drillEnd ? 1 : 0);
    depthText.textContent = fmtDepth(CD * f1);
    beam.setAttribute("d", `M${wx},${GROUND} L${wx},${bitY}`);
    beam.setAttribute("opacity", inMMW ? 0.95 : 0);
    beam.style.strokeDashoffset = -t * 0.12;
    const pulse = 0.5 + 0.5 * Math.sin(t * 0.012);
    glow.setAttribute("cy", bitY); glowHalo.setAttribute("cy", bitY);
    glow.setAttribute("r", inMMW ? 6 + pulse * 3 : 0); glow.setAttribute("opacity", inMMW ? 0.95 : 0);
    glowHalo.setAttribute("r", inMMW ? 12 + pulse * 8 : 0); glowHalo.setAttribute("opacity", inMMW ? 0.7 * (1 - pulse * 0.5) : 0);
    mmwTag.setAttribute("opacity", inMMW ? 1 : 0); mmwTag.setAttribute("y", Math.min(BOTTOM - 30, bitY + 4));
    for (const v of vapor) { // vapor and ash rising up the hole
      if (!inMMW) { v.c.setAttribute("opacity", 0); continue; }
      const k = ((t * 0.0006 + v.off) % 1);
      v.c.setAttribute("cx", wx + Math.sin((k + v.off) * 30) * 2.5);
      v.c.setAttribute("cy", lerp(bitY, GROUND, k));
      v.c.setAttribute("opacity", 0.8 * (1 - k));
    }
    // 3) superhot loop: producer drilled, water circulates
    const f3 = ease((t - T.loop) / 1600);
    prod.pth.style.strokeDashoffset = prod.len * (1 - f3);
    loopZone.setAttribute("opacity", clamp((t - T.loop) / 600, 0, 1));
    loopTag.setAttribute("opacity", clamp((t - T.loop) / 600, 0, 1));
    const flowOn = t > T.loop + 1400;
    for (const q of parts) {
      if (!flowOn) { q.c.setAttribute("opacity", 0); continue; }
      const s = (((t - T.loop) * 0.00006 + q.off) % 1) * loopLen, P = loop.getPointAtLength(s);
      const heat = s < downLen ? 0.1 * (s / downLen) : s < downLen + crossLen ? 0.1 + 0.9 * ((s - downLen) / crossLen) : 1;
      q.c.setAttribute("cx", P.x); q.c.setAttribute("cy", P.y);
      q.c.setAttribute("fill", mix(COLD, HOT, heat));
      q.c.setAttribute("opacity", clamp((t - T.loop - 1400) / 500, 0, 1));
    }
    // 4) power
    const powerOn = t > T.power;
    plant.setAttribute("opacity", clamp((t - T.power) / 500, 0, 1));
    tb.setAttribute("transform", `rotate(${powerOn ? (t - T.power) * 0.6 : 0})`);
    sparks.forEach((sp, i) => {
      if (!powerOn) return sp.setAttribute("opacity", 0);
      const P = pline.getPointAtLength((((t - T.power) * 0.00035 + i / sparks.length) % 1) * plen);
      sp.setAttribute("cx", P.x); sp.setAttribute("cy", P.y); sp.setAttribute("opacity", 0.9);
    });
  };
  raf = requestAnimationFrame(frame);
  modal.querySelector(".pm-replay").onclick = () => buildScene(d, ctx);
}
