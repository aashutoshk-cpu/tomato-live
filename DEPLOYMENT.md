# Publishing Tomato Live

Use an isolated evaluation project. Public actor creation and the organizer's mock payment key are intended only for synthetic test orders.

## Live release · 23 December 2026

Use [Vercel](https://tomato-live-steel.vercel.app) for the evaluator base URL. Check [health](https://tomato-live-steel.vercel.app/health) and [Swagger UI](https://tomato-live-steel.vercel.app/docs). The [Railway origin](https://tomato-live-production-7c02d469.up.railway.app/health) can be checked independently.

The Hobby deployment uses one API replica with EMBED_WORKER=true, one Postgres service and one Redis service. Railway references supply the private connection URLs. The app uses PORT=3000, HOST=0.0.0.0, EVAL_ENABLED=true and LOCAL_DEMO=false. Railway has no map keys or external model credentials. Avoid scaling the embedded worker separately unless switching hosting modes.

The service dashboard sets the Docker start command to `sh -c 'node db.ts && exec node api.ts'` and the HTTP health path to `/health`. Embedded mode also applies the idempotent schema before listening, so `node api.ts` suffices with the current code. Verify the deployed revision when publishing from a public GitHub URL. Check the service settings directly because this workspace did not apply the original railway.toml startup override.

Two synthetic smoke orders reached DELIVERED, one through each origin. Both checked payment signatures, replay rejection, idempotency, cross-customer denial, dispatch, a changing GPS stream and support. Anonymous admin metrics returned 401 through Vercel. Local load controls remained inaccessible. [CI](https://github.com/aashutoshk-cpu/tomato-live/actions/runs/51297648456) separately verified a fresh schema, 300 unique orders, 100 riders and zero stream errors. The large fleet benchmarks were local.

## Alternative separate API and worker host

1. Provide PostgreSQL 17 and Redis 7+ on private networking. Keep PostgreSQL persistent. Set DATABASE_URL and REDIS_URL on the app services. Start from [.env.example](.env.example), generate separate random JWT and admin secrets and configure PAYMENT_WEBHOOK_SECRET with the exact evaluator value from the brief. Keep all secrets in the host's secret manager.
2. Build the [Dockerfile](Dockerfile). Run `node db.ts` once as a migration job. Start `node api.ts` with HOST=0.0.0.0, the platform PORT, EVAL_ENABLED=true and LOCAL_DEMO=false. Run `node worker.ts` from the same image as an always-on private service. Two workers can share the queue. Do not run the simulator against evaluator data.
3. Serve HTTPS, allow unbuffered event streams, disable sleep and monitor /health. Keep GOOGLE_MAPS_ENABLED=false, GOOGLE_ROUTES_DAILY_LIMIT=0 and both Maps keys unset. The local classifier needs no provider key. Verify service availability through January 31 and monitor credits separately.

## Vercel entry point

From a clean clone with dependencies installed, run `PUBLIC_API_ORIGIN=https://your-backend.example node scripts/build-site.mjs` then `npx vercel --cwd site --prod`. The build publishes a client-side fleet simulation at /, the most recent completed report at /benchmark, and rewrites for /api, /health and /docs. Without PUBLIC_API_ORIGIN only the simulation and report are available. Run `node scripts/check-city.mjs` after building to test the published fleet assets. Use Node 24 or newer. The public bundle excludes credentials, local simulator controls and city tokens. Submit only a URL that actually serves the API contract.

### Optional demo support

Set ANTHROPIC_API_KEY as a sensitive Vercel production environment variable and redeploy. Never prefix it for client use or copy environment files into site/. The Vercel function at /api/demo-support accepts five simulated stages and four intents. The UI sends neither typed text nor coordinates to Claude. Responses can be cached at the edge for a day. Each warm instance permits 20 upstream attempts across its lifetime. Cold starts and parallel instances have separate budgets. Set a provider spending limit for a hard ceiling. Without the key or on failure, local support still works. The authenticated Railway support endpoint is independent.

Run `node --test server/demo-support.test.mjs` for offline checks. Google Maps links share a synthetic position with Google only when opened. The public map needs no Google credentials.

## Release checks

- From a signed-out browser verify the public repository, /health, /docs and /docs/json. Test the exact evaluator actor payload in the README and inspect token roles.
- Create and replay an order, reject an unpaid transition and forged signature, then sign the exact payment bytes with the configured evaluator key. Advance through READY, offer, acceptance and delivery. Verify a second customer cannot subscribe. Check that the SSE connection delivers multiple updates before it closes.
- Review GitHub Actions and benchmark evidence separately. Keep real commit dates. The brief asks for commits across five days. Do not represent a single day's pushes as five days of history.
- Only the participant can attest to understanding the code. Submission locks links.

Run `node scripts/check-live.mjs` with PUBLIC_API_ORIGIN set to the HTTPS evaluator origin and PAYMENT_WEBHOOK_SECRET injected securely. It creates one synthetic order, verifies the payment gate and replay protection, accepts dispatch, checks a moving authenticated stream and finishes delivery. Use a quiet isolated environment to avoid competing riders near the test pickup.

## Production recovery through 31 January 2027 (IST)

The [availability workflow](https://github.com/aashutoshk-cpu/tomato-live/actions/workflows/availability.yml) runs on GitHub-hosted runners every 30 minutes. Schedules can be delayed. It checks the dashboard, health, OpenAPI and empty order validation. Only a failing API path triggers direct Railway checks. No map or model requests are made.

Set these [repository secrets](https://github.com/aashutoshk-cpu/tomato-live/settings/secrets/actions) separately. Missing secrets leave monitoring and incident alerts enabled.

- TOMATO_RAILWAY is a Railway production project token for tomato-live. The job redeploys only the API service with image reuse requested. It never restarts or redeploys Redis or PostgreSQL.
- TOMATO_VERCEL is a token scoped to the tomato-live Vercel project with deployment access. The job redeploys the ready production build.

Three consistent failures trigger a cooldown check against GitHub job history and a final live probe. Allow at most one attempt per provider in a rolling 24 hours. Dependency-only failures, mixed diagnostics and unavailable credentials go directly to an assigned GitHub issue. A successful check closes the bot-created incident. Enable GitHub assignment and mention notifications. Run `node --test scripts/availability.test.mjs` to simulate incidents offline. Revoke recovery credentials after the window closes and remove both repository secrets.
