# GitHub Actions Workflows

## Pull request version bump

**File**: `.github/workflows/pr-version-bump.yml`

### Purpose

Rewrites `mobile/version.json` (and `LATEST_VERSION` in `supabase/functions/_shared/version-config.ts`) on eligible pull requests so the store version stays ahead of `main`.

Pushes to `main` do not increment the build. `.github/workflows/auto-increment-build.yml` is not in this repo.

### How it works

1. **Triggers**: pull request `opened`, `synchronize`, `reopened`, `ready_for_review`
2. **Skips** when the PR is a draft, or the title starts with `chore`, `docs`, or `ci`
3. **Action**: from `origin/main`'s `mobile/version.json`, bump the marketing version by PR title (`feat` → minor, a breaking `!` → major, otherwise patch) and set `buildNumber` to main's build plus one
4. **Commit**: `chore: auto-sync version with PR title [bot]` on the PR branch. It does not update `mobile/package.json` or `mobile/app.json`

Forks cannot receive that push. Commit `mobile/version.json` locally instead (`npm run version:build` from `mobile/`).

`mobile/version.json` is the version Expo reads via `mobile/app.config.js`. See `mobile/VERSIONING.md`.

---

## PR Checks

**File**: `.github/workflows/pr-check.yml`

Runs on pull request `opened`, `synchronize`, `reopened`, and `ready_for_review` targeting `main` or `release/**`. Draft PRs do not start runners: each required job is skipped (a skipped required check still reports and counts as success).

Superseded runs on the same PR are cancelled. Deploy workflows do not cancel in-progress runs.

Path filtering is job-level (`dorny/paths-filter`, then `if` on each job), never workflow-level `on.pull_request.paths`, so the required check names still report:

- **Web Test, Lint & Build** — `web/**`, `shared/**`, root lockfile / `vercel.json` / `patches/**`
- **Mobile Typecheck & Config Tests** — `mobile/**`, `shared/**`, root lockfile / `patches/**` (ignores `mobile/version.json` alone)
- **Supabase Edge Functions & Shared Tests** — `supabase/**`, `tests/**`, `shared/**`, `mobile/utils/**`, Deno lockfiles (ignores `version-config.ts` / `mobile/version.json` alone, so a version-bot commit does not force this job)

Do not gate **PR Version Sync** on "version files changed". That job exists to catch a missing bump; skipping it when those files are unchanged would hide the failure. It already skips drafts and titles starting with `chore`, `docs`, or `ci`.

---

## Deploy Supabase Edge Functions

**File**: `.github/workflows/deploy-edge-functions.yml`

### Purpose

Automatically deploys all Supabase Edge Functions to production on a push to `main` that touches `supabase/**`, `shared/**`, or this workflow file. Use **Run workflow** to deploy from any push.

### How It Works

1. **Triggers**:
   - Push to `main` when `supabase/**`, `shared/**`, or `.github/workflows/deploy-edge-functions.yml` changes (this includes `LATEST_VERSION` updates in `version-config.ts`)
   - Can be manually triggered via GitHub Actions UI
2. **Setup**: Installs Supabase CLI 3.1.0 (`supabase/setup-cli@v1`, exact pin) and links to your project
3. **Migrations**: `supabase db push --yes --remote`
4. **Deploy**: Deploys all Edge Functions using `supabase functions deploy --yes --remote="$SUPABASE_PROJECT_REF"`
5. **Verify**: Lists deployed functions and provides deployment summary

### Setup Instructions

1. **Get Supabase Access Token**:
   - Go to https://supabase.com/dashboard/account/tokens
   - Click "Generate new token"
   - Copy the token (you won't see it again!)

2. **Get Project ID**:
   - Go to your Supabase project dashboard
   - Navigate to Settings > General
   - Copy your "Reference ID" (this is your Project ID)

3. **Configure GitHub Secrets**:
   - Go to your GitHub repository
   - Navigate to Settings > Secrets and variables > Actions
   - Click "New repository secret"
   - Add the following secrets:
     - `SUPABASE_ACCESS_TOKEN` - Your Supabase access token
     - `SUPABASE_PROJECT_REF` - Your Supabase project reference ID

### Usage

**Automatic (Default)**:
- Push to `main` when `supabase/**`, `shared/**`, or this workflow file changes
- A merge that only touches mobile/web/docs does not deploy
- Functions are automatically deployed when those paths change

**Manual Trigger**:
- Go to Actions tab in GitHub
- Select "Deploy Supabase Edge Functions" workflow
- Click "Run workflow"

### Deployed Functions

The workflow deploys every directory in `supabase/functions/` except `_shared`. Health checks and the job summary use that same directory list.

### Notes

- Functions are deployed globally via Supabase's CDN
- Free tier supports up to 25 Edge Functions per project
- Free tier includes 500,000 invocations per month
- Deployment typically takes 1-2 minutes
- All functions are deployed in a single operation

---

## Publish OTA Update

**File**: `.github/workflows/publish-ota.yml`

### Purpose

Publish a JS/asset-only EAS Update to the `preview` or `production` channel.
Does **not** run on merge to `main`.

### Inputs

| Input | Default | Notes |
|---|---|---|
| `channel` | `preview` | `preview` or `production`. Production is an explicit choice. |
| `message` | (required) | Shown in the Expo updates dashboard. |
| `git_ref` | `main` | Branch, tag, or SHA to publish from. |

### How it works

1. Checks out `git_ref`
2. Installs `mobile/` dependencies and runs `npx tsc --noEmit`
3. Requires Production environment secrets: `EXPO_TOKEN`, `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`, `EXPO_PUBLIC_API_URL`
4. Exports `EXPO_PUBLIC_*` (including optional `EXPO_PUBLIC_APP_URL`, `EXPO_PUBLIC_DEFAULT_CURRENCY`, `EXPO_PUBLIC_SENTRY_DSN`) so the JS bundle matches store builds
5. Runs `eas update --channel <channel> --message <message> --non-interactive`
6. Prints the runtime version (`appVersion` from `mobile/version.json`) and the Expo updates dashboard URL

### Usage

1. GitHub → Actions → **Publish OTA Update** → Run workflow
2. Dogfood on `preview` first, then rerun with `channel=production`
3. Devices apply the update on the **second** cold start

Do not bump `mobile/version.json` for a JS-only OTA. See `mobile/EXPO_PUBLISH.md`.

Rollback is a local CLI, not this workflow:

```bash
cd mobile && eas update --channel production --rollback --non-interactive
```
