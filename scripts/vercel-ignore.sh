#!/usr/bin/env bash
# Vercel Ignored Build Step ("ignoreCommand" in vercel.json).
#
# Vercel exit-code contract:
#   0 -> skip the build
#   1 -> run the build
#
# Fails open (exit 1) on any error, timeout, non-200 HTTP response, missing
# dependency, missing env var, or unexpected payload.

log() {
  echo "[vercel-ignore] $*"
}

trim() {
  local s="$1"
  s="${s#"${s%%[![:space:]]*}"}"
  s="${s%"${s##*[![:space:]]}"}"
  printf '%s' "$s"
}

TMP_FILE=""
ERR_FILE=""
cleanup() {
  if [ -n "$TMP_FILE" ] && [ -f "$TMP_FILE" ]; then
    rm -f "$TMP_FILE" 2>/dev/null || true
  fi
  if [ -n "$ERR_FILE" ] && [ -f "$ERR_FILE" ]; then
    rm -f "$ERR_FILE" 2>/dev/null || true
  fi
}
trap cleanup EXIT

fetch_github_json() {
  local url="$1"

  TMP_FILE="$(mktemp "${TMPDIR:-/tmp}/vercel-ignore.XXXXXX" 2>/dev/null || true)"
  ERR_FILE="$(mktemp "${TMPDIR:-/tmp}/vercel-ignore-err.XXXXXX" 2>/dev/null || true)"
  if [ -z "$TMP_FILE" ] || [ ! -f "$TMP_FILE" ] || [ -z "$ERR_FILE" ] || [ ! -f "$ERR_FILE" ]; then
    log "failed to create temp file; building (fail-open)"
    return 1
  fi

  local http_code=""
  local curl_rc=0
  http_code="$(
    curl -sS \
      --connect-timeout 3 \
      --max-time 5 \
      -H "Accept: application/vnd.github+json" \
      -H "User-Agent: sharedmoney-vercel-ignore/1.0" \
      -o "$TMP_FILE" \
      -w '%{http_code}' \
      "$url" 2>"$ERR_FILE"
  )" || curl_rc=$?

  if [ "$curl_rc" -ne 0 ]; then
    local err_msg=""
    err_msg="$(tr '\n' ' ' < "$ERR_FILE" 2>/dev/null || true)"
    err_msg="$(trim "$err_msg")"
    log "GitHub API request failed (curl exit $curl_rc, http=${http_code:-none}) for $url${err_msg:+: $err_msg}; building (fail-open)"
    return 1
  fi

  if [ "$http_code" != "200" ]; then
    log "GitHub API returned HTTP ${http_code:-unknown} for $url; building (fail-open)"
    return 1
  fi

  return 0
}

handle_decision() {
  local node_rc="$1"
  local decision="$2"

  if [ "$node_rc" -ne 0 ]; then
    log "node exited with status $node_rc while parsing API response; building (fail-open)"
    exit 1
  fi

  case "$decision" in
    SKIP:*)
      log "${decision#SKIP:}"
      exit 0
      ;;
    BUILD:*)
      log "${decision#BUILD:}"
      exit 1
      ;;
    FAILOPEN:*)
      log "${decision#FAILOPEN:}; building (fail-open)"
      exit 1
      ;;
    *)
      log "unexpected parser result; building (fail-open)"
      exit 1
      ;;
  esac
}

