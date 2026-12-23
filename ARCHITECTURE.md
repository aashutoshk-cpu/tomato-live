# Tomato Live architecture

```mermaid
flowchart LR
  C[Customer] -->|JWT| A[Fastify API]
  R[Rider] -->|GPS and offer decisions| A
  K[Restaurant] --> A
  P[Mock payment provider] -->|Signed bytes| A
  A --> D[(PostgreSQL)]
  A --> G[(Redis GEO and TTL keys)]
  W[Dispatch workers] -->|Claim due rows and reserve slots| D
  W -->|Nearest fresh candidates| G
  D -->|Committed order and offer IDs| A
  G -->|Rider notifications| A
  A -->|Shared SSE snapshots| C
  A -->|Optional question only| M[Tool selection model]
```

## Data and transaction boundaries

- Actors carry role, pickup coordinates or rider capacity. Capacity is fixed when seeded. A verified token binds the actor to each operation.
- Orders reference a customer and a restaurant. A unique customer/key pair identifies a creation request. JSONB equality ignores object key order. The conflict update returns the immutable creation fields only for matching requests. The API reconstructs the original PLACED response even after payment.
- A unique provider ID on the order represents a single successful payment. An atomic update checks amount and unpaid state. A simultaneous cancellation either sees the payment or causes the payment handler to record a refund request.
- A customer can cancel PLACED, a restaurant can cancel PLACED or ACCEPTED, and an admin can cancel through READY. No cancellation after pickup. Status changes lock the order before checking ownership and state. Cancellation and delivery release the live offer in that transaction.

## Dispatch and failure recovery

The indexed due timestamp on orders is the job queue. READY writes it in the status transaction. A worker locks one due order with FOR UPDATE SKIP LOCKED. A crash rolls uncommitted work back and leaves the job visible. This keeps the queue and order in one database and avoids a separate broker and outbox relay. Idle workers poll every 100 ms.

The worker expires any overdue pending offer. Redis returns riders in increasing distance. SQL filters out full riders and ranks untried candidates first. After exhausting those, it revisits the least recently tried candidate. A missing GPS key disqualifies a rider. If nobody qualifies the order remains due for retry after a second.

Each offer holds one numbered slot chosen from 1 through capacity. Two partial unique indexes protect active rows. The first permits only one pending or assigned row per order. The second permits only one such row per rider and slot. Slot bounds come from the worker's generate_series query, so direct database inserts must be restricted. Concurrent slot conflicts skip the insert and the worker tries another candidate. A transient collision can delay use of a second free slot.

Acceptance locks the same order, checks rider freshness and conditionally changes pending to assigned using the database clock. At or after 30 seconds the update fails even if cleanup is late. The original reservation remains occupied until the worker runs. Acceptance removes the queue deadline. Loss of GPS after acceptance keeps ownership intact.

## Tracking, support and limits

A Redis script compares device timestamps and updates GEO, server heartbeat and the 60-second GPS key together. A periodic sweep removes stale spatial entries. Memory tracks current riders. Redis and SQL have no common transaction, so a rider can go offline immediately after a freshness check.

The API checks the role and ownership of each SSE connection before sending data. Each API process shares one topic and cached order row per watched order. One PostgreSQL connection from the pool stays on LISTEN. Triggers notify the order ID after status, payment or offer changes commit. Each affected topic refreshes its SQL row, computes one snapshot and distributes it to all viewers. Simultaneous invalidations may coalesce. Readers receive current state, not a durable event log.

The GPS Lua script enforces the per-rider limit and publishes the rider ID after accepting a fix. A dedicated Redis subscriber maps that rider to watched assignments. GPS events use the cached order row and fresh Redis position, avoiding SQL reads. The local simulator allows 100 ms for its companion route data to arrive. One timer per active order handles stale GPS. A shared ten-second heartbeat expires tokens and updates time-sensitive estimates for unassigned orders. Slow connections that still have backpressure on the next write disconnect. Disconnecting the last viewer clears the topic and rider mapping.

A PostgreSQL listener reconnect invalidates active order rows. Redis reconnect triggers position recovery. If a notification path is down, new subscriptions return 503 until ready. Clients reconnect for a fresh snapshot. Use session affinity for a database proxy carrying LISTEN. The API process keeps one subscriber per source regardless of viewer count. Every replica receives the notifications. For a much larger fleet partition events by city or region.

Distance uses Haversine multiplied by 1.3 at 20 km/h. Preparation starts with a 15-minute allowance. Stale assignments suppress ETA. Delay reasons describe observed waits without speculating about traffic.

Support binds tools to one authorized snapshot and accepts only named calls with empty arguments. Model prose is ignored. Rules handle unavailable providers. The admin delay query examines the oldest 500 open orders.

