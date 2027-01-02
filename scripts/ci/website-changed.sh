#!/usr/bin/env bash
# Prints deploy=true when the checked-out commit should replace the live website, else
# deploy=false. Reasons go to stderr. Needs full git history. Used by cloudflare-web.yml.
set -euo pipefail

url="${LIVE_COMMIT_URL:-https://sharedmoney.app/deployed-commit.txt}"

# Everything the production build reads. Web tests count because `tsc -b` checks them.
paths=(
  web mobile shared cloudflare wrangler.jsonc vercel.json
  scripts/cf-prepare.sh scripts/ci/website-changed.sh
  .github/workflows/cloudflare-web.yml
  ':(exclude,glob)mobile/**/*.test.*'
  ':(exclude,glob)**/*.md'
)

decide() {
  echo "$2" >&2
  echo "deploy=$1"
  exit 0
}

live="$(curl -fsS --retry 3 --max-time 20 "$url" | tr -d '[:space:]')" || live=""
if [[ ! "$live" =~ ^[0-9a-f]{40}$ ]] || ! git cat-file -e "$live^{commit}" 2>/dev/null; then
  decide true "The live commit is unknown, so deploying."
fi
# Re-running an old server deploy must not put an older website back.
if git merge-base --is-ancestor HEAD "$live"; then
  decide false "The live website ($live) already includes this commit."
fi
if git diff --quiet "$live" HEAD -- "${paths[@]}"; then
  decide false "No website files changed since the live commit $live."
fi
decide true "Website files changed since the live commit $live."
