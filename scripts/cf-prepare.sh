#!/usr/bin/env bash
# Copy Cloudflare-only _redirects/_headers into the built web/dist (not into web/public,
# so the Vercel output is unchanged while both hosts coexist).
set -euo pipefail
cd "$(dirname "$0")/.."
test -d web/dist || { echo "web/dist missing: build first" >&2; exit 1; }
cp cloudflare/_redirects cloudflare/_headers web/dist/
echo "cf-prepare: copied _redirects/_headers into web/dist"
