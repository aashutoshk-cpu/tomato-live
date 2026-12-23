# Tomato Live

[Interactive Bengaluru dashboard](https://tomato-live-steel.vercel.app) · [Customer tracking](https://tomato-live-steel.vercel.app/#customer) · [GPS benchmarks](https://tomato-live-steel.vercel.app/benchmark#soak) · [CI runs](https://github.com/aashutoshk-cpu/tomato-live/actions) · [Rubric review](REQUIREMENTS_REVIEW.md) · [City-scale roadmap](ARCHITECTURE.md#city-scale-roadmap)

**[Live evaluator API](https://tomato-live-steel.vercel.app/docs)** · [Health](https://tomato-live-steel.vercel.app/health) · [OpenAPI JSON](https://tomato-live-steel.vercel.app/docs/json)

Use `https://tomato-live-steel.vercel.app` as the base URL. Vercel forwards API requests to Railway. The API and dispatch worker share one app instance with private connections to PostgreSQL and Redis. Use synthetic data only. The public dashboard runs a simulated fleet in the browser. Select **Customer view** for an active route or search by order number. Choose 1×, 6× or 15× to change the pace. ETA is in simulated minutes. The public benchmark is recorded. Load generation stays local.

The build computes 300 routes from the [Bengaluru street graph](data/README.md). Each rider repeats a three-order loop. The simulation and intent classifier run in the browser and never write to evaluator data. Order IDs are demo slots reused across loops. The local demo remains connected to Redis, Postgres and authenticated event streams. To exercise the actual hosted backend, use the API docs above.

In Customer view, tap **Where is my order?** for instant local support. Claude can refine the answer using just a status and intent category. The browser adds the simulated ETA. **ETA?** always runs locally. Use **Rider on Google Maps** to open the current simulated position in a new tab. That snapshot stays fixed while the embedded OpenStreetMap view continues moving.

A dispatch API and independent workers for the India AI Open backend exercise. The simulator signs mock payments, moves riders, accepts offers, and checks completed assignments. The optional local dashboard runs alongside the API. Start with [architecture](ARCHITECTURE.md), [deployment and evaluator checks](DEPLOYMENT.md) or the [AI usage log](AI_USAGE.md).

## Run locally

Use Docker Compose v2. Generate a private environment once in a fresh checkout.

```sh
cp .env.example .env
node --input-type=module -e 'import fs from "node:fs"; import crypto from "node:crypto"; fs.writeFileSync(".env", fs.readFileSync(".env","utf8").replace(/^(JWT_SECRET|PAYMENT_WEBHOOK_SECRET|ADMIN_PASSWORD)=$/gm, (_, key)=>key+"="+crypto.randomBytes(32).toString("hex")), {mode:0o600})'
docker compose up --build -d --scale worker=2
curl http://127.0.0.1:3000/health
docker compose exec api npm run sim
```

Use `docker-compose` if installed standalone. Open [Swagger UI](http://127.0.0.1:3000/docs) or [the schema](http://127.0.0.1:3000/docs/json). The local database uses a development password inside the Compose network. Only the API binds to loopback. Use dedicated databases with no other active riders during verification.

For a native install use Node 24.2+ with TypeScript stripping, PostgreSQL 17 and Redis 7+. Set DATABASE_URL and REDIS_URL in .env along with the generated secrets. Run `npm ci`, `npm run check`, `npm run migrate`, then `npm start` and `npm run worker` in separate terminals. Start additional workers the same way.

## Test actors and requests

With EVAL_ENABLED=true, POST /api/eval/actors returns 12-hour bearer tokens. Each restaurant has the same fixed meal. All restaurants start at the supplied coordinates. Riders become eligible after their first ping.

```json
{"customers":1,"restaurants":1,"riders":2,"near":{"lat":12.9716,"lng":77.5946},"rider_capacity":2}
```

Use the relevant token in Swagger Authorize. For an admin token POST /api/auth/login with a password field matching ADMIN_PASSWORD. Omit that variable to disable admin login. Disable evaluation outside an isolated test deployment. There is no public registration flow.

1. As customer POST /api/orders with a fresh Idempotency-Key and the following payload, replacing the placeholder. One meal costs 45000 paise.

   ```json
   {"restaurant_id":"<uuid>","items":[{"item_id":"meal_1","quantity":1}],"dropoff":{"lat":12.98,"lng":77.60}}
   ```

2. Sign the exact JSON bytes of `{"id":"event-1","type":"payment.succeeded","data":{"order_id":"<uuid>","amount":45000}}` as in [client.ts](client.ts). POST /api/payments/webhook with X-Signature set to `t=<unix seconds>,v1=<hex HMAC-SHA256 of t.rawBody>` using PAYMENT_WEBHOOK_SECRET. Five-minute tolerance. Replays and mismatches return 409. Use the organizer-provided mock secret only in isolated evaluation.
3. As restaurant POST /api/orders/:id/status twice with `{"status":"ACCEPTED"}` then READY. The worker offers to a rider within 5 km.
4. As rider POST lat and lng to /api/riders/:id/location every five seconds. GET /api/riders/:id/offers and POST /api/riders/:id/offers/:offerId/accept without a body. Advance status to PICKED_UP and DELIVERED.
5. As customer GET /api/orders/:id or stream /api/orders/:id/track with a bearer header and curl -N. Each order.snapshot contains the current state, location, stale flag and eta_minutes. Reconnect for a fresh snapshot. POST /api/support/ask with `{"order_id":"<uuid>","question":"Why is it late?"}`. Admins can GET /api/admin/delays.

## Verification

Run tests against a disposable database with the API running and background workers stopped. The test drives workers directly and changes expiry timestamps. Never run against shared data.

```sh
docker compose stop worker
docker compose exec api npm test
docker compose up -d --scale worker=2 worker
docker compose exec api npm run sim -- 300 120 --track
docker compose exec api npm run sim -- 300 0 --hold --track
```

The simulator defaults to 200 orders, 100 riders and 20 restaurants. Arguments specify order count and issuance window in seconds. A zero window creates a burst. The paced run issues ten orders every four seconds, then drains in-flight deliveries. The simulator uses synthetic loops and accelerated pickup and delivery times. Wait 60 seconds after an interrupted run for old riders to go offline.

Use `--track` to subscribe one customer per order until delivery. Use `--hold` to withhold pickups and deliveries until all orders are ready and every available slot is occupied (or every order is assigned). GPS runs on an independent five-second schedule. These profiles use no Google requests. See the [capacity model](ARCHITECTURE.md#capacity-model-for-the-india-ai-open-brief).

The simulator reports client timings in milliseconds. First offer is the interval from the READY acknowledgement to the first offer creation timestamp, clamped to zero when creation precedes the acknowledgement. This approximates dispatch latency on a shared clock. Tracking measures the age of new GPS samples received by SSE. The first stored fix on assignment is reported separately as initialFixAge in the current simulator. It does not measure every intermediate event. Elapsed time includes final polling and cleanup waits. The database audit requires one released offer per distinct test order.

## Feature status and AI usage

Implemented JWT ownership checks, validation, idempotent orders, payment verification, Redis GEO, a durable SQL dispatch queue, SSE, heuristic ETA, delay tools and per-minute limits. Refunds are recorded as intent only. The optional city simulator supports road routing. The rider route endpoint combines compatible accepted orders, and the worker considers pickup demand when selecting offers. GPS history is not archived.

| Area | Implementation and verification |
| --- | --- |
| M1–M2 | JWT ownership, schema validation, legal transitions and customer-scoped idempotency. See [integration tests](test.ts). |
| M3–M4 | Atomic Redis location updates, a 60-second freshness check, a 5 km search, 30-second offers and unique active reservations. See [worker](worker.ts) and [schema](schema.sql). |
| M5–M6 | Authenticated SSE, dynamic ETA and raw-byte signature verification with replay protection. See [gateway](gateway.ts) and [API](api.ts). |
| M7 | The support handler invokes getOrderStatus, getDeliveryETA, getRiderLocation or classifyDelayReason on authorized data. See [support tests](support.test.ts). |
| G1–G2 | The integration suite races dispatch and acceptance. The default simulator creates 200 orders with 100 moving riders. |
| Bonus | GET /api/riders/:id/route returns a shared pickup and ordered drops for two compatible accepted orders. The worker changes candidate selection and retries under surge. Rate limits return HTTP 429 and Retry-After. See [policy tests](dispatch-policy.test.ts). |

These are implementation claims. Only the organizers can certify live marks. The route planner does not force an assignment or disclose another customer's location to a customer.

Support defaults to a small local naive Bayes intent classifier and deterministic tools. Configure LLM_URL with a full chat completions endpoint, LLM_MODEL and LLM_KEY for model-selected tools. The question goes to the provider. Order facts stay on the server. The response indicates model or local. Model selection was tested with a mock provider only.

Codex read the supplied plan and saved brief, generated the implementation, simulator, tests, workflow and documentation, and ran local verification. Review the code and [architecture](ARCHITECTURE.md) before any walkthrough. No submission has been made.

## Local results on 21 December 2026

Native Node 26.8.1, PostgreSQL 17, Redis, two worker processes and 100 simulated riders with two slots each.

| Run | Delivered | Peak accepted and active | Released rows / distinct orders | Time through drain |
| --- | ---: | ---: | ---: | ---: |
| Burst | 300 | 200 | 300 / 300 | 19.53 s |
| 120-second issuance window | 300 | 36 | 300 / 300 | 125.98 s |

The paced run began while earlier GPS entries could still be fresh. This can affect offer retries and timing. These are local functional checks with accelerated deliveries. TypeScript and both test suites passed. Docker Compose configuration validated. That earlier local run excluded the container build, CI, external LLM and public deployment. See the [release checks](DEPLOYMENT.md) for current coverage.

## Live Bengaluru dashboard

For a native demo, use an empty dedicated PostgreSQL database and dedicated Redis instance. Keep the API on 127.0.0.1. Set LOCAL_DEMO=true and EVAL_ENABLED=true in .env. After migration run these in three terminals.

```sh
npm start
npm run worker
npm run city
```

Open the root URL on the configured PORT. The local dashboard allows viewing simulated orders and issues a customer token for the selected demo order. Never expose demo mode through a public proxy. Do not run integration tests or another simulator against the live demo. Use a fresh demo database for a new city session to avoid picking up unfinished jobs. The simulator uses 12-hour actor tokens.

The rolling 300 orders include deliveries completed within the last minute. Restaurant labels and coordinates are illustrative. The simulator updates 100 riders every four seconds with one assignment per rider. The customer map animates along the road geometry between GPS updates and hides the route until geometry is available. Without Google keys, Leaflet displays OpenStreetMap tiles and the simulator follows the [bundled Bengaluru street network](data/README.md). Map tiles require internet access.

Support predicts one of four order intents locally and reads the authorized order facts. No external AI credential is needed. Optional hosted model settings are documented above.

### Optional Google Maps mode

Use a billing-enabled Google Cloud project. Enable Maps JavaScript API and Routes API. Create separate keys in Google Cloud Credentials and set them only in the ignored .env file.

- GOOGLE_MAPS_BROWSER_KEY is visible to browsers. Restrict to Maps JavaScript API and the exact local website origins including the port and trailing /*.
- GOOGLE_ROUTES_SERVER_KEY stays in the simulator. Restrict to Routes API and your outbound public IP.
- Set Google Cloud quotas before setting GOOGLE_MAPS_ENABLED=true. Restart the API and city simulator together on a fresh dedicated demo database. The worker must use that database too. Reload the browser.

Each accepted assignment requests a traffic-aware DRIVE route with pickup as an intermediate stop. The customer screen shows the initial traffic estimate until the first successful refresh. An open tracking stream marks the order as watched for 12 seconds, renewing every five seconds. The customer page disconnects when hidden. A moving Google-routed delivery with more than two minutes remaining may refresh after five minutes from dispatch or the previous attempt. The simulator requests a traffic-aware route from current GPS through pickup if still needed, then follows the updated route and duration. The timestamp shows when that request began. Failed refreshes leave the previous route intact and consume an attempt. Dashboard polling and support questions do not trigger traffic checks. The simulator limits concurrent requests to six, retries eligible failures once and pauses Google requests for a minute after repeated access denials. GOOGLE_ROUTES_DAILY_LIMIT defaults to 200 attempts per UTC day, including retries and excluding map loads. Resetting Redis can reset this counter. The Google renderer uses DEMO_MAP_ID for local testing.

GOOGLE_TRAFFIC_DAILY_LIMIT reserves 12 of the 200 daily attempts for in-trip traffic updates by default. Dispatch gets the remaining 188. The reservation is limited to one quarter of the total. Set the refresh limit to 0 to disable refreshes. A shared Redis cooldown and two-attempt limit per delivery prevent repeated charges from overlapping viewers or reloads. Refreshes never immediately retry. The initial route planner may retry once.

Idle riders and assignments without a usable Google route follow the local major-road network with a simulated speed. This includes assignments after the daily cap. Local routes have no live traffic and may end at the nearest connected road. The customer screen identifies the ETA source.

To resume a stopped city simulator while its short-lived Redis snapshot is still available, use `node --env-file=.env demo.ts --resume` with the same database and Redis. Keep only one simulator running. Pickup timing for legacy routes without leg durations is estimated from distance.

## Earlier local concurrency verification before shared subscriptions

Isolated native loopback API on arm64 with Node 26.8.1, PostgreSQL 17, Redis and two dispatch workers. Each run used 300 customer identities, 20 restaurants, 100 riders with capacity two, and one SSE subscription per order. Google calls were disabled. The machine also ran the separate city demo.

| Metric | 120-second issuance | Burst with deliveries held |
| --- | ---: | ---: |
| Last READY acknowledgement | 116.016 s | 0.356 s |
| Simultaneous SSE streams at peak | 30 | 300 |
| Stream errors | 0 | 0 |
| Peak accepted assignments | 30 | 200 |
| Maximum observed rider load | 2 | 2 |
| Completed orders / distinct released assignments | 300 / 300 | 300 / 300 |
| Elapsed including drain and timer waits | 130.015 s | 20.017 s |

| Latency in ms | Paced samples | Paced p50 / p95 / p99 | Burst samples | Burst p50 / p95 / p99 |
| --- | ---: | ---: | ---: | ---: |
| Order creation | 300 | 6 / 15 / 16 | 300 | 3 / 4 / 6 |
| GPS write | 2600 | 10 / 18 / 19 | 400 | 7 / 14 / 15 |
| First offer including capacity waits | 300 | 56 / 97 / 109 | 300 | 87 / 8458 / 8466 |
| GPS to SSE | 500 | 271 / 521 / 527 | 400 | 330 / 485 / 497 |

At the burst barrier 200 orders had accepted riders and 100 remained waiting. All drained after release. The burst first-offer p95 includes the intentional capacity hold and exceeds the plan's two-second target for available supply. The paced run met the four proposed p95 targets. This is a short local exercise with accelerated deliveries and synchronized GPS writes. It does not establish sustained production capacity or performance over a public network.

With both workers stopped, the isolated integration test passed the contention, stale rider, late acceptance, idempotency, ownership, webhook, tracking and release checks. That test preceded public deployment.

## Event-driven tracking and admin metrics

Run `npm run migrate` before starting or upgrading the API. The migration adds notification triggers for committed order and offer changes. Existing deployments need a restart of the API and dispatch workers. For the local demo open Overview. The customer screen stops refreshing fleet data while subscribed. Admin clients refresh every 2.5 seconds. Concurrent dashboard requests share one city snapshot for one second and a dispatch aggregate for two seconds.

`GET /api/admin/metrics` requires an admin JWT. The loopback demo includes the same counters in its local city response.

- Viewers counts distinct authenticated identities with an open tracking connection on this API process. Streams counts connections, including multiple tabs. Peak streams is the high-water mark since process start. Updates/s measures snapshot writes over a rolling ten-second window, excluding heartbeats. Connected means the order and GPS listeners are ready.
- Waiting counts ready orders without a live offer. Offered counts pending reservations until the worker expires or assigns them. Assigned includes trips before and after pickup. Oldest wait measures time since READY for the oldest currently waiting order. Dispatch counts cover the shared database.
- Tracking reads counts SQL snapshot reloads inside the gateway. It excludes initial authorization, dispatch queries, admin aggregates and unrelated requests.

On an isolated migrated database with EVAL_ENABLED=true, LOCAL_DEMO=false, ADMIN_PASSWORD configured identically on client and API, a single API process and two workers, run the following profiles independently of the live dashboard.

```sh
npm run sim -- 1000 0 --sustain
npm run sim -- 300 0 --hold --track
```

The sustained profile creates one authenticated customer per order, 20 restaurants and 500 riders at capacity two. It holds all assignments for 30 seconds, verifies the live counters, requires at least five new GPS samples per customer, checks that GPS alone causes no additional tracking SQL reads, and audits release and disconnect cleanup. The saturated profile instead limits 300 orders to 100 riders. These are local API clients with synthetic GPS and accelerated delivery. Neither profile calls Google.

### Shared-subscription results, 22 December 2026

Local arm64, Node 26.8.1, PostgreSQL 17, Redis, two workers and one API. Three isolated 1,000-customer runs completed. Each held 1,000 assigned orders for 30 seconds with 6,000 snapshot writes and zero incremental gateway order reloads during the hold. Initial authentication and status changes still use SQL. The last run finished in 45.017 seconds with zero stream errors, 1,000 distinct released assignments, maximum observed load two and zero remaining subscriptions.

| Final 1,000-customer run | Samples | p50 ms | p95 ms | p99 ms |
| --- | ---: | ---: | ---: | ---: |
| Order create | 1,000 | 4 | 11 | 39 |
| GPS write | 4,500 | 44 | 75 | 80 |
| First offer | 1,000 | 62 | 103 | 137 |
| Live GPS to SSE | 8,000 | 30 | 56 | 58 |
| Initial location age | 1,000 | 1,398 | 2,069 | 2,611 |

GPS write p95 was 145 ms before combining rate limiting with ingestion, then 104 and 75 ms on the repeated runs. The 100 ms engineering target is not guaranteed. A separate 300-order saturation run held 200 assignments and queued 100 orders. All 300 completed once, with no stream errors. The p95 time to first offer was 8,587 ms including deliberate capacity waits. Live update p95 was 14 ms while the first stored fix was up to 4,810 ms old at p95. Eight automated tests passed, including a shared two-tab subscription, permission checks and late acceptance. These are short synthetic loopback measurements, not a production capacity guarantee.

### Dashboard load test

Open **Load test** in the local dashboard or visit `/load-test` directly. The dedicated page never loads a map SDK. Start launches a fresh socket-only PostgreSQL and Redis instance, a loopback API on an automatically assigned port, two workers and the configurable simulator. The runner uses an allowlist of environment variables, fresh secrets and Google routing disabled. No live data, API keys, map loads or routing quota are needed. A separately running city simulation continues independently under its own quota.

Use the native local demo as a non-root user with Node, initdb, postgres and redis-server on PATH. The minimal API container lacks the database executables. The controls are loopback-only in LOCAL_DEMO mode. POST controls require a same-origin request and a custom header. Only one run per dashboard server is allowed. The server retains the most recent sample and activity history in memory until another run or server restart. Stop ends the isolated processes. The watchdog accounts for the order window and the number of delivery waves required at the selected capacity. Closing the browser tab does not cancel a run.

Choose **Original brief** for 300 orders over 120 seconds with 100 riders. It assumes one customer per order and two slots per rider. **1,000 viewers** uses 1,000 customers, 1,000 orders, a ten-second ramp and 500 riders with two slots each, then holds every subscription open for 30 seconds.

Edit any preset to customize users and orders (1–1,000 each), riders (1–10,000), capacity (1–10 orders per rider) and duration (1–600 seconds). Duration controls the order arrival window. Setup, optional peak hold, remaining deliveries and verification take extra time. Hold requires a rider slot for each order. Without it, deliveries proceed during the ramp and measured concurrency may be lower than the user count. Orders rotate among customers, each of whom tracks 1–150 orders to stay within the API rate limit. Each order opens a separate tracking stream.

Latencies are cumulative milliseconds. Samples update every second and the dispatch aggregate is cached for two seconds, so short peaks may be missed. The last local verification took 55 seconds with 1,000 deliveries, zero stream errors, a 63 ms live tracking p95 and an unchanged local Routes counter. Stop was separately exercised during ramp-up.

### Rider GPS and Redis

In **Load test**, choose **1,000 riders**, **5,000 riders** or **10,000 riders**. Each preset creates 300 orders for 300 customers over 120 seconds. All authenticated riders send changing synthetic coordinates to the location API in synchronized waves starting at zero and every five seconds through delivery drain. The same riders also poll for offers. Each full wave represents five seconds of traffic, averaging 200, 1,000 or 2,000 GPS writes/s respectively. The total simulation includes a final partial or idle interval. Polling and the client simulator share the local machine with the servers.

The Redis panel samples the isolated instance through its private Unix socket. It reports GEOADD counts and command deltas per elapsed second, process CPU relative to one core, allocator memory, resident memory (RSS), clients and evictions. Peak rates use intervals of at least 800 ms. Used memory peak comes from Redis and RSS peak is sampled. Final values are retained before cleanup. The simulator compares acknowledgements, GEOADD count and completed waves times rider count, and checks that all riders are still fresh.

GPS API latency measures the full client request. Redis PING includes time waiting for the simulator event loop and socket. Mean GEOADD is Redis server time for the spatial update alone. Functional verification checks correctness independently of the engineering plan's GPS p95 target of under 100 ms. No map SDK or routing provider is used by this page or its sandbox.

### Reproducing the fleet comparison

Use the native local dependencies described above. Open the Load test page, select **1,000 riders**, and start the run. The Engineering targets panel compares client p95 with the recorded 22 December baseline only when all scenario settings match. Expand API profile to inspect server timing and the queue at order creation. Run the controls sequentially on the same machine to avoid competing for CPU.

- `node load-runner.ts --fleet-control` uses the optimized server with the original shared fetch client. It prints a final JSON sample and uses the same 300-order, two-minute preset in a fresh sandbox.
- `node load-runner.ts --integration` runs the race and authorization tests in a disposable sandbox with background dispatch stopped.
- `npm run check` and `node --test google.test.ts support.test.ts load-config.test.ts redis-sample.test.ts` check types and focused units.

Neither isolated runner inherits Google keys or live database credentials. See [the results and limitations](REQUIREMENTS_REVIEW.md).

### Fleet comparison

The three columns use the same customer count, orders, capacity, order window, zero hold, offer polling logic and two-worker setup. Only the rider count changes. The simulator calls the actor endpoint in groups of up to 1,000 before starting the clock. Every five seconds it starts a request for each rider using synthetic coordinates. Timings include connection pool waits and response parsing. The GPS server row covers only the interval inside Fastify. The Redis wait row includes Lua execution and API event-loop scheduling. PING measures a separate round trip from the simulator. These metrics have different start times.

The recorded local runs are in [data/fleet-results.json](data/fleet-results.json). They contain aggregate metrics only. A running preset temporarily shows live data in its column. Only a verified run with matching parameters replaces that column in memory. Restarting the API restores the recorded results. Custom scenarios keep their own live metrics and never overwrite the comparison. The one-thousand-rider baseline predates explicit deadline counting. Its maximum start delay plus the slowest burst duration is below five seconds, proving zero missed deadlines.

### Distributed GPS comparison

Open **Load test → Distributed GPS latency**. Select **5,000 riders** or **10,000 riders** and pick a GPS schedule before starting. Use the same preset for each schedule to keep the order workload fixed. Custom settings show current metrics without replacing the reference columns. Completed matching runs update the comparison in memory. Restarting the dashboard restores the checked-in snapshots from `data/fleet-results.json` and `data/distributed-results.json`.

- **Single** uses one simulator, one API process and synchronized starts.
- **Burst** uses four generator processes with paired GPS API processes. Every rider is due at the same time each cycle.
- **Staggered** uses those same processes and assigns each rider a fixed offset in 50 ms increments. Each rider keeps a five-second interval. This requires control of client scheduling and does not demonstrate synchronized burst capacity.

Request p95 runs from HTTP initiation through parsed acknowledgement. Scheduled p95 also counts delayed starts, including generator contention. Socket time includes the client's event loop and connection pool. Server latency ends inside the route handler. Redis wait includes the API process resuming after the write. These overlapping percentiles cannot be added or subtracted to derive other stage timings. A late cycle means the coordinator finished collecting a wave after the next five-second boundary. Counts and percentiles update at completed wave boundaries.

The generators, API replicas, order API, dispatch workers, Redis and PostgreSQL share one local machine. Results include startup and loopback overhead and exclude wide-area network latency. The GPS schedule selector changes only the isolated simulator.

#### Run a synchronized pipeline test

Select a fleet preset and **Synchronized pipeline** on the load-test page. Compare the **Burst** and **Pipelined** columns for the same five-second synchronized workload. Expand **Scheduled p95 by synchronized wave** to see every cycle including startup. The pipelined profile uses four Redis shards and four or six API/generator pairs on the same host. It issues separate authenticated HTTP requests on preconnected sockets, with queued requests timed from the common start. The socket assignment metric is unavailable for preconnected sockets. This profile measures a local fleet gateway with reusable connections. Independent cellular connections would have different latency.

#### Synchronized batches

Select **Synchronized batches** for a trusted fleet gateway simulation. This is a separate isolated endpoint. The same riders generate a fresh position at the common five-second deadline. Each generator groups up to 100 distinct riders into a POST. Each generator sends fixes for a single shard. The exact number of POSTs depends on how rider UUIDs distribute across shards. The isolated controller issues a short-lived fleet service JWT scoped to the exact ordered roster. Enrollment verifies all rider tokens. Each wave verifies the service grant and looks up the session in PostgreSQL. Re-enrollment rotates the session and epoch. Revoking a session retires the service grant, so the controller must issue a new grant to restore access. Each fix retains freshness and rate checks, spatial indexing, publication and an individual acknowledgement. Setup is shown separately and sends no locations. The simulator measures latency for every fix through parsing the corresponding response, including time spent forming groups. Only synthetic credentials enter this local endpoint. Production clients continue using individual location requests.

The comparison shows synchronized modes next to the staggered reference. The pipeline uses four Redis instances. Batches use one per generator/API pair, four at 5,000 and six at 10,000. Inspect the generator count and request count for each run before comparing throughput. The per-wave view reports a separate p95 for each wave. Overall p95 is calculated over every ping from all generators, including the first wave. Percentile histograms accumulate as waves complete.

### Recover an interrupted city demo

For an expired local roster, confirm the API and worker are running and the prior simulator is stopped. Run `GOOGLE_MAPS_ENABLED=false GOOGLE_ROUTES_DAILY_LIMIT=0 node --env-file=.env demo.ts --resume --recover` in the dedicated demo workspace. This uses the existing actor records, current orders and assignments, rebuilding missing map positions from local roads. Display numbers can change after the Redis snapshot expires. An incomplete or ambiguous database stops recovery. Omit the two Google overrides only when live routing and its quota usage are intended.


#### Testing shard failures and GPS replay

Run `node load-runner.ts --integration` and `node load-runner.ts --faults` from the project root. Both create disposable databases with Google Maps disabled. The second command starts two GPS replicas and two Redis shards, drops a committed HTTP response, pauses one shard, disconnects a subscriber, and restarts the secondary from a saved snapshot. Connection errors during the deliberate shutdown are expected. The test checks recovery separately on each replica using `/health`.

A 250 ms Redis reply deadline bounds each dispatch lookup. Incomplete searches defer the order by one second. Tracking uses the assigned rider's shard and can return a stale location state while it is unavailable. Location batches include the source timestamp and a positive integer sequence for each rider. Redis checks the session epoch and sequence atomically before changing location, rate counters or publishing. Identical retries return `duplicate`. An older version returns `stale`, and a different payload at the same version returns `conflict`. The client retries an ambiguous response or a `retryable` shard failure twice, alternating replicas with the same payload. A duplicate acknowledges a prior commit and does not refresh its timestamp.

The session lifetime is at most 15 minutes. Redis retains each rider's latest version for 20 minutes. Recovery assumes that the shard retains the latest committed watermark. A cold restore with data loss needs fresh grants and recovery of version state before replay. Revocation blocks subsequent authorizations. Already authorized writes may finish.

### Local 30-minute GPS contention test

Run `npm run soak` from the project root with the same local prerequisites as the load dashboard. On macOS, `caffeinate -i node soak.ts` keeps the machine awake. This intentionally keeps half of the logical CPUs busy with worker threads until the test finishes. Run only one instance at a time. A 20-second rehearsal via `node soak.ts --smoke` exercises credential renewal and writes a separate report.

The local dashboard at `/load-test#soak` reads the latest full run from `data/soak.json` via the loopback-only `/demo/soak` endpoint. A new full run replaces that file. The web form keeps its 600-second limit. The runner starts disposable services without Google credentials and disables Maps and Routes. It sends 360 synchronized waves at five-second intervals, with 10,000 moving riders per wave and 300 orders spread across 30 minutes. The six generators, API replicas and Redis shards share the same host. Fleet grants rotate between waves at the ten- and twenty-minute boundaries.

Each latency starts at the scheduled wave time and ends at the batch acknowledgment. Pooled nearest-rank percentiles include generator delays and retries. Each minute covers 12 consecutive waves. The strict 100 ms check counts raw observations at or above the threshold, independent of display rounding. CPU is time-weighted across report intervals, including setup. Completion indicates that the workload and integrity checks finished. Latency is assessed separately.
