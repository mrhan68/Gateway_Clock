#!/usr/bin/env bash
# Non-destructive live security pair checks (C4-J2 / VD-17 / VD-19).
# Usage:
#   BACKEND_URL=https://your-backend.example WEB_ORIGIN=https://your-web.example \
#   [GW_IP=192.168.1.50] [MQTT_HOST=broker.example] ./scripts/testing/check_security_pairs.sh
set -euo pipefail

BACKEND_URL="${BACKEND_URL:-}"
WEB_ORIGIN="${WEB_ORIGIN:-}"
GW_IP="${GW_IP:-}"
MQTT_HOST="${MQTT_HOST:-}"

if [[ -z "$BACKEND_URL" || -z "$WEB_ORIGIN" ]]; then
  echo "Usage: BACKEND_URL=<url> WEB_ORIGIN=<origin> [GW_IP=<ip>] [MQTT_HOST=<host>] $0" >&2
  exit 2
fi

BACKEND_URL="${BACKEND_URL%/}"
PASS=0
FAIL=0

check_status() {
  local label="$1"
  local expected="$2"
  shift 2
  local code
  code="$(curl -sS -o /dev/null -w "%{http_code}" --max-time 10 "$@")" || code="000"
  if [[ "$code" == "$expected" ]]; then
    echo "[PASS] $label -> HTTP $code"
    PASS=$((PASS + 1))
  else
    echo "[FAIL] $label -> HTTP $code (expected $expected)"
    FAIL=$((FAIL + 1))
  fi
}

echo "== Backend security pairs ($BACKEND_URL) =="
check_status "GET /health" "200" "${BACKEND_URL}/health"
check_status "POST /auth/refresh (foreign Origin)" "403" \
  -X POST -H "Origin: https://evil.example" "${BACKEND_URL}/auth/refresh"
check_status "POST /auth/refresh (allowed Origin, no cookie)" "401" \
  -X POST -H "Origin: ${WEB_ORIGIN}" "${BACKEND_URL}/auth/refresh"
check_status "GET /api/v1/gateways (no JWT)" "401" \
  "${BACKEND_URL}/api/v1/gateways"

if [[ -n "$GW_IP" ]]; then
  echo "== Gateway local API pair ($GW_IP) =="
  check_status "GET http://${GW_IP}/api/status (no X-API-Key)" "401" \
    "http://${GW_IP}/api/status"
  if command -v nmap >/dev/null 2>&1; then
    echo "== nmap quick port check ($GW_IP: 23,80,1883,5432) =="
    nmap -Pn -p 23,80,1883,5432 "$GW_IP" || true
    echo "== nmap top 20 ports ($GW_IP) =="
    nmap -Pn --top-ports 20 "$GW_IP" || true
  else
    echo "[SKIP] nmap not installed; skipped port check on $GW_IP"
  fi
fi

# Note: Only use MQTT_HOST for self-managed brokers / anonymous rejection checks;
# do NOT port-scan EMQX Cloud Serverless infrastructure (VD-19).
if [[ -n "$MQTT_HOST" ]]; then
  echo "== MQTT host reachability note ($MQTT_HOST — self-managed broker only) =="
  if command -v nmap >/dev/null 2>&1; then
    nmap -Pn -p 1883,8883 "$MQTT_HOST" || true
  else
    echo "[SKIP] nmap not installed; skipped MQTT port check on $MQTT_HOST"
  fi
fi

echo "== Summary: PASS=$PASS FAIL=$FAIL =="
if [[ "$FAIL" -gt 0 ]]; then
  exit 1
fi
