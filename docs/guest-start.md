# Guest start: server-side anonymous sessions behind Turnstile (#524)

"Try it without an account" no longer calls `supabase.auth.signInAnonymously`
from the client. The client gets a Cloudflare Turnstile token and posts it to
the `guest-start` Edge Function. The function verifies the token and applies
per-IP and global rate limits. It then mints the anonymous session itself and
returns the tokens, and the client calls `supabase.auth.setSession`.

Everything in this change is **inert** until an operator flips
`public.guest_runtime_config.start_enabled`. Hosted Auth settings are not
changed by this PR.

## Request flow

```
web client                         guest-start (Edge)                     Postgres / Auth
----------                         ------------------                     ---------------
Turnstile (invisible) → token
POST /guest-start {captchaToken} → 1. guest_start_enabled()  ───────────→ guest_runtime_config.start_enabled
                                      off → 404, nothing else runs
                                   2. TURNSTILE_SECRET_KEY / GUEST_START_IP_SALT present, else 503
                                   3. body has captchaToken, else 400
                                   4. siteverify(secret, token, remoteip), 5 s timeout
                                      rejected → 403, timeout/network/non-2xx → 503 (fail closed)
                                   5. reserve_guest_start(ip_hash, ticket_hash) → 5/h per IP, 300/h global,
                                      limited → 429                               single-use ticket (120 s)
                                   6. anonymous sign-up with data.guest_start_ticket → BEFORE INSERT trigger
                                                                                     consumes + strips ticket
                                 ← { session: {access_token, refresh_token, expires_in, expires_at, token_type} }
supabase.auth.setSession(tokens)
GUEST_STARTED analytics
```

Code: `supabase/functions/guest-start/index.ts` (wiring),
`supabase/functions/_shared/guest-start.ts` (handler, Turnstile),
`supabase/functions/_shared/client-ip.ts` (IP + hash),
`supabase/migrations/20261203120000_guest_start.sql`,
`mobile/utils/guestStart.ts`, `mobile/contexts/AuthContext.tsx`.

## Why the session is minted with anonymous sign-up, not the Admin API

Checked against `supabase/auth` (GoTrue) `master`, 2026-12-03:

- `POST /admin/users` (`auth.admin.createUser`) has no anonymous option.
  `AdminUserParams` is id, aud, role, email, phone, password,
  password_hash, email_confirm, phone_confirm, user_metadata, app_metadata,
  and ban_duration. It rejects a create with neither email nor phone
  ("Cannot create a user without either an email or phone"). It never sets
  `is_anonymous` (`internal/api/admin.go`). The Admin API also has no "mint a
  session" call.
- The only way to create an anonymous user is `POST /signup` with no email
  and no phone. The router rejects it with `anonymous_provider_disabled`
  unless `External.AnonymousUsers.Enabled` is on. There is no service-role
  bypass (`internal/api/api.go`).
- `ToUserModel` sets `IsAnonymous = true` and copies sign-up `data` into
  `raw_user_meta_data` **before** the INSERT. `signupNewUser` reloads the
  row before tokens are issued (`internal/api/signup.go`).
  `is_anonymous` is a plain column (`20240214120130_add_is_anonymous_column`).
- The access token claim is `IsAnonymous: user.IsAnonymous`
  (`internal/tokens/service.go`), so the JWT carries `is_anonymous: true`.

So `guest-start` calls `signInAnonymously` server-side, with the anon key.
The resulting user is the same kind of guest a client sign-in made:
`auth.users.is_anonymous = true`, JWT `is_anonymous = true`. These existing
paths recognise it unchanged:

- `_shared/auth.ts` `isAnonymous`
- `_shared/guest.ts`
- `guest-account`
- `current_user_is_guest()`
- `user_is_anonymous()`
- `mint_guest_merge_token`
- `purge_inactive_guests`
- `handle_new_user` (it stamps `last_guest_activity_at`)

The pglite test "anonymous user needs a valid ticket…" checks these on a
ticketed insert.

### The bot gate on the public endpoint

Once "Allow anonymous sign-ins" is on, `POST /auth/v1/signup` with the public
anon key creates guests for anyone, skipping Turnstile. Auth captcha cannot
close that: it also covers password sign-in and sign-up, and those clients
send no token. So the migration adds `public.require_guest_start_ticket()`, a
`BEFORE INSERT` trigger on `auth.users`. It works like this:

- Rows with `is_anonymous = false` pass untouched: email, OAuth, Apple,
  WhatsApp, and admin-created users.
