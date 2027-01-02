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

## Cloudflare Web

**File**: `.github/workflows/cloudflare-web.yml`

Uploads a preview of the website for each ready pull request, and deploys https://sharedmoney.app on every push to `main` that changes a file the site is built from. The deploy waits for **Deploy Supabase Edge Functions** to succeed. See `docs/cloudflare-web-cutover.md`.

---

## Deploy Supabase Edge Functions

**File**: `.github/workflows/deploy-edge-functions.yml`

### Purpose

Automatically deploys all Supabase Edge Functions to production on any push to the `main` branch.

### How It Works

1. **Triggers**: 
   - Runs on any push to the `main` branch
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
- Push to the `main` branch (any path)
- Merge PR to `main` branch
- Functions are automatically deployed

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

---

## Feature map

**Files**: `docs/feature-map.json`, `scripts/ci/feature-map-check.mjs` (+ `.test.mjs`), job **Feature Map** in `.github/workflows/pr-check.yml`

### Purpose

One checked record of which code paths, switches (client flags, server switches, server flags, env and runtime config) and live releases decide what users see on web, server, iOS and Android. A pull request that changes a mapped file also updates that feature's entry.

The repository is public. Record only repo paths or public `https://` pages as `source` or `evidence`: no console links, account IDs, personal data or secrets. A value without a public record stays `unknown`.

### Updating an entry

- Changed a file an entry maps: review the entry against the change and update it. The smallest update is bumping its `checked` date; if it was already checked today, change its `note`. Comment-only, formatting and refactor edits count too.
- Files on the `exclude` list (tests, snapshots, Markdown docs) never need an update. Changes to `exclude` in a pull request apply from the next pull request.
- `mobile/version.json`, and a `version-config.ts` diff that only replaces the `LATEST_VERSION:` line in place (PR Version Sync), are ignored.
- After verifying a release or deploy, record it in `surfaces.*` with its public source and date. iOS and Android use the store version (`ota`, `otaSource` and `otaChecked` for a live production update); web and server use a full commit from `main`.
- `checked` dates are calendar dates without a time zone. A date counts as in the future only when it is later than today's date in UTC+14, so anyone can record their local today.

### What the job checks

1. The map parses, matches schema v1 (allowed fields and values only, no duplicate JSON keys), every `source` and `evidence` is a tracked repo path or an `https://` URL, and every switch `ref` is a tracked repo path.
2. Feature ids and names are unique.
3. Every `paths` glob (`*` within a folder, `**` as a whole segment across folders) matches a tracked file.
4. No glob covers the map or `mobile/version.json`, `mobile/app.json`, `mobile/package.json`.
5. Every key in `REMOTE_FLAG_KEYS` (`mobile/utils/remoteFlags.ts`) is mapped as a `client-flag` switch.
6. Live versions are `unknown` or come with a source and date. Store versions are no higher than `mobile/version.json` on the base tip or head. Web and server commits are on `main`. `ota` is on `main` or a tag.
7. Map presence: a branch without the map, or whose merge-base has the map but not its check, is asked to merge or rebase on the base branch. A branch that started before the map landed but carries a copy of it is checked against the base-branch entries (as in rule 8's newer-entry check). Deleting the map or its check fails. With no map on the base at all, the job passes with a notice.
8. Drift: each entry whose files this pull request changed (diff from the merge-base) must itself differ in parsed form (key order ignored). Entries added or changed on the base branch after the branch started ask for a merge or rebase. The job summary lists entries that need an update and, for information, the updated entries and their changed files.

When the check can't decide (missing base or head, no merge-base), it fails.

### Which copy of the check runs

Rules 1–7 and the tests use this branch's copy. The drift comparison (rule 8) uses the copy at the merge-base, and the newer-entry check uses the base-branch copy, so changes to those parts take effect after merge. The job summary lists any changes to the check, its tests, this job or `exclude` so reviewers can check them.

The base-side copies run through two frozen commands. Their arguments, output and exit codes never change; new behaviour gets a new name (`drift-v2`) while v1 stays:

| Command | Output (one JSON line on stdout) | Exit |
|---|---|---|
| `drift-v1 [--repo <dir>] --ref <merge-base> --head <head>` | `{"interface":"drift-v1","affected":[{"id","files","updated"}],"drift":[{"id","files"}]}` | 0 none, 1 drift |
| `newer-v1 [--repo <dir>] --base <base tip> --ref <merge-base> --head <head>` | `{"interface":"newer-v1","newer":[{"id","files"}]}` | 0 none, 1 hit |

On an error both exit 2, which fails the job. Once the arguments parse they also print `{"interface":"<name>","error":"<message>"}`; a missing required argument, or an argument that isn't a `--name value` pair, gives a usage message on stderr instead. `--repo` defaults to the current directory, and other `--name value` pairs are ignored, so later callers can pass extra options. They read only `features[].id`, `features[].paths` and `exclude` and never validate other fields, so a schema change that restructures those three fields lands in two steps.

### When the map on the base branch is broken

- The merge-base map fails the schema: strict mode. No exclusions apply; when a file the head map covers changes, the head map must pass rules 1–7 and at least one entry must differ (if the old map can't be parsed at all, a valid head map is enough).
- Stale globs and flag coverage are checked on the head map only, so a broken `main` never blocks the pull request that fixes it. Other pull requests inherit the broken map and fail rules 1–7 until it is fixed.
- The newer-entry check can't read the base-branch or merge-base map while the branch is behind: the job asks for a merge or rebase.

### Running locally

```bash
node --test scripts/ci/feature-map-check.test.mjs
node scripts/ci/feature-map-check.mjs gate --base origin/main --head HEAD
```
