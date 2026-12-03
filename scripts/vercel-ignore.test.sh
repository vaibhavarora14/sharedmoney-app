#!/usr/bin/env bash
# Test suite for scripts/vercel-ignore.sh.
# Uses a local loopback HTTP server (never contacts api.github.com).

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_SCRIPT="$SCRIPT_DIR/vercel-ignore.sh"

if [ ! -f "$TARGET_SCRIPT" ]; then
  echo "FAIL: missing $TARGET_SCRIPT" >&2
  exit 1
fi
if [ ! -x "$TARGET_SCRIPT" ]; then
  echo "FAIL: $TARGET_SCRIPT is not executable" >&2
  exit 1
fi

TEST_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/vercel-ignore-test.XXXXXX")"
SCRIPT_TMP="$TEST_ROOT/script-tmp"
NO_NODE_BIN="$TEST_ROOT/no-node-bin"
NO_CURL_BIN="$TEST_ROOT/no-curl-bin"
PORT_FILE="$TEST_ROOT/port"
SERVER_LOG="$TEST_ROOT/server.log"
mkdir -p "$SCRIPT_TMP" "$NO_NODE_BIN" "$NO_CURL_BIN"

SERVER_PID=""
cleanup() {
  if [ -n "$SERVER_PID" ]; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  rm -rf "$TEST_ROOT"
}
trap cleanup EXIT

MAIN_SHA="1111111111111111111111111111111111111111"
OTHER_SHA="2222222222222222222222222222222222222222"

node -e '
  const http = require("http");
  const fs = require("fs");

  const portFile = process.argv[1];
  const logFile = process.argv[2];
  const mainSha = process.argv[3];

  const server = http.createServer((req, res) => {
    const accept = req.headers["accept"] || "";
    const ua = req.headers["user-agent"] || "";
    fs.appendFileSync(logFile, `${req.method} ${req.url} accept=${accept} ua=${ua}\n`);

    if (accept !== "application/vnd.github+json" || !ua) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "missing required GitHub API headers" }));
      return;
    }

    if (req.url === "/repos/vaibhavarora14/sharedmoney-app/commits/main") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ sha: mainSha }));
    } else if (req.url === "/repos/vaibhavarora14/sharedmoney-app/pulls/101") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ number: 101, draft: true }));
    } else if (req.url === "/repos/vaibhavarora14/sharedmoney-app/pulls/102") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ number: 102, draft: false }));
    } else if (req.url === "/repos/ratelimit/repo/commits/main") {
      res.writeHead(429, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "API rate limit exceeded" }));
    } else if (req.url === "/repos/badjson/repo/commits/main") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{invalid-json");
    } else if (req.url === "/repos/badsha/repo/commits/main") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ sha: "not-a-valid-sha" }));
    } else if (req.url === "/repos/baddraft/repo/pulls/103") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ number: 103, draft: "true" }));
    } else if (req.url === "/repos/badjson/repo/pulls/104") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{invalid-json");
    } else if (req.url === "/repos/ratelimit/repo/pulls/105") {
      res.writeHead(429, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "API rate limit exceeded" }));
    } else {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "Not Found" }));
    }
  });

  server.listen(0, "127.0.0.1", () => {
    fs.writeFileSync(portFile, String(server.address().port));
  });
' "$PORT_FILE" "$SERVER_LOG" "$MAIN_SHA" &
SERVER_PID=$!

for _ in $(seq 1 50); do
  if [ -s "$PORT_FILE" ]; then
    break
  fi
  sleep 0.05
done

if [ ! -s "$PORT_FILE" ]; then
  echo "FAIL: local fixture HTTP server failed to start" >&2
  exit 1
fi

PORT="$(cat "$PORT_FILE")"
API_BASE="http://127.0.0.1:$PORT"

link_tools() {
  local dest="$1"
  shift
  for cmd in "$@"; do
    local cmd_path
    cmd_path="$(command -v "$cmd" || true)"
    if [ -n "$cmd_path" ]; then
      ln -sf "$cmd_path" "$dest/$cmd"
    fi
  done
}