- An anonymous row must carry `raw_user_meta_data.guest_start_ticket`. The
  ticket must match an unused, unexpired ticket hash written by
  `reserve_guest_start`. Otherwise the insert fails (`GUEST_START_TICKET_REQUIRED`
  / `GUEST_START_TICKET_INVALID`), and Auth returns "Database error saving new
  user".
- The ticket is marked used and removed from the stored metadata. Auth
  reloads the row before it issues tokens, so the ticket is not in the JWT.
- Tickets exist only for requests that passed the gate, Turnstile, and the
  rate limits. They are 32 random bytes, stored as SHA-256 only, and expire
  after 120 seconds.

A hosted "before user created" Auth hook was the alternative. It was not used
because it needs dashboard hook config outside migrations, and it cannot strip
the ticket from metadata.

## Linking a server-minted guest (research finding)

The session from `guest-start` comes from the same Auth endpoint as a client
anonymous sign-in, so upgrades behave the same. From GoTrue `master`:

| Upgrade path | Source behaviour | Needs "Allow anonymous sign-ins"? | Needs "Manual linking"? |
|---|---|---|---|
| `updateUser({ email, password })` (our email path, `mobile/utils/guestUpgrade.ts`) | Allowed for an anonymous user when the same call carries an email or phone. A password-only update is refused ("Updating password of an anonymous user without an email or phone is not allowed"). With autoconfirm off, the email change is confirmed by link. `emailChangeVerify` then sets `is_anonymous = false` (`user.go`, `verify.go`). | **No.** `UserUpdate`, verify, and refresh never check it. | Not checked in source. Supabase's "Convert an anonymous user" guide lists manual linking as a prerequisite, so keep it ON. |
| `linkIdentity({ provider })` (Google/Apple) | Middleware returns 404 `manual_linking_disabled` when off. `linkIdentityToUser` sets `is_anonymous = false` once the provider email is verified (`identity.go`, `middleware.go`). | **No** | **Yes** |
| Refresh (`refresh_token` grant) | Reloads the user. The claim follows the DB column. No anonymous-enabled check (`token.go`, `tokens/service.go`). | No | No |

After linking, the access token keeps `is_anonymous: true` until the session
refreshes (Supabase docs). Call `refreshSession()` after a successful link.

**Consequences.** "Allow anonymous sign-ins" must be ON only so `guest-start`
can mint new guests. Turning it OFF later stops new guests and leaves existing
guests working: refresh, use, link, and merge all continue. "Manual linking"
must be ON for Google/Apple linking.

## Hosted settings required at launch

Each item is a separate, approved launch step. None is done by this PR.
Dashboard labels are as of Dec 2026; `config.toml` keys are in parentheses.