Redis fixed windows limit order creation to 150 per customer per minute, support to 15, location to 60 per rider and acceptance to 120. Actor provisioning and admin login use IP limits of 30 and 10 respectively. These counters allow bursts across minute boundaries. For deployment isolate evaluation, set strong secrets, terminate TLS, disable proxy buffering for SSE and monitor worker progress separately from API health.

## Capacity model for the India AI Open brief

The assessment tests the API. The optional city dashboard runs a separate rolling simulation with one slot per rider and GPS every four seconds. Use the isolated simulator for the assessment workload. The two fleets must not compete for the same orders.

| Workload | Derived load | Interpretation |
| --- | --- | --- |
| One city, 50,000 orders per day | 0.58 creates/s on average | Daily order count gives neither peak traffic nor unique users. |
| 300 orders in 120 seconds | 2.5 creates/s, ~4.3 times the daily mean | The local profile issues bursts of ten every four seconds. Payments and state changes add requests. |
| 100 riders sending GPS every 5 seconds | 20 writes/s on average | Also test all 100 updates arriving together. At 5,000 riders the same interval gives 1,000 writes/s. |
| 100 riders with two slots each | 200 simultaneous reservations or assignments | When 300 are ready together and no slots have been released, at least 100 wait. Pending offers count toward capacity. |
| 1,000 tracking viewers | Former 750 ms polling would schedule roughly 1,333 reads/s | Now one access check per connection, followed by order reads on change or recovery. GPS alone causes no SQL reads. |

At 2.5 orders/s, 200 slots can keep up indefinitely only if mean slot occupancy is at most 80 seconds, ignoring variance, travel constraints and unavailable riders. The evaluation lasts two minutes. With a hypothetical 20 minutes of occupancy, the daily mean alone implies about 694 occupied slots and a theoretical minimum of 348 two-slot riders. Real requirements depend on peaks, location, batching compatibility, idle time and cancellations. A second slot does not implement the bonus of a shared two-order route.

### What to monitor as traffic grows

1. Measure READY-to-first-offer time separately from time spent waiting for a free rider. Track pending, expired, assigned and released slots, oldest waiting order, and unique-index conflicts. Add workers when jobs wait despite available riders. Keep the database connection budget bounded across processes.
2. The worker tries up to 64 nearest untried candidates inside 5 km first. When the first 64 provide no match, it searches the full radius to preserve retry ordering and avoid missing free riders. Track how often that second query is needed in saturated zones.
3. Monitor active topics, viewers per topic, update rate and slow consumers. Measure GPS acceptance to browser receipt, with the sample interval reported separately.
4. The optional Maps budget is local to the demo. A 200-attempt daily cap with 12 reserved for traffic allows at most 188 dispatch calls, or 0.376% of 50,000 orders before retries. The assessment API uses the heuristic ETA independently of Google. Never block assignment on a map provider.

## Walkthrough checks

| Question from the brief | Implementation | Verification |
| --- | --- | --- |
| How can parallel workers avoid double assignment? | Workers claim different due orders with row locks. PostgreSQL enforces a single active offer per order and a single reservation per numbered rider slot. Accepting a pending offer changes its state in place. | `test.ts` races eight dispatch calls, then sends 50 simultaneous accepts for one offer. One must succeed and 49 must return 409. A separate race contests two slots across ten orders. |
| What happens if a rider accepts after the timeout? | The database compares expiry with its current clock inside the conditional update. Even if a worker has not expired the offer yet, acceptance fails. The worker processes the due order and prioritizes the next untried fresh rider. | `test.ts` forces the deadline into the past, checks the rejection and verifies the next offer. |
| How do location writes scale? | A Redis script updates the GEO index, heartbeat index and expiring latest fix atomically, checking event order. The worker checks freshness even if the GEO sweep has not run yet. | `sim.ts` submits 100 concurrent fixes every five seconds. `test.ts` checks older device fixes, the expiry bound and an indexed but stale rider. |

The saved brief awards 20 points for dispatch under concurrency, 15 each for order correctness and tracking, and 10 each for API/auth, locations, payments, grounded support and engineering. The engineering plan's latency goals are internal targets. The brief specifies no latency percentiles. Rate limiting is the implemented bonus candidate. The walkthrough is half the final score and requires explaining the code and trade-offs independently.

## Burst handling and profiling

The offers endpoint collects authenticated reads in a two-millisecond window, passes distinct rider IDs to one parameterized PostgreSQL query and groups rows by rider. Duplicate requests can share results. Responses exclude the grouping key. No result survives the batch. A poll is advisory and the accept transaction still locks and verifies the reservation and expiry. This prevents a synchronized fleet poll from putting one database request per rider in front of order inserts.