link_tools "$NO_NODE_BIN" bash curl mktemp rm tr
link_tools "$NO_CURL_BIN" bash node mktemp rm tr

passed=0
failed=0
matrix_lines=()

record_result() {
  local name="$1"
  local expected_exit="$2"
  local actual_exit="$3"
  local action="$4"
  local detail="$5"

  local status="PASS"
  if [ "$actual_exit" -ne "$expected_exit" ]; then
    status="FAIL"
    failed=$((failed + 1))
  else
    passed=$((passed + 1))
  fi

  matrix_lines+=("$(printf '%-4s | exit=%s (%-5s) | expected=%s | %s' "$status" "$actual_exit" "$action" "$expected_exit" "$name")")
  if [ "$status" = "FAIL" ] && [ -n "$detail" ]; then
    echo "FAIL detail for [$name]:"
    echo "$detail" | sed 's/^/  /'
  fi
}

BASH_BIN="$(command -v bash)"

# expected_log is one or more substrings separated by '|'; all must appear.
# The log must also agree with the exit code: a skip (0) never says
# "building", a build (1) never says "skipping".
run_case_with_path() {
  local name="$1"
  local expected_exit="$2"
  local expected_log="$3"
  local case_path="$4"
  shift 4

  local output=""
  local actual_exit=0
  output="$(env -i PATH="$case_path" TMPDIR="$SCRIPT_TMP" "$@" "$BASH_BIN" "$TARGET_SCRIPT" 2>&1)" || actual_exit=$?

  local action="build"
  if [ "$actual_exit" -eq 0 ]; then
    action="skip"
  fi

  if [ "$actual_exit" -eq "$expected_exit" ]; then
    local -a wanted=()
    local want=""
    IFS='|' read -r -a wanted <<< "$expected_log"
    for want in "${wanted[@]}"; do
      if [[ "$output" != *"$want"* ]]; then
        record_result "$name" "$expected_exit" 99 "$action" "expected log substring '$want' missing in output: $output"
        return
      fi
    done
    if { [ "$actual_exit" -eq 0 ] && [[ "$output" == *"building"* ]]; } ||
       { [ "$actual_exit" -eq 1 ] && [[ "$output" == *"skipping"* ]]; }; then
      record_result "$name" "$expected_exit" 99 "$action" "log wording contradicts exit $actual_exit: $output"
      return
    fi
  fi

  record_result "$name" "$expected_exit" "$actual_exit" "$action" "$output"
}

run_case() {
  local name="$1"
  local expected_exit="$2"
  local expected_log="$3"
  shift 3

  run_case_with_path "$name" "$expected_exit" "$expected_log" "$PATH" "$@"
}

run_case "production tip of main" 1 "[vercel-ignore] production commit" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=production \
  VERCEL_GIT_REPO_OWNER=vaibhavarora14 \
  VERCEL_GIT_REPO_SLUG=sharedmoney-app \
  VERCEL_GIT_COMMIT_SHA="$MAIN_SHA"

run_case "production tip of main (case/whitespace)" 1 "matches tip of main" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=production \
  VERCEL_GIT_REPO_OWNER=vaibhavarora14 \
  VERCEL_GIT_REPO_SLUG=sharedmoney-app \
  VERCEL_GIT_COMMIT_SHA="  $(printf '%s' "$MAIN_SHA" | tr 'a-f' 'A-F')  "

run_case "production non-tip" 0 "is not tip of main" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=production \
  VERCEL_GIT_REPO_OWNER=vaibhavarora14 \
  VERCEL_GIT_REPO_SLUG=sharedmoney-app \
  VERCEL_GIT_COMMIT_SHA="$OTHER_SHA"

run_case "production ignores draft PR id" 1 "matches tip of main" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=production \
  VERCEL_GIT_REPO_OWNER=vaibhavarora14 \
  VERCEL_GIT_REPO_SLUG=sharedmoney-app \
  VERCEL_GIT_COMMIT_SHA="$MAIN_SHA" \
  VERCEL_GIT_PULL_REQUEST_ID=101

