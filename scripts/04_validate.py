"""Step 4: sanity-check the web bundle and draw a 2D preview of every layer group.

Checks every manifest entry exists, sits inside Oregon's bounds, and reports counts plus a
few key attribute ranges. Writes data/web/preview_layers.png (one panel per layer group).

Usage:
    .venv/bin/python scripts/04_validate.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import geopandas as gpd
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.common import OR_BBOX, WEB  # noqa: E402

CHECK_FIELDS = {
    "transmission_lines": "voltage_kv", "hot_springs": "temp_c", "geothermal_wells": "gradient_c_per_km",
    "heat_gradient_points": "gradient_c_per_km", "earthquakes": "mag", "population_centers": "pop_2024",
    "substations": "max_volt_kv",
}


def main():
    m = json.loads((WEB / "layers.json").read_text())
    w, s, e, n = OR_BBOX
    problems, vec = [], {}
    print(f"{'layer':34s} {'group':11s} {'features':>8s} {'MB':>6s}  notes")
    for L in m["layers"]:
        f = WEB / L["file"]
        if not f.exists():
            problems.append(f"{L['id']}: missing file {f}")
            continue
        mb = f.stat().st_size / 1e6
        note = ""
        if f.suffix == ".geojson":
            g = gpd.read_file(f)
            vec[L["id"]] = (L["group"], g)
            b = g.total_bounds
            if len(g) == 0:
                problems.append(f"{L['id']}: no features")
            elif b[0] < w - 0.6 or b[2] > e + 0.6 or b[1] < s - 0.6 or b[3] > n + 0.6:
                problems.append(f"{L['id']}: bounds {np.round(b, 2)} extend outside Oregon")
            fld = CHECK_FIELDS.get(L["id"])
            if fld and fld in g:
                v = g[fld].dropna()
                note = f"{fld}: n={len(v)} min={v.min():.1f} median={v.median():.1f} max={v.max():.1f}"
            print(f"{L['id']:34s} {L['group']:11s} {len(g):8d} {mb:6.1f}  {note}")
        else:
            print(f"{L['id']:34s} {L['group']:11s} {'-':>8s} {mb:6.1f}  {L.get('bounds', '')}")

    cols = json.loads((WEB / "subsurface" / "subsurface_columns.json").read_text())
    n_units = sum(len(c["units"]) for c in cols)
    deep = max(cols, key=lambda c: c["total_depth_m"])
    print(f"\nsubsurface: {len(cols)} columns, {n_units} units; deepest stack {deep['total_depth_m']} m "
          f"({deep['col_name']}); gradients {min(c['gradient_c_per_km'] for c in cols)}-"
          f"{max(c['gradient_c_per_km'] for c in cols)} C/km")
    path = vec["newberry_well_5529_path"][1].geometry.iloc[0]
    z = [c[2] for c in path.coords]
    print(f"Newberry 55-29 path: {len(z)} survey points, wellhead {z[0]:.0f} m asl -> bottom {z[-1]:.0f} m asl")

    # ---- preview figure: one panel per group
    groups = list(m["groups"])
    fig, axes = plt.subplots(3, 3, figsize=(18, 14))
    base = vec["oregon_boundary"][1]
    for ax, grp in zip(axes.ravel(), groups):
        base.boundary.plot(ax=ax, color="black", linewidth=0.6)
        for lid, (g_grp, g) in vec.items():
            if g_grp != grp or lid == "oregon_boundary":
                continue
            gt = g.geom_type.iloc[0]
            kw = dict(ax=ax, alpha=0.6, linewidth=0.4, markersize=3)
            if "geology" == grp and "lith_class" in g:
                g.plot(column="lith_class", categorical=True, legend=False, **kw)
            elif "Polygon" in gt and "geothermal_access" in g:
                g.plot(column="geothermal_access", categorical=True, legend=True,
                       legend_kwds={"fontsize": 6, "loc": "lower left"}, **kw)
            elif lid == "heat_gradient_points":
                g.plot(column="gradient_c_per_km", cmap="inferno", vmin=20, vmax=150, markersize=4, ax=ax)
            elif lid == "transmission_lines":
                g.plot(column="voltage_kv", cmap="plasma", linewidth=0.8, ax=ax, legend=True)
            else:
                g.plot(**kw)
        if grp == "newberry":
            ax.set_xlim(-121.6, -120.9); ax.set_ylim(43.5, 43.95)
        else:
            ax.set_xlim(w, e); ax.set_ylim(s, n)
        ax.set_title(m["groups"][grp], fontsize=11)
        ax.set_aspect(1 / np.cos(np.deg2rad(44)))
        ax.tick_params(labelsize=7)
    fig.tight_layout()
    out = WEB / "preview_layers.png"
    fig.savefig(out, dpi=110)
    print(f"\npreview -> {out}")
    if problems:
        print("\nPROBLEMS:")
        for p in problems:
            print("  " + p)
        sys.exit(1)
    print("All checks passed.")


if __name__ == "__main__":
    main()