| Where | Setting | Value at launch | Today |
|---|---|---|---|
| Authentication → Sign In / Providers | Allow anonymous sign-ins (`enable_anonymous_sign_ins`) | **ON** | OFF |
| Authentication → Sign In / Providers | Allow manual linking (`enable_manual_linking`) | **ON** | not verified here; check the dashboard |
| Authentication → Attack Protection | Captcha protection (`[auth.captcha]`) | **OFF** (stays off) | OFF |
| Authentication → Rate Limits | Anonymous sign-ins per hour per IP (`anonymous_users`) | **≥ 300**. Every sign-up comes from the function, so Auth keys this limit on the function's egress address, not the visitor's. Below 300, guests hit 429 before the function's own global cap. | 30 |
| Edge Functions → Secrets | `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile secret for the site key used by web | unset |
| Edge Functions → Secrets | `GUEST_START_IP_SALT` | Random, ≥ 16 chars (32+ random bytes recommended). Rotating it resets per-IP counts. | unset |
| Edge Functions | Deploy `guest-start` with `verify_jwt = false` (`[functions.guest-start]` in `config.toml`) | deployed | not deployed |
| Cloudflare Turnstile | Widget hostnames | production web host(s) only | — |
| Web build env | `EXPO_PUBLIC_TURNSTILE_SITE_KEY` | the site key | unset |
| Database | `UPDATE public.guest_runtime_config SET start_enabled = true WHERE singleton;` | true | false |
| PostHog | `guest_mode` flag | on, **after** everything above | off |
| PostHog | `guest_entry_v2` flag (#809) | on for versions that can finish a start; replaces `guest_mode`, which older phone versions read but can't use | off |

Order matters. Set the secrets, deploy, and switch on anonymous sign-ins and
the rate limit **before** `start_enabled`. Turn on `guest_mode` (which shows the
button) last.

Kill switches, fastest first:

1. `start_enabled = false`: `guest-start` returns 404 and no tickets are
   issued.
2. `guest_mode` flag off: the button is hidden.
3. "Allow anonymous sign-ins" OFF.

Existing guests keep working under all three.

## Native (iOS / Android)

Turnstile is wired for web only, and the server always requires a verified
token. Native therefore **cannot start a guest**. `canStartGuestSession`
hides "Try it without an account" on iOS and Android, and on web without a
site key, even when `guest_mode` or `guest_entry_v2` is on. `startGuestSession` refuses before
calling the server. Nothing on the server accepts a token-less request.

A native path needs its own bot check before it is enabled. Options: Turnstile
in a WebView (Cloudflare supports mobile WebViews), or App Attest / Play
Integrity verified in `guest-start`. That is a separate change.

## Rate limits and data kept

- 5 starts per hour per client IP, 300 per hour across all IPs. Only
  requests that passed Turnstile count, so junk traffic cannot use up the
  global cap.
- The client IP is `x-real-ip`, else the **rightmost** `x-forwarded-for`
  hop (`_shared/client-ip.ts`, shared with WhatsApp OTP). `cf-connecting-ip`
  and the leftmost XFF hop are client-controllable on hosted Edge Functions,
  so they are not used. With no platform IP header the request is refused.
- Stored: salted `SHA-256(salt + ":ip:" + ip)` (64 hex), the ticket's
  SHA-256, and timestamps. No raw IP, token, or user id. Rows older
  than 2 hours are deleted on every reservation.
- Table `public.guest_start_attempts`: RLS on, no policies, no grants to
  `anon` / `authenticated`. The RPCs `guest_start_enabled()` and
  `reserve_guest_start(...)` are `SECURITY DEFINER` and executable by
  `service_role` only.

## Responses

| HTTP | `code` | When | Client message |
|---|---|---|---|
| 200 | — | session minted | — |
| 404 | `GUEST_START_UNAVAILABLE` | gate off | Guest mode isn't available right now… |
| 503 | `GUEST_START_UNAVAILABLE` | config read error, missing secret, no client IP, reserve RPC error | same |
| 400 | `CAPTCHA_REQUIRED` / `VALIDATION_ERROR` | missing token, bad JSON, token > 2048 chars | We couldn't verify this browser… |
| 403 | `CAPTCHA_FAILED` | siteverify `success != true` | same |
| 503 | `CAPTCHA_UNAVAILABLE` | siteverify timeout (5 s), network error, non-2xx, bad JSON | Could not start a guest session… |
| 429 | `GUEST_START_RATE_LIMITED` | per-IP or global cap | Too many guest sessions from this network… |
| 502 | `GUEST_START_FAILED` | anonymous sign-up failed or returned no session | Could not start a guest session… |

Logs carry outcome codes, Cloudflare `error-codes`, and secret **names** only:
never the token, secret, salt, raw IP, or ticket. The tests assert this.

## Local development

`supabase/config.toml` has anonymous sign-ins on locally. With the trigger, a
direct client `signInAnonymously` now fails locally too, which is intended. To
try the flow:

1. Set `UPDATE public.guest_runtime_config SET start_enabled = true;` in the
   local DB.
2. Put `TURNSTILE_SECRET_KEY` and `GUEST_START_IP_SALT` in `supabase/.env`.
   Cloudflare publishes always-pass testing site and secret keys
   (developers.cloudflare.com/turnstile/troubleshooting/testing/).
3. Set `EXPO_PUBLIC_TURNSTILE_SITE_KEY` for the web build.

## Tests

- `supabase/functions/guest-start/index.test.ts`, the Deno handler contract:
  - gate off
  - missing, short, or invalid secrets
  - token missing, invalid, or valid
  - Turnstile network failure, timeout, non-2xx, malformed body
  - per-IP and global limits, IP source, hashed IP only, RPC error
  - session failure
  - no secrets in logs
- `supabase/tests/guest_mode.test.cjs` (`npm run test:guest`), pglite against
  the real migration:
  - inert defaults
  - 5/IP and global cap, 1 h window, 2 h pruning
  - hash-only storage
  - grants and RLS
  - ticket required, single use, expiry, stripping
  - the existing guest helpers still see the user as a guest
  - non-anonymous inserts untouched
- `mobile/utils/guestStart.test.ts` (Deno):
  - platform gate
  - request, error mapping, timeout
  - web flow sets the session
  - native never calls the server

## Recovery (#817)

Recovery lets a client find out what happened to a guest start whose reply
was lost (network drop, app killed, failed local save), instead of starting
a second guest. It is **inert**: off until
`public.guest_runtime_config.recovery_enabled` is true. Without the new body
fields, `guest-start` behaves exactly as above.

The web app uses it through `mobile/utils/guestStartFlow.ts` (#809):

- `claim` answers 404 while recovery is off. The app then makes a plain start
  with the same, still unused, browser check.
- The session is committed by the session coordinator (#818) first, and the
  attempt is acknowledged after that. A start whose commit is lost returns the
  same guest on the next tap.
- An attempt the server can no longer answer (`unknown`, or recovery turned
  off) keeps its journal for 20 minutes, then it is dropped. That tap still
  fails; the next one starts a new guest. Without this, that browser could
  never start a guest again.
- Without WebCrypto or local storage, the app makes a plain start.

Flow (client ECDH P-256, all WebCrypto):

1. `guest-start-lookup` `{action:"claim"}` with the installation proof,
   a fresh attempt id and the SHA-256 of a fresh attempt proof. The server
   returns a claim window `{issuedAt, keyId, sig}`: Postgres `now()` in epoch
   ms, HMAC-SHA256 signed with `GUEST_START_RECOVERY_CLAIM_KEY`. No row is
   written. The client journals the attempt (attempt proof, claim window,
   per-attempt ECDH private key) locally before creating anything.
2. `guest-start` with the captcha token plus `attemptId`,
   `installationProof`, `attemptProofHash`, `claimWindow`,
   `wrappingPublicKey` (SPKI). After Turnstile,
   `claim_and_reserve_guest_start` claims the attempt and reserves the
   ticket in one transaction (same 5/IP, 300 global caps). The reply is an
   encrypted receipt `{status:"created", guestId, encryptedReceipt}`, never
   plaintext tokens. The same ciphertext is stored for 15 minutes.
3. On a lost reply, `{action:"lookup"}` returns `created` (same receipt),
   `not-created` (authoritative: nothing was created) or `unknown`. Neither
   `not-created` nor `unknown` starts another guest on the same tap.
4. After the session is saved and read back, `{action:"ack"}` deletes the
   ciphertext and the client clears its journal.

Data and limits:

- `guest_start_recoveries`: hashes only (installation, attempt proof,
  ticket), status, guest user id, and the receipt ciphertext. The server
  cannot decrypt a receipt (ephemeral key, never exported). Ciphertext
  expires after 15 minutes; rows are kept 24 hours as tombstones so a
  replayed attempt is refused, then pruned (200 per call, watermark).
- `guest_start_lookup_hits`: salted IP hash per action. Claim 15/IP and
  600 global per hour; lookup and ack 30/IP and 1200 global. Separate from
  the creation caps.
- Lock order in every RPC: watermark → recoveries → attempts. The two
  advisory locks (creation, lookup) are never held together.
- All new tables: RLS on, no policies, no grants to `anon` /
  `authenticated`. All new RPCs: `SECURITY DEFINER`, empty `search_path`,
  `service_role` only.

New secret: `GUEST_START_RECOVERY_CLAIM_KEY`, comma-separated
`keyId:secret` (keyId `[A-Za-z0-9_-]{1,32}`, secret ≥ 32 chars). The first
entry signs; later entries only verify. To rotate, prepend the new key and
keep the old one for at least 24 hours. Missing or malformed → 503.

| Endpoint | HTTP | `code` | When |
|---|---|---|---|
| lookup | 200 | — | `claimed`, `created`, `not-created`, `unknown`, `acked` |
| lookup (claim) | 404 | `GUEST_START_UNAVAILABLE` | start or recovery gate off |
| lookup (lookup/ack) | 503 | `RECOVERY_UNAVAILABLE` | recovery off, secret missing, no client IP, RPC error |
| lookup | 429 | `GUEST_START_RATE_LIMITED` | per-action cap |
| lookup | 400 / 413 | `VALIDATION_ERROR` | bad body or fields |
| guest-start (recovery) | 404 | `GUEST_START_UNAVAILABLE` | recovery off |
| guest-start (recovery) | 400 | `VALIDATION_ERROR` | partial fields, bad key, bad signature |
| guest-start (recovery) | 409 | `GUEST_START_FAILED` | claim window older than the prune watermark (or in the future), or attempt already used |
| guest-start (recovery) | 502 | `GUEST_START_FAILED` | sign-up failed, or the receipt could not be recorded |

A wrong signature or a wrong attempt proof on lookup or ack answers
`unknown` without writing anything. The mobile client maps every error to the
existing guest messages; there is no new copy.

Tests (no Docker): `supabase/tests/guest_start_recovery.test.cjs` (PGlite,
real migration and rollback), `supabase/functions/_shared/guest-start-recovery.test.ts`,
`supabase/functions/guest-start-lookup/index.test.ts`,
`supabase/functions/guest-start/recovery.test.ts`,
`mobile/utils/guestStartRecovery.test.ts`,
`tests/guestStartRecoveryInterop.test.ts` (real adapter ↔ real handlers).

Real-stack tests (opt-in, throwaway local stack only; each file's header
lists its variables and they skip when unset):

- `supabase/tests/guest_start_recovery_race.test.ts`: many Postgres
  connections at once (every migration applied, GoTrue schema). Duplicate
  create, lookup racing create, prune racing lookup and create (LIMIT,
  watermark), and the `auth.users` ticket trigger racing cancellation, each
  with lock-wait checks and randomized stress; optional real GoTrue sign-up.
- `supabase/tests/guest_start_recovery_edge.test.ts` with
  `supabase/tests/guest_start_edge_gateway.ts`: the real mobile adapter
  against the real `guest-start` and `guest-start-lookup` entrypoints,
  PostgREST and GoTrue over HTTP (siteverify answered locally). Lost reply,
  replay, Turnstile rejection, flag gates, legacy body and
  cross-installation isolation.

Running them: start a throwaway stack on this machine (Supabase Postgres
image with every migration applied, GoTrue and PostgREST sharing one JWT
secret). The files refuse any URL whose host is not `127.0.0.1` or
`localhost` (`supabase/tests/guest_start_local_guard.ts`). Run from the repo root
with `DENO_NO_PACKAGE_JSON=1` (so Deno ignores the root `package.json`) and
`--no-lock`:

```sh
# Race suite: GUEST_START_RACE_DB_URL (and optionally _AUTH_DB_URL, _GOTRUE_URL)
DENO_NO_PACKAGE_JSON=1 deno test --no-lock --allow-env --allow-net=127.0.0.1,localhost \
  --allow-read --allow-sys supabase/tests/guest_start_recovery_race.test.ts

