#!/usr/bin/env bash
# Vercel Ignored Build Step ("ignoreCommand" in vercel.json).
#
# Vercel exit-code contract:
#   0 -> skip the build
#   1 -> run the build
#
# production: builds only when VERCEL_GIT_COMMIT_SHA is the tip of main.
#   Fails OPEN (exit 1, build) on any error, timeout, non-200 HTTP response,
#   missing dependency, missing env var, or unexpected payload, so a real
#   production deploy is never lost.
# preview: builds only for a ready (non-draft) pull request.
#   Fails CLOSED (exit 0, skip) whenever a ready PR cannot be confirmed: no
#   VERCEL_GIT_PULL_REQUEST_ID (branch push before the PR exists), draft PR,
#   invalid PR id, API error, timeout, non-200 HTTP response, missing
#   dependency, or unexpected payload.
# Any other VERCEL_ENV: builds (fail-open), as before.

log() {
  echo "[vercel-ignore] $*"
}

trim() {
  local s="$1"
  s="${s#"${s%%[![:space:]]*}"}"
  s="${s%"${s##*[![:space:]]}"}"
  printf '%s' "$s"
}

# "open" builds on failure; "closed" skips on failure. Set per VERCEL_ENV below.
fail_mode="open"

# Log why a decision could not be made, then exit per fail_mode.
fail() {
  if [ "$fail_mode" = "closed" ]; then
    log "$*; skipping (fail-closed)"
    exit 0
  fi
  log "$*; building (fail-open)"
  exit 1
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

# Fetches $1 into $TMP_FILE. Returns only on HTTP 200; otherwise exits via fail.
fetch_github_json() {
  local url="$1"

  TMP_FILE="$(mktemp "${TMPDIR:-/tmp}/vercel-ignore.XXXXXX" 2>/dev/null || true)"
  ERR_FILE="$(mktemp "${TMPDIR:-/tmp}/vercel-ignore-err.XXXXXX" 2>/dev/null || true)"
  if [ -z "$TMP_FILE" ] || [ ! -f "$TMP_FILE" ] || [ -z "$ERR_FILE" ] || [ ! -f "$ERR_FILE" ]; then
    fail "failed to create temp file"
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
    fail "GitHub API request failed (curl exit $curl_rc, http=${http_code:-none}) for $url${err_msg:+: $err_msg}"
  fi

  if [ "$http_code" != "200" ]; then
    fail "GitHub API returned HTTP ${http_code:-unknown} for $url"
  fi
}

handle_decision() {
  local node_rc="$1"
  local decision="$2"

  if [ "$node_rc" -ne 0 ]; then
    fail "node exited with status $node_rc while parsing API response"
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
    FAIL:*)
      fail "${decision#FAIL:}"
      ;;
    *)
      fail "unexpected parser result"
      ;;
  esac
}

require_repo_and_tools() {
  if [ -z "$owner" ] || [ -z "$slug" ]; then
    fail "missing VERCEL_GIT_REPO_OWNER or VERCEL_GIT_REPO_SLUG"
  fi
  if [[ "$owner" =~ [[:space:]/?#] ]] || [[ "$slug" =~ [[:space:]/?#] ]] || [ "$owner" = "." ] || [ "$owner" = ".." ] || [ "$slug" = "." ] || [ "$slug" = ".." ]; then
    fail "invalid VERCEL_GIT_REPO_OWNER or VERCEL_GIT_REPO_SLUG"
  fi
  if ! command -v curl >/dev/null 2>&1; then
    fail "curl not found in PATH"
  fi
  if ! command -v node >/dev/null 2>&1; then
    fail "node not found in PATH"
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
  fail_mode="open"

  if [ -z "$commit_sha" ]; then
    fail "missing VERCEL_GIT_COMMIT_SHA for production build"
  fi
  if [[ ! "$commit_sha" =~ ^[0-9a-fA-F]{40}$ ]]; then
    fail "invalid VERCEL_GIT_COMMIT_SHA '$commit_sha'"
  fi

  require_repo_and_tools

  url="$api_base/repos/$owner/$slug/commits/main"
  fetch_github_json "$url"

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
        console.log("FAIL:failed to parse commits/main JSON (" + (err && err.message ? err.message : err) + ")");
        process.exit(0);
      }
      if (!data || typeof data !== "object" || Array.isArray(data) || typeof data.sha !== "string") {
        console.log("FAIL:missing sha field in GitHub commits/main response");
        process.exit(0);
      }
      const actual = data.sha.trim().toLowerCase();
      if (!/^[0-9a-f]{40}$/.test(actual)) {
        console.log("FAIL:malformed sha from GitHub API (" + actual + ")");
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
  fail_mode="closed"

  if [ -z "$pr_id" ]; then
    fail "preview build without VERCEL_GIT_PULL_REQUEST_ID (branch push with no PR yet; cannot confirm a ready PR)"
  fi
  if [[ ! "$pr_id" =~ ^[0-9]+$ ]]; then
    fail "invalid VERCEL_GIT_PULL_REQUEST_ID '$pr_id'"
  fi

  require_repo_and_tools

  url="$api_base/repos/$owner/$slug/pulls/$pr_id"
  fetch_github_json "$url"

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
        console.log("FAIL:failed to parse PR #" + prId + " JSON (" + (err && err.message ? err.message : err) + ")");
        process.exit(0);
      }
      if (!data || typeof data !== "object" || Array.isArray(data) || typeof data.draft !== "boolean") {
        console.log("FAIL:missing or non-boolean draft field in PR #" + prId + " response");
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
  fail_mode="open"
  fail "VERCEL_ENV='${vercel_env}' is not production or preview"
fi

fail "unexpected fallthrough"