require_repo_and_tools() {
  if [ -z "$owner" ] || [ -z "$slug" ]; then
    log "missing VERCEL_GIT_REPO_OWNER or VERCEL_GIT_REPO_SLUG; building (fail-open)"
    exit 1
  fi
  if [[ "$owner" =~ [[:space:]/?#] ]] || [[ "$slug" =~ [[:space:]/?#] ]] || [ "$owner" = "." ] || [ "$owner" = ".." ] || [ "$slug" = "." ] || [ "$slug" = ".." ]; then
    log "invalid VERCEL_GIT_REPO_OWNER or VERCEL_GIT_REPO_SLUG; building (fail-open)"
    exit 1
  fi
  if ! command -v curl >/dev/null 2>&1; then
    log "curl not found in PATH; building (fail-open)"
    exit 1
  fi
  if ! command -v node >/dev/null 2>&1; then
    log "node not found in PATH; building (fail-open)"
    exit 1
  fi
}

vercel_env="$(trim "${VERCEL_ENV:-}")"
owner="$(trim "${VERCEL_GIT_REPO_OWNER:-}")"
slug="$(trim "${VERCEL_GIT_REPO_SLUG:-}")"
commit_sha="$(trim "${VERCEL_GIT_COMMIT_SHA:-}")"
pr_id="$(trim "${VERCEL_GIT_PULL_REQUEST_ID:-}")"
api_base="$(trim "${GITHUB_API_BASE:-https://api.github.com}")"
if [ -z "$api_base" ]; then
  api_base="https://api.github.com"
fi
api_base="${api_base%/}"

if [ "$vercel_env" = "production" ]; then
  if [ -z "$commit_sha" ]; then
    log "missing VERCEL_GIT_COMMIT_SHA for production build; building (fail-open)"
    exit 1
  fi
  if [[ ! "$commit_sha" =~ ^[0-9a-fA-F]{40}$ ]]; then
    log "invalid VERCEL_GIT_COMMIT_SHA '$commit_sha'; building (fail-open)"
    exit 1
  fi

  require_repo_and_tools

  url="$api_base/repos/$owner/$slug/commits/main"
  if ! fetch_github_json "$url"; then
    exit 1
  fi

  decision=""
  node_rc=0
  decision="$(
    node -e '
      const fs = require("fs");
      const file = process.argv[1];
      const expected = String(process.argv[2] || "").trim().toLowerCase();
      let data;
      try {
        data = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch (err) {
        console.log("FAILOPEN:failed to parse commits/main JSON (" + (err && err.message ? err.message : err) + ")");
        process.exit(0);
      }
      if (!data || typeof data !== "object" || Array.isArray(data) || typeof data.sha !== "string") {
        console.log("FAILOPEN:missing sha field in GitHub commits/main response");
        process.exit(0);
      }
      const actual = data.sha.trim().toLowerCase();
      if (!/^[0-9a-f]{40}$/.test(actual)) {
        console.log("FAILOPEN:malformed sha from GitHub API (" + actual + ")");
        process.exit(0);
      }
      if (actual === expected) {
        console.log("BUILD:production commit " + expected + " matches tip of main");
      } else {
        console.log("SKIP:production commit " + expected + " is not tip of main (" + actual + ")");
      }
    ' "$TMP_FILE" "$commit_sha"
  )" || node_rc=$?

  handle_decision "$node_rc" "$decision"
elif [ "$vercel_env" = "preview" ]; then
  if [ -z "$pr_id" ]; then
    log "preview build without VERCEL_GIT_PULL_REQUEST_ID; building"
    exit 1
  fi
  if [[ "$pr_id" =~ [[:space:]/?#] ]] || [ "$pr_id" = "." ] || [ "$pr_id" = ".." ]; then
    log "invalid VERCEL_GIT_PULL_REQUEST_ID '$pr_id'; building (fail-open)"
    exit 1
  fi

  require_repo_and_tools

  url="$api_base/repos/$owner/$slug/pulls/$pr_id"
  if ! fetch_github_json "$url"; then
    exit 1
  fi

  decision=""
  node_rc=0
  decision="$(
    node -e '
      const fs = require("fs");
      const file = process.argv[1];
      const prId = process.argv[2] || "";
      let data;
      try {
        data = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch (err) {
        console.log("FAILOPEN:failed to parse PR #" + prId + " JSON (" + (err && err.message ? err.message : err) + ")");
        process.exit(0);
      }
      if (!data || typeof data !== "object" || Array.isArray(data) || typeof data.draft !== "boolean") {
        console.log("FAILOPEN:missing or non-boolean draft field in PR #" + prId + " response");
        process.exit(0);
      }
      if (data.draft === true) {
        console.log("SKIP:preview PR #" + prId + " is a draft");
      } else {
        console.log("BUILD:preview PR #" + prId + " is ready (draft=false)");
      }
    ' "$TMP_FILE" "$pr_id"
  )" || node_rc=$?

  handle_decision "$node_rc" "$decision"
else
  log "VERCEL_ENV='${vercel_env}' is not production or preview; building (fail-open)"
  exit 1
fi

log "unexpected fallthrough; building (fail-open)"
exit 1
