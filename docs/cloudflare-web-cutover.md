# Cloudflare web hosting (live)

`share-money-web` is a Worker with static assets (`wrangler.jsonc`). `cloudflare/worker.js`
handles SPA fallbacks for `/app/*`, `/app/join/:token`, `/split*`, `/owe/*`.
`cloudflare/_redirects` and `cloudflare/_headers` mirror `vercel.json` and are copied into
`web/dist` by `scripts/cf-prepare.sh`. It serves
sharedmoney.app and www.sharedmoney.app.

CI: `.github/workflows/cloudflare-web.yml` gates preview and production jobs on
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` being present. If they are
missing, those jobs skip and the workflow succeeds. Do not add the preview or
production job names as required checks.

Production deploys automatically on every push to `main` that changes a file the
site is built from (see the workflow's `paths`). It goes live only after **Deploy
Supabase Edge Functions** has succeeded. To deploy by hand, run the workflow on
`main` with `deploy_production` ticked; that skips the wait for the server.

GitHub starts no workflows for merges made with its built-in token, so Dependabot
auto-merges reach the site with the next deploy.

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

The cutover is done: both hostnames are custom domains on the `share-money-web`
Worker (checked 2 Jan 2027). Changes to sharedmoney.app DNS, the Vercel project,
Supabase redirect URLs, or Turnstile settings still need Vaibhav's go.
WhatsApp login stays off on the Cloudflare build; no Speed Insights replacement.