The API uses the JWT plugin's bounded verification cache (4,096 tokens, 30-second cache TTL). Role, path ownership and rate limits still run on every request. Redis loads the existing atomic GPS program once. A confirmed NOSCRIPT response after restart or cache eviction triggers a reload. Ambiguous network errors propagate without replaying the write. The per-rider counters, sample ordering, GEO update and notification stay in one operation.

The local simulator issues one promise per rider at each five-second boundary. Dedicated keep-alive agents allow 128 active location sockets and 48 offer sockets. The GPS stopwatch starts before socket acquisition. Connections waiting in the agent count toward client latency. One thousand simulated riders therefore do not imply one thousand open GPS sockets. The API and SSE protocol remain unchanged.

Only the isolated API records the profile in its authenticated admin metrics. Server time is Fastify request elapsed time through response. GPS Redis time includes waiting for the Node event loop. SQL time includes pool checkout. Maximum observed PostgreSQL queue length is sampled immediately before order creation queries. The simulator also samples event-loop delay. Percentiles describe separate distributions and should not be subtracted to estimate per-request overhead.

### Isolated distributed GPS measurement

For distributed profiles the coordinator partitions authenticated actors into four non-overlapping ranges. Each child owns its HTTP agent, uses a paired loopback Fastify process and receives an absolute due time for each wave. The order simulator retains offer polling and customer streams. All processes use the same sandbox Redis and PostgreSQL for a run. Only the order API starts the event gateway. The dedicated location replicas run the normal JWT, validation, rate limiting and atomic Redis write path, returning timing fields only under isolated profiling. The verification cache can retain all 10,000 distinct rider tokens during repeated requests.

Each generator reports individual observations over IPC. The coordinator computes nearest-rank percentiles across the combined observations, rounding up to milliseconds for client timing and hundredths of a millisecond for server and Redis timing. Only verified fleet runs enter the dashboard comparison. The single-generator baseline predates scheduled-send and socket instrumentation. Missing observations appear as dashes.

### Synchronized HTTP pipeline

The pipeline profile uses 4 paired generator and API processes through 5,000 riders and 6 pairs above that. During setup each generator opens 12 local TCP connections. Each five-second wave uses a single absolute due time across processes. The coordinator can notify generators 200 ms early to avoid interprocess scheduling jitter. Generators wait until the deadline before computing coordinates or writing. Each request retains its own URL, bearer token, payload, status and response. Up to 16 HTTP/1.1 requests are in flight per connection. All later requests include the wait behind the first requests in both wave and scheduled timing. A malformed response, failed GPS update or interrupted socket fails the trial. No replay occurs.

The location API uses the registered JWT verifier directly for static-secret bearer tokens. It still validates ownership, role and coordinates. A per-store queue groups up to 64 updates per Lua invocation, with one result per location. The script checks the rate and freshness of each rider and performs GEOADD, expiring SET, ZADD and PUBLISH before acknowledging. The sandbox launches four socket-only Redis processes for a pipelined run, choosing a shard by the first byte of the rider UUID. Each worker searches all shards, merges by distance and applies the capacity and retry rules in PostgreSQL. Tracking subscribes to every shard and reads the authoritative rider shard. Single-store deployments keep their existing keys and Redis connection. Shard count stays fixed for the life of each sandbox.

Redis write and active rider counts are summed across stores, GEOADD cost is weighted by calls and CPU percentages are summed relative to one core. Sum of individual peak memory figures is an upper bound on simultaneous peak memory. PING measures a parallel round trip to all stores. The sandbox verifies that every rider is present, every requested update has a matching Redis write and each order is delivered once.

### Local fleet batch endpoint

Only isolated GPS replicas expose `POST /api/fleet/enroll`, `POST /api/fleet/locations` and `POST /api/fleet/revoke`. Each group of up to 100 distinct riders gets a dedicated service JWT scoped to a SHA-256 digest of the ordered UUID list. Enrollment verifies each rider JWT, caps the session at the earliest credential expiry or 15 minutes, and persists a shared session in PostgreSQL. All replicas check the current session, scope, expiry and revocation before accepting a batch. Re-enrollment rotates the opaque session ID and allocates a higher epoch. Revocation disables the grant. Authentication and enrollment precede the first GPS deadline.

Each batch is partitioned by Redis shard and uses one Lua invocation per partition. A fix includes a source timestamp and sequence. The script fences old epochs, rejects older sequences and detects conflicting retries. Identical retries acknowledge the prior commit without extending freshness. The version record lasts 20 minutes and the GPS record lasts 60 seconds. Replies preserve input order and include ID, sequence, outcome and Redis wait. Shards commit independently. On ambiguous network failures or retryable outcomes the generator replays the same request up to twice across replicas. The scheduled latency includes retries. The server and shard timings describe the final acknowledged attempt. The request count per cycle is the planned batch count before retries.

