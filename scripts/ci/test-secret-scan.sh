#!/usr/bin/env bash
# Local self-test for secret-scan.sh using synthetic repos and a dummy secret.
# Usage: scripts/ci/test-secret-scan.sh   (gitleaks must be on PATH, or set GITLEAKS_BIN dir in PATH)
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
SCAN="$HERE/secret-scan.sh"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
DUMMY="Zq7-dummy-Pass_4242"
pass=0; failn=0
ok() { echo "PASS $1"; pass=$((pass+1)); }
ko() { echo "FAIL $1"; failn=$((failn+1)); }
mk() { # mk dir
  rm -rf "$1"; mkdir -p "$1"; cd "$1" || exit 1
  git init -q -b main; git config user.email t@t; git config user.name t
  echo a > a; git add a; git commit -qm "c1"; C1=$(git rev-parse HEAD)
  echo b > b; git add b; git commit -qm "c2"; C2=$(git rev-parse HEAD)
}
ev() { printf '%s' "$2" > "$1"; }
expect() { # expect name rc_expected cmd...
  local name="$1" want="$2"; shift 2
  OUT="$("$@" 2>&1)"; RC=$?
  if { [ "$want" = 0 ] && [ $RC -eq 0 ]; } || { [ "$want" = nz ] && [ $RC -ne 0 ]; }; then ok "$name (rc=$RC)"; else ko "$name (rc=$RC) $OUT"; fi
}

mk "$T/r1"
ev "$T/e" "{\"before\":\"$C1\",\"after\":\"$C2\"}"
export GITHUB_EVENT_NAME=push GITHUB_EVENT_PATH="$T/e"
unset MQTT_PASS
expect "push range, MQTT_PASS unset" 0 bash "$SCAN"
echo "$OUT" | grep -qi skip && ok "skip notice printed" || ko "skip notice missing"
echo "$OUT" | grep -q "Scanning 1 commit" && ok "range = 1 commit" || ko "range count"

MQTT_PASS="$DUMMY" expect "push range, secret set, clean" 0 bash "$SCAN"

ev "$T/e" "{\"before\":\"0000000000000000000000000000000000000000\",\"after\":\"$C2\"}"
expect "new branch (zero before)" 0 bash "$SCAN"
echo "$OUT" | grep -q "::notice::" && ok "new-branch notice" || ko "new-branch notice"

ev "$T/e" "{\"before\":\"1111111111111111111111111111111111111111\",\"after\":\"$C2\"}"
expect "force-push (unknown before)" 0 bash "$SCAN"
echo "$OUT" | grep -q "force-push" && ok "force-push notice" || ko "force-push notice"

ev "$T/e" "{\"pull_request\":{\"base\":{\"sha\":\"$C1\"},\"head\":{\"sha\":\"$C2\"}}}"
GITHUB_EVENT_NAME=pull_request expect "pull_request" 0 bash "$SCAN"

# message match
echo c > c; git add c; git commit -qm "oops" -m "password is $DUMMY ok"; C3=$(git rev-parse HEAD)
ev "$T/e" "{\"before\":\"$C2\",\"after\":\"$C3\"}"
MQTT_PASS="$DUMMY" expect "message match" nz bash "$SCAN"
echo "$OUT" | grep -q "$C3" && ok "sha printed" || ko "sha not printed"
echo "$OUT" | grep -qF "$DUMMY" && ko "VALUE LEAKED" || ok "value not in output"
echo "$OUT" | grep -qF "${DUMMY:0:6}" && ko "PART LEAKED" || ok "no part of value in output"
# historical commit outside range does not fail
ev "$T/e" "{\"before\":\"$C3\",\"after\":\"$C3\"}"
MQTT_PASS="$DUMMY" expect "empty range ignores old bad commit" 0 bash "$SCAN"

# gitleaks finding (synthetic AWS-style key) in diff
# The key is generated at run time so no credential-shaped literal is ever committed
# (GitHub push protection and our own scan would flag it).
FAKE_ID="AKIA$(LC_ALL=C tr -dc 'A-Z2-7' </dev/urandom | head -c 16)"
FAKE_SECRET="$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 40)"
printf 'aws_access_key_id = %s
aws_secret_access_key = %s
' "$FAKE_ID" "$FAKE_SECRET" > cred.txt
git add cred.txt; git commit -qm "add cred"; C4=$(git rev-parse HEAD)
ev "$T/e" "{\"before\":\"$C3\",\"after\":\"$C4\"}"
unset MQTT_PASS
expect "gitleaks finding" nz bash "$SCAN"
echo "$OUT" | grep -qF "$FAKE_SECRET" && ko "finding not redacted" || ok "finding redacted"

# gitleaks missing
ev "$T/e" "{\"before\":\"$C1\",\"after\":\"$C2\"}"
NOGL="$T/nogl"; mkdir -p "$NOGL"
for t in git jq bash dirname cat grep; do ln -s "$(command -v $t)" "$NOGL/$t"; done
PATH="$NOGL" expect "gitleaks missing" nz "$(command -v bash)" "$SCAN"

echo "passed=$pass failed=$failn"
[ "$failn" -eq 0 ]