# --- production: fail-open (API/tool/env errors still BUILD) ---

run_case "API failure (bad host)" 1 "GitHub API request failed|building (fail-open)" \
  GITHUB_API_BASE="https://127.0.0.1:1" \
  VERCEL_ENV=production \
  VERCEL_GIT_REPO_OWNER=vaibhavarora14 \
  VERCEL_GIT_REPO_SLUG=sharedmoney-app \
  VERCEL_GIT_COMMIT_SHA="$MAIN_SHA"

run_case "missing env (production without SHA)" 1 "missing VERCEL_GIT_COMMIT_SHA|building (fail-open)" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=production \
  VERCEL_GIT_REPO_OWNER=vaibhavarora14 \
  VERCEL_GIT_REPO_SLUG=sharedmoney-app

run_case "missing env (missing repo owner/slug)" 1 "missing VERCEL_GIT_REPO_OWNER|building (fail-open)" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=production \
  VERCEL_GIT_COMMIT_SHA="$MAIN_SHA"

run_case "HTTP 429 rate limit" 1 "returned HTTP 429|building (fail-open)" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=production \
  VERCEL_GIT_REPO_OWNER=ratelimit \
  VERCEL_GIT_REPO_SLUG=repo \
  VERCEL_GIT_COMMIT_SHA="$MAIN_SHA"

run_case "malformed JSON" 1 "failed to parse commits/main JSON|building (fail-open)" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=production \
  VERCEL_GIT_REPO_OWNER=badjson \
  VERCEL_GIT_REPO_SLUG=repo \
  VERCEL_GIT_COMMIT_SHA="$MAIN_SHA"

run_case "malformed SHA in API response" 1 "malformed sha from GitHub API|building (fail-open)" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=production \
  VERCEL_GIT_REPO_OWNER=badsha \
  VERCEL_GIT_REPO_SLUG=repo \
  VERCEL_GIT_COMMIT_SHA="$MAIN_SHA"

run_case "unknown/development VERCEL_ENV" 1 "is not production or preview|building (fail-open)" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=development \
  VERCEL_GIT_REPO_OWNER=vaibhavarora14 \
  VERCEL_GIT_REPO_SLUG=sharedmoney-app

run_case_with_path "missing node on PATH" 1 "node not found in PATH|building (fail-open)" "$NO_NODE_BIN" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=production \
  VERCEL_GIT_REPO_OWNER=vaibhavarora14 \
  VERCEL_GIT_REPO_SLUG=sharedmoney-app \
  VERCEL_GIT_COMMIT_SHA="$MAIN_SHA"

run_case_with_path "missing curl on PATH" 1 "curl not found in PATH|building (fail-open)" "$NO_CURL_BIN" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=production \
  VERCEL_GIT_REPO_OWNER=vaibhavarora14 \
  VERCEL_GIT_REPO_SLUG=sharedmoney-app \
  VERCEL_GIT_COMMIT_SHA="$MAIN_SHA"

# --- preview: only a confirmed ready PR builds; everything else fails closed ---

run_case "draft PR" 0 "is a draft" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=preview \
  VERCEL_GIT_REPO_OWNER=vaibhavarora14 \
  VERCEL_GIT_REPO_SLUG=sharedmoney-app \
  VERCEL_GIT_PULL_REQUEST_ID=101

run_case "ready (non-draft) PR" 1 "is ready (draft=false)" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=preview \
  VERCEL_GIT_REPO_OWNER=vaibhavarora14 \
  VERCEL_GIT_REPO_SLUG=sharedmoney-app \
  VERCEL_GIT_PULL_REQUEST_ID=102

run_case "preview without PR id" 0 "without VERCEL_GIT_PULL_REQUEST_ID|skipping (fail-closed)" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=preview \
  VERCEL_GIT_REPO_OWNER=vaibhavarora14 \
  VERCEL_GIT_REPO_SLUG=sharedmoney-app

