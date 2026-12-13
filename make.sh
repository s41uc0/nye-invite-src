#!/usr/bin/env bash
# Just runs the NYE form. Flags are passed through, e.g.  ./make.sh --port 8080 --public   (./make.sh --help for all)
# Other settings come from .env or the environment.
set -euo pipefail
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "node is not installed (need Node 20+)" >&2; exit 1; }
exec node server.js "$@"
