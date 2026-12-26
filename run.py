#!/usr/bin/env python3
"""Oregon geothermal 3D map: one entry point.

    python run.py                 # serve the 3D map and open it in your browser (default)
    python run.py serve --port 9000 --no-browser
    python run.py pipeline        # download -> transform -> web bundle -> validate
    python run.py pipeline --only gtilo ogdc8   # re-download only these sources, then rebuild
    python run.py site            # trimmed copy for public hosting -> site/

In VS Code: open this folder, pick the ".venv" interpreter, then Run and Debug -> "Open 3D map".
"""
from __future__ import annotations

import argparse
import functools
import http.server
import subprocess
import sys
import threading
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MAP_PATH = "map/index.html"
PIPELINE = [
    "scripts/01_download.py",
    "scripts/02_transform.py",
    "scripts/03_build_web_bundle.py",
    "scripts/03b_potential_sites.py",
    "scripts/03c_geothermal_pipeline.py",
    "scripts/03d_investment.py",
    "scripts/04_validate.py",
]


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    """Static file server rooted at the project folder; logs only errors."""

    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".geojson": "application/geo+json",
                      ".json": "application/json"}

    def end_headers(self):
        # always fetch fresh files, so edits to the map show up on a normal refresh
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        if len(args) > 1 and str(args[1]).startswith(("4", "5")):
            super().log_message(fmt, *args)


def serve(port: int, open_browser: bool) -> None:
    if not (ROOT / "data/web/layers.json").exists():
        sys.exit("data/web/layers.json is missing. Build the data first: python run.py pipeline")
    handler = functools.partial(QuietHandler, directory=str(ROOT))
    try:
        httpd = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    except OSError:
        sys.exit(f"Port {port} is busy. Try: python run.py serve --port {port + 1}")
    url = f"http://127.0.0.1:{port}/{MAP_PATH}"
    print(f"Oregon geothermal 3D map: {url}\nPress Ctrl+C to stop.")
    if open_browser:
        threading.Timer(0.8, webbrowser.open, args=(url,)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        httpd.server_close()


def pipeline(only: list[str], force: bool) -> None:
    for i, script in enumerate(PIPELINE):
        cmd = [sys.executable, "-W", "ignore", str(ROOT / script)]
        if i == 0:  # download step takes the source filters
            cmd += (["--only", *only] if only else []) + (["--force"] if force else [])
        print(f"\n=== {script} ===", flush=True)
        if subprocess.run(cmd, cwd=ROOT).returncode:
            sys.exit(f"{script} failed; fix the error above and re-run (downloads are cached).")
    print("\nPipeline finished. Start the map with: python run.py")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd")
    s = sub.add_parser("serve", help="serve the 3D map (default)")
    s.add_argument("--port", type=int, default=8765)
    s.add_argument("--no-browser", action="store_true")
    p = sub.add_parser("pipeline", help="rebuild the data")
    p.add_argument("--only", nargs="*", default=[], help="source ids to (re)download")
    p.add_argument("--force", action="store_true", help="re-download even if cached")
    sub.add_parser("site", help="build a trimmed copy for public hosting (site/)")
    a = ap.parse_args()
    if a.cmd == "pipeline":
        pipeline(a.only, a.force)
    elif a.cmd == "site":
        sys.exit(subprocess.run([sys.executable, str(ROOT / "scripts/05_build_site.py")], cwd=ROOT).returncode)
    else:
        serve(getattr(a, "port", 8765), not getattr(a, "no_browser", False))


if __name__ == "__main__":
    main()
