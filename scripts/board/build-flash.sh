#!/usr/bin/env bash
# Operator helper: build -> flash the gateway -> restart both serial bridges.
# Every step's output goes to testing/manual/logs/ so the AI can read it directly
# (no copy/paste back into the chat).
#
#   scripts/board/build-flash.sh            # build + flash + restart bridges
#   scripts/board/build-flash.sh --build    # build only (log for the version/EXIT check)
#
# Logs:
#   testing/manual/logs/build-<version>-<date>.log   (build tail, version, EXIT)
#   testing/manual/logs/flash-<version>-<date>.log   (esptool output, EXIT)
#   ~/.serial-bridge-{gateway,sim}.stdout             (bridge console output)
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
GW_PORT=/dev/serial/by-id/usb-Espressif_USB_JTAG_serial_debug_unit_30:30:F9:1A:65:9C-if00
SIM_PORT=/dev/serial/by-id/usb-Espressif_USB_JTAG_serial_debug_unit_28:84:85:50:69:E0-if00
PY="$HOME/.espressif/python_env/idf5.3_py3.11_env/bin/python"
LOGDIR="$REPO/testing/manual/logs"
DATE="$(date +%F)"
mkdir -p "$LOGDIR"

cd "$REPO/firmware"
. "$HOME/esp/esp-idf/export.sh" >/dev/null 2>&1

VER="$(sed -n 's/.*PROJECT_VER *"\([^"]*\)".*/\1/p' CMakeLists.txt | head -1)"
STAMP="$DATE-$(date +%H%M)"
BUILD_LOG="$LOGDIR/build-$VER-$STAMP.log"
FLASH_LOG="$LOGDIR/flash-$VER-$STAMP.log"

echo "== build $VER -> $BUILD_LOG"
(
  echo "# date: $(date -Is)"
  echo "# git: $(git -C "$REPO" rev-parse --short HEAD) (dirty files: $(git -C "$REPO" status --porcelain -- firmware | wc -l))"
  echo "# PROJECT_VER (CMakeLists.txt): $VER"
  idf.py build 2>&1 | tail -25
  rc=${PIPESTATUS[0]}
  echo "EXIT=$rc"
  grep -m1 '"project_version"' build/project_description.json
  ls -l build/*.bin 2>/dev/null | grep -v bootloader
  exit "$rc"
) > "$BUILD_LOG" 2>&1
BUILD_RC=$?
tail -4 "$BUILD_LOG"
[ "$BUILD_RC" -eq 0 ] || { echo "BUILD FAILED - see $BUILD_LOG"; exit 1; }
[ "${1:-}" = "--build" ] && exit 0

echo "== stop serial bridges"
pkill -f serial-bridge/bridge.py && sleep 2

echo "== flash -> $FLASH_LOG"
(
  echo "# date: $(date -Is)  port: $GW_PORT"
  idf.py -p "$GW_PORT" flash 2>&1 | tail -30
  rc=${PIPESTATUS[0]}
  echo "EXIT=$rc"
  exit "$rc"
) > "$FLASH_LOG" 2>&1
FLASH_RC=$?
tail -3 "$FLASH_LOG"

echo "== restart serial bridges (background)"
cd "$REPO"
nohup "$PY" scripts/serial-bridge/bridge.py --profile gateway --port "$GW_PORT" \
  > "$HOME/.serial-bridge-gateway.stdout" 2>&1 &
nohup "$PY" scripts/serial-bridge/bridge.py --profile sim --port "$SIM_PORT" \
  > "$HOME/.serial-bridge-sim.stdout" 2>&1 &
sleep 1
pgrep -af serial-bridge/bridge.py || echo "WARNING: bridges did not start"

[ "$FLASH_RC" -eq 0 ] && echo "DONE: $VER flashed, bridges running." || { echo "FLASH FAILED - see $FLASH_LOG"; exit 1; }
