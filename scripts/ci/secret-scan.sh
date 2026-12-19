#!/usr/bin/env bash
# CI secret scan. Run from the root of a git work tree (complete clone).
# Offline: never fetches. Inputs: GITHUB_EVENT_NAME (push|pull_request),
# GITHUB_EVENT_PATH (event JSON), optional GITHUB_SHA (fallback for push "after").
#
# 1. gitleaks (from PATH) over exactly the pushed / PR commit range, --redact.
# 2. Commit-message check: every message in the same range is compared as a
#    fixed string with the secret env vars listed in SECRET_VARS. A match prints
#    the commit sha only, never the value.
#
# No xtrace anywhere: the secret must never reach the log.
set +x
set -u
set -o pipefail

# Secret env vars to look for in commit messages. Add more names here.
SECRET_VARS=(MQTT_PASS)

fail=0
ZERO=0000000000000000000000000000000000000000

die() { echo "::error::$*"; exit 2; }

command -v git >/dev/null 2>&1 || die "git not found"
command -v jq >/dev/null 2>&1 || die "jq not found"
command -v gitleaks >/dev/null 2>&1 || die "gitleaks not found on PATH"
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "not inside a git work tree"

event_name="${GITHUB_EVENT_NAME:-}"
event_path="${GITHUB_EVENT_PATH:-}"
[ -n "$event_path" ] && [ -r "$event_path" ] || die "GITHUB_EVENT_PATH missing or unreadable"

is_commit() { git cat-file -e "$1^{commit}" 2>/dev/null; }

# range_kind: "range" (A..B) or "single" (one commit)
range_kind=""
range_a=""
range_b=""

case "$event_name" in
  push)
    before=$(jq -r '.before // empty' "$event_path") || die "unusable event JSON"
    after=$(jq -r '.after // empty' "$event_path") || die "unusable event JSON"
    [ -n "$after" ] || after="${GITHUB_SHA:-}"
    [ -n "$after" ] || die "no 'after' commit in event and GITHUB_SHA unset"
    is_commit "$after" || die "after commit $after not present in clone"
    if [ -z "$before" ] || [ "$before" = "$ZERO" ]; then
      echo "::notice::no previous commit (new branch): scanning only the head commit"
      range_kind=single; range_b="$after"
    elif ! is_commit "$before"; then
      echo "::notice::before commit not in clone (force-push?): scanning only the head commit"
      range_kind=single; range_b="$after"
    else
      range_kind=range; range_a="$before"; range_b="$after"
    fi
    ;;
  pull_request)
    base=$(jq -r '.pull_request.base.sha // empty' "$event_path") || die "unusable event JSON"
    head=$(jq -r '.pull_request.head.sha // empty' "$event_path") || die "unusable event JSON"
    [ -n "$base" ] && [ -n "$head" ] || die "pull_request event lacks base/head sha"
    is_commit "$head" || die "head commit $head not present in clone"
    if is_commit "$base"; then
      range_kind=range; range_a="$base"; range_b="$head"
    else
      echo "::notice::base commit not in clone: scanning only the head commit"
      range_kind=single; range_b="$head"
    fi
    ;;
  *) die "unsupported GITHUB_EVENT_NAME '$event_name'" ;;
esac

if [ "$range_kind" = range ]; then
  log_opts="${range_a}..${range_b}"
  mapfile -t commits < <(git rev-list "${range_a}..${range_b}")
else
  log_opts="-1 ${range_b}"
  commits=("$(git rev-parse "$range_b")")
fi
echo "Scanning ${#commits[@]} commit(s): $log_opts"

# --- 1. diff scan ---------------------------------------------------------
if [ "${#commits[@]}" -gt 0 ]; then
  if gitleaks git --redact --no-banner --log-opts="$log_opts" .; then
    echo "gitleaks: no leaks found"
  else
    echo "::error::gitleaks reported findings or failed"
    fail=1
  fi
else
  echo "No commits in range; diff scan skipped (nothing to scan)"
fi

# --- 2. commit message check ---------------------------------------------
for var in "${SECRET_VARS[@]}"; do
  secret="${!var:-}"
  if [ -z "$secret" ]; then
    echo "::notice::$var not configured - commit message check skipped"
    continue
  fi
  for sha in "${commits[@]}"; do
    msg=$(git log -1 --format=%B "$sha")
    if [[ "$msg" == *"$secret"* ]]; then
      echo "::error::commit $sha message contains the value of secret $var (value not shown)"
      fail=1
    fi
  done
done
unset secret msg

if [ "$fail" -ne 0 ]; then
  echo "Secret scan FAILED"
  exit 1
fi
echo "Secret scan passed"