# Edge suite: start the gateway (variables in its header) and wait until it
# answers, then run the tests with GUEST_START_EDGE_URL and GUEST_START_RACE_DB_URL
# both set (either missing skips every Edge test)
DENO_NO_PACKAGE_JSON=1 deno run --no-lock --allow-env --allow-net=127.0.0.1 \
  --allow-read supabase/tests/guest_start_edge_gateway.ts &
until curl -s -o /dev/null http://127.0.0.1:55400/__gateway/siteverify-calls; do sleep 1; done
GUEST_START_EDGE_URL=http://127.0.0.1:55400 DENO_NO_PACKAGE_JSON=1 deno test --no-lock \
  --allow-env --allow-net=127.0.0.1,localhost --allow-read --allow-sys \
  supabase/tests/guest_start_recovery_edge.test.ts
```

Use a fresh database: the suites leave rows behind and the Edge setup ages
rate-limit rows instead of raising caps. Neither runs in CI.

Still needed before enabling: a check on the hosted project itself (hosted
gateway, secrets and IP header).

### Recovery rollback

1. `UPDATE public.guest_runtime_config SET recovery_enabled = false WHERE singleton;`
   (also `start_enabled = false` if creations are affected). Clients fall
   back to their previous behavior; legacy `guest-start` keeps working.
2. Revert `guest-start` and `guest-start-lookup` to the previous version
   (or leave `guest-start-lookup` deployed: it is inert while the flag is
   off). Remove `GUEST_START_RECOVERY_CLAIM_KEY` only after the revert.
3. Wait more than 120 seconds (ticket TTL), then run
   `supabase/manual/guest_start_recovery_rollback.sql` as a privileged role.
   It refuses while recovery is on or a cancelled ticket is unexpired,
   restores the previous ticket trigger, and drops the recovery RPCs,
   tables and columns in one transaction.
4. Remove `[functions.guest-start-lookup]` from `supabase/config.toml` in
   the revert commit.

Steps 1–2 alone fully disable recovery; step 3 is only needed to remove the
schema. Dropping the tables deletes unexpired receipts (at most 15 minutes
of in-flight attempts), which then resolve as a normal failed start.

## Caveats

- The trigger depends on GoTrue setting `is_anonymous` before the INSERT
  (verified on `master`, unchanged since anonymous sign-ins shipped). If Auth
  ever set it only after the insert, direct anonymous sign-ups would pass the
  trigger. Re-check this when upgrading self-hosted Auth or after Auth
  release notes mention anonymous users.
- Auth's own anonymous rate limit sees the function's egress address. How
  hosted Auth derives that key from the internal call is not documented. Watch
  for `GUEST_START_FAILED` with "Request rate limit reached" in logs after
  launch.
