# Publishing Tomato Live

Use an isolated evaluation project. Public actor creation and the organizer's mock payment key are intended only for synthetic test orders.

## API and worker host

1. Provide PostgreSQL 17 and Redis 7+ on private networking. Keep PostgreSQL persistent. Set DATABASE_URL and REDIS_URL on the app services. Start from [.env.example](.env.example), generate separate random JWT and admin secrets and configure PAYMENT_WEBHOOK_SECRET with the exact evaluator value from the brief. Keep all secrets in the host's secret manager.
2. Build the [Dockerfile](Dockerfile). Run `node db.ts` once as a migration job. Start `node api.ts` with HOST=0.0.0.0, the platform PORT, EVAL_ENABLED=true and LOCAL_DEMO=false. Run `node worker.ts` from the same image as an always-on private service. Two workers can share the queue. Do not run the simulator against evaluator data.
3. Serve HTTPS, allow unbuffered event streams, disable sleep and monitor /health. Keep GOOGLE_MAPS_ENABLED=false, GOOGLE_ROUTES_DAILY_LIMIT=0 and both Maps keys unset. The local classifier needs no provider key. Verify service availability through January 31 and monitor credits separately.

## Vercel entry point

From a clean clone with dependencies installed, run `PUBLIC_API_ORIGIN=https://your-backend.example node scripts/build-site.mjs` then `npx vercel --cwd site --prod`. The build publishes a static landing page, the most recent completed local report, and rewrites for /api, /health and /docs. Without PUBLIC_API_ORIGIN it produces a clearly marked report-only preview. The public bundle excludes credentials, local simulator controls and city tokens. Submit only a URL that actually serves the API contract.

## Release checks

- From a signed-out browser verify the public repository, /health, /docs and /docs/json. Test the exact evaluator actor payload in the README and inspect token roles.
- Create and replay an order, reject an unpaid transition and forged signature, then sign the exact payment bytes with the configured evaluator key. Advance through READY, offer, acceptance and delivery. Verify a second customer cannot subscribe. Check that the SSE connection delivers multiple updates before it closes.
- Review GitHub Actions and benchmark evidence separately. Keep real commit dates. The brief asks for commits across five days. Do not represent a single day's pushes as five days of history.
- Only the participant can attest to understanding the code. Submission locks links.

Run `node scripts/check-live.mjs` with PUBLIC_API_ORIGIN set to the HTTPS evaluator origin and PAYMENT_WEBHOOK_SECRET injected securely. It creates one synthetic order, verifies the payment gate and replay protection, accepts dispatch, checks a moving authenticated stream and finishes delivery. Use a quiet isolated environment to avoid competing riders near the test pickup.