run_case "preview whitespace-only PR id" 0 "without VERCEL_GIT_PULL_REQUEST_ID|skipping (fail-closed)" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=preview \
  VERCEL_GIT_REPO_OWNER=vaibhavarora14 \
  VERCEL_GIT_REPO_SLUG=sharedmoney-app \
  VERCEL_GIT_PULL_REQUEST_ID="   "

run_case "preview invalid PR id" 0 "invalid VERCEL_GIT_PULL_REQUEST_ID|skipping (fail-closed)" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=preview \
  VERCEL_GIT_REPO_OWNER=vaibhavarora14 \
  VERCEL_GIT_REPO_SLUG=sharedmoney-app \
  VERCEL_GIT_PULL_REQUEST_ID="102abc"

run_case "non-boolean draft field in PR response" 0 "missing or non-boolean draft field in PR #103 response; skipping (fail-closed)" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=preview \
  VERCEL_GIT_REPO_OWNER=baddraft \
  VERCEL_GIT_REPO_SLUG=repo \
  VERCEL_GIT_PULL_REQUEST_ID=103

run_case "preview malformed PR JSON" 0 "failed to parse PR #104 JSON|skipping (fail-closed)" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=preview \
  VERCEL_GIT_REPO_OWNER=badjson \
  VERCEL_GIT_REPO_SLUG=repo \
  VERCEL_GIT_PULL_REQUEST_ID=104

run_case "preview API failure (bad host)" 0 "GitHub API request failed|skipping (fail-closed)" \
  GITHUB_API_BASE="https://127.0.0.1:1" \
  VERCEL_ENV=preview \
  VERCEL_GIT_REPO_OWNER=vaibhavarora14 \
  VERCEL_GIT_REPO_SLUG=sharedmoney-app \
  VERCEL_GIT_PULL_REQUEST_ID=102

run_case "preview HTTP 404 (unknown PR)" 0 "returned HTTP 404|skipping (fail-closed)" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=preview \
  VERCEL_GIT_REPO_OWNER=vaibhavarora14 \
  VERCEL_GIT_REPO_SLUG=sharedmoney-app \
  VERCEL_GIT_PULL_REQUEST_ID=999

run_case "preview HTTP 429 rate limit" 0 "returned HTTP 429|skipping (fail-closed)" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=preview \
  VERCEL_GIT_REPO_OWNER=ratelimit \
  VERCEL_GIT_REPO_SLUG=repo \
  VERCEL_GIT_PULL_REQUEST_ID=105

run_case "preview missing repo owner/slug" 0 "missing VERCEL_GIT_REPO_OWNER|skipping (fail-closed)" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=preview \
  VERCEL_GIT_PULL_REQUEST_ID=102

run_case_with_path "preview missing node on PATH" 0 "node not found in PATH|skipping (fail-closed)" "$NO_NODE_BIN" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=preview \
  VERCEL_GIT_REPO_OWNER=vaibhavarora14 \
  VERCEL_GIT_REPO_SLUG=sharedmoney-app \
  VERCEL_GIT_PULL_REQUEST_ID=102

run_case_with_path "preview missing curl on PATH" 0 "curl not found in PATH|skipping (fail-closed)" "$NO_CURL_BIN" \
  GITHUB_API_BASE="$API_BASE" \
  VERCEL_ENV=preview \
  VERCEL_GIT_REPO_OWNER=vaibhavarora14 \
  VERCEL_GIT_REPO_SLUG=sharedmoney-app \
  VERCEL_GIT_PULL_REQUEST_ID=102

# Verify no temporary files were leaked by vercel-ignore.sh.
leftover_tmp="$(find "$SCRIPT_TMP" -mindepth 1 -print 2>/dev/null || true)"
if [ -n "$leftover_tmp" ]; then
  record_result "temp files cleaned up" 0 1 "leak" "$leftover_tmp"
else
  record_result "temp files cleaned up" 0 0 "clean" ""
fi

echo "vercel-ignore.sh test matrix:"
printf '%s\n' "${matrix_lines[@]}"
echo "Summary: $passed passed, $failed failed"

if [ "$failed" -ne 0 ]; then
  exit 1
fi
