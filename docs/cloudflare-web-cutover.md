# Cloudflare web hosting (preview, not live)

`share-money-web` is a Worker with static assets (`wrangler.jsonc`). `cloudflare/worker.js`
handles SPA fallbacks for `/app/*`, `/app/join/:token`, `/split*`, `/owe/*`.
`cloudflare/_redirects` and `cloudflare/_headers` mirror `vercel.json` and are copied into
`web/dist` by `scripts/cf-prepare.sh`. Production still runs on Vercel until cutover.
The full plan and cutover steps live in the PR description / PLAN.md handed to Vaibhav.
Local deploy: build web + `npm run export:web:sharedmoney --prefix mobile`, then
`bash scripts/cf-prepare.sh && wrangler deploy`.