Dispatch waits up to 250 ms per Redis operation and defers an incomplete ranking for one second. PostgreSQL keeps the unique offer and slot constraints. Each tracking topic refreshes on reconnect of its assigned shard. A degraded shard leaves healthy subscriptions available. See [the fault suite](faults.test.ts) for recovery checks and [the review](BACKEND_REVIEW.md) for the scope of these guarantees.

The coordinator merges fixed-precision histograms at wave completion. It keeps one scheduled p95 per wave for the dashboard and retains no raw token or coordinate history in the benchmark snapshots.

### Fleet latency profiling

The isolated GPS service measures validation from Fastify request arrival through authentication and body validation. Session timing includes normalization, checking the signed roster, and waiting for the shared PostgreSQL query. Each replica detaches up to 128 pending session checks per query and allows one such query at a time. New arrivals wait for a fresh query that selects unexpired and unrevoked records. Each waiter is checked against its own service identity and scope. No successful authorization carries into a later group. Two PostgreSQL connections per isolated GPS replica bound simultaneous queries during a burst.

Synchronized batches may use a shared timestamp and sequence with an ordered points array. The original per-fix format also works. Both formats run the same authorization and Lua checks. Fleet scripts encode the epoch and rate window once per shard, preserve a GEOADD and version record per accepted rider, and combine the freshness index update and subscriber notification. The gateway splits each notification into individual rider invalidations. A duplicate contributes no invalidation.

The batched simulator keeps at most 48 offer requests in flight on its existing 48 polling sockets. Every rider still checks for offers every tick with their own token. GPS generators keep the common five-second deadline. The dashboard compares against [the prior p99 baseline](data/batch-before-p99.json). Each generator admits six concurrent HTTP batches. All groups retain their original deadline, including admission wait. Wave traces select the actual nearest-rank p99 observation and associate it with its own batch timings. Socket timing includes admission and preparation through final socket assignment. Database query timing includes pool checkout. Server timing includes session checks and the Redis path. The [intermediate trial](data/batch-profile-first.json) included host CPU contention and overlapped development checks. For reproducible comparisons run the two presets sequentially on an otherwise idle host. Avoid inferring latency components by subtracting percentiles.

## Route grouping and demand response

The worker checks for at least three unreserved READY orders from the same restaurant. Under this pressure it requests all candidates within 5 km immediately and favors more free capacity **only for equal distances and retry history**. Otherwise it starts with the closest 64. A complete search that runs out of eligible slots retries after 300 ms during a surge and after one second otherwise. Failed shard reads retain the slower retry. This bounded trigger is simpler than maintaining citywide cell statistics, but misses demand spread across independent restaurants. Set SURGE_DISPATCH=false to retain the shortlist policy.

GET /api/riders/:id/route authenticates the rider and reads assigned orders in one SQL snapshot. Given two orders from one restaurant and a fresh position, it evaluates both drop orders, limits the estimated detour to five minutes and picks the shorter feasible sequence. Completed pickups are omitted. A mixed pickup state requires the rider to be within 100 m of the restaurant. Other cases return separate stops. The plan refreshes on every read, so it cannot reserve a third slot, and each order still requires an independent acceptance. This is advisory routing with geometric ETA estimates. It does not guarantee delivery windows or change order authorization. Set BATCH_ROUTES=false to disable grouping.

## City-scale roadmap

These are proposed experiments. The current hosted app runs in one region, and the public dashboard uses simulated travel times.

| Next step | First implementation | Release check |
| --- | --- | --- |
| Multi-region dispatch | Assign each city to one owning region. Route orders, rider reservations and workers to that region. Block writes from the former owner before promoting a standby. | Replay concurrent accepts during a regional outage. Verify one assignment per order and no rider above capacity. |
| Predictive traffic-aware routing | Compare time-of-day travel estimates with observed trip durations by road segment. Use the existing distance estimate when samples are sparse or stale. Keep external route calls within the daily budget. | Test on later trips excluded from training. Compare median and p95 absolute ETA error with the current baseline during peak and off-peak periods. |
| Automated recovery | Start with a Redis outage drill. Preserve reservations in PostgreSQL, quarantine incomplete rider searches and rebuild live positions from fresh authenticated pings. Resume dispatch only after freshness and capacity checks pass. | Restart Redis and a worker during a burst. Measure time to resume dispatch and audit duplicate assignments, stale offers and lost orders. |

Start with recovery drills in a disposable environment before introducing a second region. The [backend review](BACKEND_REVIEW.md) records existing reliability tests and the remaining latency limits.
