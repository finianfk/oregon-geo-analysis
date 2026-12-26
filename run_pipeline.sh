#!/usr/bin/env bash
# Same as `python run.py pipeline`; kept for the command line.
set -euo pipefail
cd "$(dirname "$0")"
exec .venv/bin/python run.py pipeline "$@"
