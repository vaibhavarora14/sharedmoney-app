# PostHog replay and error tracking

This setup uses PostHog project `563625`. The project-level replay settings are
managed in PostHog. Application code starts recordings only for onboarding and
sanitizes captured analytics and exception events before sending them.

## Runtime privacy and replay

- `identify` uses the Supabase auth UUID as `distinct_id`; the only person
  property is `is_guest`. Names, emails, phone numbers, profile objects, and
  other personal fields are stripped from `$set` and capture properties.
- Product events keep flat typed properties. Free-text fields and nested
  objects are dropped. URLs lose queries, fragments, embedded email addresses,
  and invite tokens. Exception messages and exception breadcrumbs are replaced
  with a generic redacted value; email, phone-like strings, bearer tokens, JWTs,
  and capability tokens are scrubbed from remaining exception fields.
- GeoIP enrichment is disabled. PostHog console and network recording are off;
  exception capture is rate limited to at most 10 unique exceptions per minute
  and deduplicated for 10 seconds. Sentry remains enabled as before.
- Server-side notification flag evaluation keeps its existing email-present
  eligibility check local to Supabase. PostHog receives the auth UUID as the
  distinct ID and only allowlisted non-PII person context (`is_guest`), never
  the email used by that check.
- On iOS and Android, replay is disabled during client initialization. The app
  starts it on auth/setup screens, the first group flow, and the first expense
  flow. For an authenticated user, the empty-groups case is gated on the
  existing groups query having completed successfully. It stops when those
  conditions end. This uses current navigation/auth/group state and makes no
  extra network requests. The SDK masks all text and text inputs, images, and
  sandboxed views; touch, console, and network telemetry are disabled.
  The SDK masks replay content before snapshot serialization; the sanitizer
  preserves that opaque snapshot payload so recordings remain playable.
- The Expo web app uses a web-only `posthog-js` client for replay and exception
  capture. It disables autocapture/pageviews and starts with recording disabled.
  It bootstraps the RN client's current distinct ID, then follows the same
  onboarding gate. Web exceptions are captured by this client only; the RN web
  client has exception autocapture disabled to avoid duplicates. Inputs and all
  text are masked, images/media/iframes are blocked, and cross-origin iframe,
  console, and network request/response recording are off.
- The separately hosted Vite marketing site keeps explicit analytics only; it
  does not record sessions or capture exceptions.

## Native build requirement

`@posthog/react-native-plugin` `2.13.3` is installed alongside
`posthog-react-native` `4.87.3`; the Expo config plugin and Metro source-map
integration are configured. The SDK resolves this native plugin optionally,
and replay calls check for the runtime methods and catch failures. A new native
build is required before iOS/Android replay can record. Older installed
binaries remain safe to update over the air: JavaScript PII filtering and
JavaScript exception capture still work, while replay no-ops when its native
module is unavailable.

## Source-map upload credentials

The build scripts use PostHog's `posthog-cli` environment variable names. Set
the following values as CI/deployment environment variables; never commit them
or put the personal API key in an `EXPO_PUBLIC_` variable.

| Name | Required value | Where to set it |
| --- | --- | --- |
| `POSTHOG_CLI_API_KEY` | A PostHog personal API key with `error_tracking:write` scope | GitHub Actions secret for OTA uploads; Vercel environment variable for the web build; EAS secret/environment for native build-time uploads |
| `POSTHOG_CLI_PROJECT_ID` | `563625` | GitHub Actions secret, Vercel environment variable, and EAS secret/environment wherever uploads run |
| `POSTHOG_CLI_HOST` | Optional CLI app host. Omit on US Cloud; otherwise use the correct region's PostHog app host. | The same places as the API key when using a non-US region |

Runtime event ingestion uses `EXPO_PUBLIC_POSTHOG_KEY` and optional
`EXPO_PUBLIC_POSTHOG_HOST` as EAS environment variables. The runtime host is an
ingestion URL (US default `https://us.i.posthog.com`); `POSTHOG_CLI_HOST` is the
CLI's app host (US default `https://us.posthog.com`).

The Vercel/Expo web export generates source maps, injects debug IDs, and uploads
them only when both required CLI variables are present. Otherwise it logs a
skip message. The export script deletes `.map` files from `web/dist/app` after
the upload attempt (and also when credentials are absent), so maps are not
served publicly. The Expo CLI step is also available through
`mobile/scripts/upload-web-source-maps.mjs`.

The PostHog Expo plugin wires Hermes source-map upload for native builds when
credentials are available. EAS Update builds do not run the native build hooks,
so `.github/workflows/publish-ota.yml` separately uploads `mobile/dist` after
the existing OTA publish step when the GitHub secrets are present. That step is
non-fatal. The config uses PostHog's Metro debug-ID tooling; do not disable it.

Official references: [PostHog source maps for React Native](https://posthog.com/docs/error-tracking/upload-source-maps/react-native)
and [PostHog source maps overview](https://posthog.com/docs/error-tracking/upload-source-maps).
The native text masking behavior is described in [PostHog's replay privacy docs](https://posthog.com/docs/session-replay/privacy).

## Later: surveys

Surveys are not implemented in this change. Before adding them later, enable
`surveys_opt_in` in the PostHog project and add the React Native
`PostHogSurveyProvider` UI. Start with multiple-choice questions only; do not
enable free-text survey responses.

## Version note

This branch uses app version `2.77.0` (build `227`) for the native dependency.
Nearby PRs may claim a later version, so re-bump the version and matching
`LATEST_VERSION` in `supabase/functions/_shared/version-config.ts` when this
branch is merged.
