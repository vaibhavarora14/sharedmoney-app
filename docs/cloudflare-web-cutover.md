# Cloudflare web hosting (preview, not live)

`share-money-web` is a Worker with static assets (`wrangler.jsonc`). `cloudflare/worker.js`
handles SPA fallbacks for `/app/*`, `/app/join/:token`, `/split*`, `/owe/*`.
`cloudflare/_redirects` and `cloudflare/_headers` mirror `vercel.json` and are copied into
`web/dist` by `scripts/cf-prepare.sh`. Production still runs on Vercel until cutover.

CI: `.github/workflows/cloudflare-web.yml` gates preview and production jobs on
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` being present. If they are
missing, those jobs skip and the workflow succeeds. Do not add the preview or
production job names as required checks. Production deploy is
`workflow_dispatch` only.

Local deploy: build with `VITE_WEB_HOST=cloudflare npm run build --prefix web`,
run `npm run export:web:sharedmoney --prefix mobile`, then
`bash scripts/cf-prepare.sh && wrangler deploy`. Preview URL (already live from
the box): https://share-money-web.varora1406.workers.dev

## Registrar and nameservers (read-only, 3 Dec 2026)

sharedmoney.app, glassmoney.app and paisewise.app were bought through Vercel
(`boughtAt` set, `serviceType: zeit.world`). RDAP lists Name.com, Inc. (IANA 625)
as the registrar of record, with nameservers ns1/ns2.vercel-dns.com and status
`transfer prohibited`. The nameserver change at cutover happens in **Vercel
domain settings**, not at Name.com. The domain stays registered (and renews, if
auto-renew is on) on Vercel; this is not a domain transfer, and the transfer
lock can stay on. Auto-renew is currently off in Vercel on all three; that is
unchanged here.

Zone add, DNS copy, TTL, nameservers, Worker custom domains, and Vercel
ignored-build all wait for Vaibhav's go. Do not change sharedmoney.app DNS,
the Vercel project, Supabase redirect URLs, or Turnstile settings until then.
WhatsApp login stays off on the Cloudflare build; no Speed Insights replacement.
