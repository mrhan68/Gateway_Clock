#!/usr/bin/env bash
# Flash the already-built firmware in firmware/build to /dev/ttyACM0. No build, no erase.
set -euo pipefail
cd "$(dirname "$0")/../../firmware"
. "$HOME/esp/esp-idf/export.sh" >/dev/null
exec idf.py -p /dev/ttyACM0 flash
