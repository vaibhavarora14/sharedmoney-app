#!/usr/bin/env bash
# Migration -> rollback -> migration round trip for
# 20261231120000_budget_alert_installations.sql (#828).
#
# Local temporary databases only. Expects a freshly reset local stack
# (`supabase db reset`) so every migration, including this one, is applied.
# Run: bash supabase/tests/budget_alert_installations_roundtrip.sh
# Optional: BUDGET_ALERT_ROUNDTRIP_DB_URL (must point at 127.0.0.1 or localhost).
set -euo pipefail
cd "$(dirname "$0")/.."

DB_URL="${BUDGET_ALERT_ROUNDTRIP_DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
case "$DB_URL" in
  postgresql://*@127.0.0.1:*/*|postgresql://*@localhost:*/*|postgres://*@127.0.0.1:*/*|postgres://*@localhost:*/*) ;;
  *) echo "refusing: roundtrip runs only against a local database" >&2; exit 2 ;;
esac

MIGRATION=migrations/20261231120000_budget_alert_installations.sql
ROLLBACK=manual/budget_alert_installations_rollback.sql
PGTAP=tests/database/budget_alert_installations.test.sql

sql() { psql "$DB_URL" -XqAt -v ON_ERROR_STOP=1 "$@"; }

objects() {
  sql -c "
    SELECT
      (to_regclass('public.alert_installations') IS NOT NULL)::int
      + (to_regclass('public.budget_alert_runtime_config') IS NOT NULL)::int
      + (to_regclass('public.alert_installation_revoke_ip_counters') IS NOT NULL)::int
      + (SELECT count(*) FROM pg_proc
         WHERE pronamespace = 'public'::regnamespace
           AND proname IN ('bind_alert_installation', 'revoke_alert_installation',
             'revoke_alert_installations_for_push_token', 'revoke_alert_installations_for_user',
             'budget_alert_qualifying_installations', 'budget_alert_destinations',
             'budget_alert_destination_current', 'revoke_alert_installation_on_push_token_change',
             'cleanup_alert_installations'))::int
      + (SELECT count(*) FROM pg_trigger
         WHERE tgrelid = 'public.push_tokens'::regclass
           AND tgname = 'push_tokens_revoke_alert_installation_trigger')::int"
}

expect() {
  local label="$1" want="$2" got="$3"
  if [ "$got" != "$want" ]; then
    echo "FAIL: $label (want $want, got $got)" >&2
    exit 1
  fi
  echo "ok: $label"
}

expect "migration applied before rollback" 13 "$(objects)"

TOKENS_BEFORE="$(sql -c 'SELECT count(*) FROM public.push_tokens')"
TOKEN_COLUMNS="$(sql -c "SELECT string_agg(attname, ',' ORDER BY attnum) FROM pg_attribute WHERE attrelid = 'public.push_tokens'::regclass AND attnum > 0 AND NOT attisdropped")"

sql -f "$ROLLBACK"
expect "rollback removes every new object" 0 "$(objects)"
expect "rollback keeps push_tokens rows" "$TOKENS_BEFORE" "$(sql -c 'SELECT count(*) FROM public.push_tokens')"
expect "rollback keeps push_tokens columns" "$TOKEN_COLUMNS" "$(sql -c "SELECT string_agg(attname, ',' ORDER BY attnum) FROM pg_attribute WHERE attrelid = 'public.push_tokens'::regclass AND attnum > 0 AND NOT attisdropped")"
expect "no cleanup schedule after rollback" 0 "$(sql -c "SELECT CASE WHEN to_regclass('cron.job') IS NULL THEN 0 ELSE (SELECT count(*) FROM cron.job WHERE jobname = 'cleanup-alert-installations') END")"

sql -f "$ROLLBACK"
expect "rollback is safe to repeat" 0 "$(objects)"

sql -f "$MIGRATION"
expect "migration re-applies after rollback" 13 "$(objects)"

OUT="$(sql -f "$PGTAP")"
if printf '%s\n' "$OUT" | grep -Eq '^not ok|Looks like'; then
  printf '%s\n' "$OUT" | grep -E '^not ok|Looks like' >&2
  echo "FAIL: pgTAP after re-apply" >&2
  exit 1
fi
echo "ok: pgTAP passes after re-apply ($(printf '%s\n' "$OUT" | grep -c '^ok'))"
