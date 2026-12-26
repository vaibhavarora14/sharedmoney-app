#!/usr/bin/env bash
set -euo pipefail

log="$RUNNER_TEMP/functions.log"
SECONDS=0
streak=0
status=000
started=false

while (( SECONDS < 180 )); do
  # The runtime from supabase start can still answer until functions serve replaces it.
  if [[ $started == true ]] || grep -Fq 'Serving functions on' "$log"; then
    started=true
    remaining=$((180 - SECONDS))
    (( remaining > 0 )) || break
    # A keyless 401 is expected. Loading the actual function is the tests' job.
    status=$(curl -q -s -o /dev/null -w '%{http_code}' --max-time "$((remaining < 5 ? remaining : 5))" \
      "$SUPABASE_LOCAL_API_URL/functions/v1/groups") || status=000
    (( SECONDS < 180 )) || break
    if [[ $status == [234][0-9][0-9] ]]; then
      streak=$((streak + 1))
      if (( streak == 3 )); then
        echo "Edge functions ready after $SECONDS s (3 answers in a row, last status $status)"
        exit 0
      fi
    else
      streak=0
    fi
  fi
  sleep 1
done

if [[ $started == false ]]; then
  reason='the line "Serving functions on" never appeared'
else
  reason="the server started but did not answer (last status $status)"
fi
echo "::error::Edge functions did not come up within 3 minutes: $reason"
tail -n 50 "$log"
exit 1
