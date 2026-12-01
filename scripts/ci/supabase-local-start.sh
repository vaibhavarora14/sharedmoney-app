#!/usr/bin/env bash
# Start an isolated, throwaway Supabase stack on the CI runner.
# Never links a remote project; every key printed here is the CLI's public local demo key.
set -euo pipefail

# OAuth providers in config.toml read env(); give them inert placeholders so
# `supabase start` boots. No request ever reaches Google or Apple in CI.
export SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID="${SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID:-ci-placeholder.apps.googleusercontent.com}"
export SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_SECRET="${SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_SECRET:-ci-placeholder}"
export SUPABASE_AUTH_EXTERNAL_APPLE_SECRET="${SUPABASE_AUTH_EXTERNAL_APPLE_SECRET:-ci-placeholder}"
export SUPABASE_AUTH_SMS_TWILIO_AUTH_TOKEN="${SUPABASE_AUTH_SMS_TWILIO_AUTH_TOKEN:-ci-placeholder}"
export OPENAI_API_KEY="${OPENAI_API_KEY:-ci-placeholder}"

# supabase/config.toml has [storage] enabled = false, but migration
# 20261121100000_expense_receipts.sql inserts into storage.buckets, so a plain
# `supabase start` fails with "relation storage.buckets does not exist".
# Enable storage in the runner's throwaway checkout only (the repo file is untouched).
if grep -rqs 'storage\.' supabase/migrations; then
  python3 - <<'PY'
import re, pathlib
p = pathlib.Path("supabase/config.toml")
s = p.read_text()
s2 = re.sub(r"(\[storage\]\s*\n(?:#[^\n]*\n)*)enabled = false", r"\1enabled = true", s, count=1)
p.write_text(s2)
print("storage enabled for this CI run" if s2 != s else "storage already enabled")
PY
fi

# Containers the tests do not need. Keep db, auth (gotrue), rest, kong and edge runtime.
EXCLUDE="${SUPABASE_EXCLUDE:-studio,imgproxy,vector,logflare,supavisor,postgres-meta,realtime,mailpit}"

supabase start -x "$EXCLUDE"
supabase status -o env \
  | grep -E '^(API_URL|ANON_KEY|SERVICE_ROLE_KEY|DB_URL)=' \
  | sed 's/"//g' > "${RUNNER_TEMP:-/tmp}/supabase-local.env"
# These are the CLI's fixed local demo keys, not secrets; mask anyway.
while IFS='=' read -r k v; do
  case "$k" in ANON_KEY|SERVICE_ROLE_KEY) echo "::add-mask::$v" ;; esac
done < "${RUNNER_TEMP:-/tmp}/supabase-local.env"
if [ -n "${GITHUB_ENV:-}" ]; then
  sed 's/^/SUPABASE_LOCAL_/' "${RUNNER_TEMP:-/tmp}/supabase-local.env" >> "$GITHUB_ENV"
fi
echo "Local Supabase stack is up."
