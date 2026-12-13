#!/usr/bin/env bash
# The app lives in the project root (so ./make.sh works). Home Assistant builds from the add-on folder, so this copies what the image needs into nye_form/app.
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf nye_form/app && mkdir -p nye_form/app
cp server.js package.json nye_form/app/
cp -r public nye_form/app/public
echo "synced into nye_form/app"
