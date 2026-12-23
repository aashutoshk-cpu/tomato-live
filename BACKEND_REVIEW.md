# Backend review · 22 December 2026

**Decision** — The three high-priority issues below have fixes and local regression tests. Keep the fleet gateway isolated pending independent-host measurements, service credential management and a disaster recovery policy for lost Redis state.

## Simulator comparison · 23 December 2026

[Dashboard](https://tomato-live-steel.vercel.app/#soak) · [Raw comparison](data/soak.json) · [CI including moving streams](https://github.com/aashutoshk-cpu/tomato-live/actions/runs/51293788715)

Two local 30-minute runs used five competing CPU workers, 10,000 moving riders and synchronized five-second batches. Each run measured 3,600,000 individual fixes from scheduled time to acknowledgement. The fleet gateway batches multiple fixes per HTTP request. Google Maps was disabled.

| Simulators | Host CPU | GPS p95 | GPS p99 | Waves below 100 ms at p95 / p99 | Minutes below 100 ms at p95 / p99 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Running | 84.7% | 222.36 ms | 615.51 ms | 269 / 265 of 360 | 18 / 14 of 30 |
| Closed | 72.1% | 73.38 ms | 105.74 ms | 346 / 346 of 360 | 27 / 23 of 30 |

The rerun completed 300 deliveries with zero stream errors, GPS retries or Redis failures. Redis p99 was 32.41 ms. All 14 slow waves coincided with at least 70% host CPU, including eight at 90% or higher. Different background activity limits causal attribution. Neither percentile stayed below 100 ms throughout.

## Scheduled GPS p99 · 23 December 2026

| Riders | Previous p99 | New p95 | New p99 | Worst wave p99 | Accepted |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 5,000 | 91 ms | 42 ms | 54 ms | 62 ms | 135,000 |
| 10,000 | 199 ms | 68 ms | 82 ms | 92 ms | 270,000 |

The original snapshot only recorded wave p95. Its tenth wave cannot be attributed to a single stage. In the [diagnostic run](data/batch-p99-diagnostic.json), one 10,000-rider wave reached 273 ms p99. Its p99 fix took 105.53 ms to reach socket assignment after generator start and 62.6 ms inside the API. Other slow waves included 72–85 ms waiting on the Redis path. No retries were involved in those spikes.

The API now groups pending session checks behind one current lookup per replica. The [final pair](data/distributed-results.json) also limited outstanding batch requests to six per generator. All timing starts at the common deadline and includes waiting for a slot. Wave 10 at 10,000 riders measured 63 ms p95 and 64 ms p99. There were no fixes at or above 100 ms, retries, failed fixes, missed cycles or stream errors in either final run. Each delivered 300 orders across 27 GPS waves. Local CPU contention varies, so the measured change is not a guarantee or proof of a single cause.

## Local recheck · 23 December 2026

Both [local runs](data/batch-before-p99.json) met the overall scheduled GPS p95 target with the same build. Each used 300 orders over 120 seconds, 300 customers, capacity two and 27 synchronized five-second waves. All 300 orders per run were delivered. Every fix matched a Redis write. There were no stream errors, failed fixes or missed five-second deadlines. Google Maps was disabled and the daily Routes counter stayed empty.

| Riders | Prior p95 | p50 | p95 | p99 | Accepted | Waves below 100 ms p95 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 5,000 | 307 ms | 24 ms | 69 ms | 91 ms | 135,000 | 27/27 |
| 10,000 | 351 ms | 31 ms | 64 ms | 199 ms | 270,000 | 26/27 |

The tenth 10,000-rider wave measured 208 ms p95. Host CPU idle samples ranged from 75–85% during that run and 37–84% at 5,000. Both workloads shared one Mac. These observations do not establish a production guarantee.

## GPS profiling follow-up · 22 December 2026

The December 22 runs passed data integrity checks and missed the scheduled p95 goal. The two measurements before this work used 27 waves each. The latest pair took 28 waves through delivery drain. Both use the 300-order, 120-second preset with 300 users, rider capacity two, one common deadline every five seconds and per-rider offer polling.

| Riders | Prior p95 | Latest p50 | Latest p95 | Latest p99 | Session p95 | Redis path p95 | Accepted / writes |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 5,000 | 70 ms | 49 ms | 307 ms | 405 ms | 69.98 ms | 128.46 ms | 140,000 / 140,000 |
| 10,000 | 172 ms | 95 ms | 351 ms | 665 ms | 55.14 ms | 135.46 ms | 280,000 / 280,000 |

[Prior snapshot](data/batch-reliable-baseline.json) and [December 22 results](data/batch-profile-dec22.json). All 300 orders per run were delivered. Zero failed pings, missed five-second cycles or stream errors were recorded. Session checks group pending requests per event-loop turn and verify every service and scope against current database state. Redis combines notifications for committed fixes. The client reuses point buffers, flushes HTTP requests during wave preparation and bounds concurrent offer reads. None of the trials below establish a repeatable sub-100 ms result at 10,000 riders.

| Earlier full trials | 5,000 p95 | 10,000 p95 |
| --- | ---: | ---: |
| [Session batching and Redis changes](data/batch-profile-first.json) | 322 ms | 263 ms |
| [Compact messages and bounded polls](data/batch-profile-contended.json) | 83 ms | 205 ms |
| [Repeat](data/batch-profile-compact.json) | 149 ms | 143 ms |
| [Overlapped HTTP sends](data/batch-profile-overlap.json) | 245 ms | 313 ms |

The final pair started after four five-second samples with over 50% CPU idle time. During the tests roughly ten-second host-wide idle samples ranged from 16–51% at 10,000 and 1–48% at 5,000. Competing workloads and scheduling delays affected the experiment. Their exact contribution cannot be separated from code changes. The Redis path includes API event-loop delay. A controlled comparison needs an idle service host and an independent generator host.

## Remediation and verification

1. **Bounded shard failure handling.** [Dispatch](worker.ts) defers an incomplete search and releases the database lock. The [tracking gateway](gateway.ts) keeps healthy topics active when another subscriber disconnects. [Redis calls](db.ts) have explicit reply deadlines on the lookup and GPS write paths. The first test using only client timeout configuration took 1,158 ms during a 1,100 ms pause. The explicit deadline reduced the measured time for concurrent dispatch and mixed-shard writes to 253 ms. A NOWAIT lock check succeeded. Eight concurrent dispatch attempts after recovery produced one pending offer.
2. **Scoped shared sessions.** [Fleet authorization](api.ts) checks a service JWT and the enrolled roster. PostgreSQL holds the active session and epoch. The test rejected rider-only authorization and an unrelated service with an identical roster. It rotated credentials across replicas and checked that the retired session and revoked grant were rejected.
3. **Safe batch replay.** [The generator](fleet.ts) retries ambiguous replies with the original source time and sequence. [Redis](db.ts) checks sequence and epoch before updating a rider. The test proxy closed the connection after commit and both fixes returned duplicate receipts on the second replica. A mixed-shard batch reported separate applied and retryable outcomes. Tests also covered conflicting edits, stale timestamps, old epochs, retry exhaustion, and a saved-snapshot restart of the secondary.

Run `node load-runner.ts --faults` and `node load-runner.ts --integration`. Both suites are now in the CI workflow. The restart test checks a saved snapshot. A crash that loses the latest sequence record could allow replay. The simulator uses disposable databases and grants. Production would require durable fencing or invalidation of existing grants on data loss.

## Historical synchronized reruns after remediation

| Riders | Prior p95 | First retry-safe p95 | Final p95 | Final p99 | Redis wait p95 | Accepted / Redis writes |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 5,000 | 52 ms | 84 ms | 70 ms | 81 ms | 32.97 ms | 135,000 / 135,000 |
| 10,000 | 68 ms | 252 ms | 172 ms | 202 ms | 72.68 ms | 270,000 / 270,000 |

[First pass](data/batch-resilience-first.json) and [final results](data/batch-reliable-baseline.json) use the same 300 orders over 120 seconds, 300 customers, capacity two and 27 synchronized five-second waves including drain. The final writer groups each submitted batch by shard before calling Lua. Each final run delivered 300 orders with zero failed fixes, missed cycles or stream errors. The Routes counter remained 188. Fault injection ran separately. The scheduled 100 ms p95 objective was missed at 10,000. Host load varied and the first pass overlapped some development checks. These measurements cannot isolate the cost of each change.

## Tracking references

[Hyperzod](https://www.hyperzod.com/food-ordering-and-delivery-software-solution) provides a reference for unified dispatch and proactive ETA updates. [LYNNC](https://lynnc.io/blog/order-tracking-in-real-time) distinguishes verified order milestones from driver location. Apply that distinction during an outage by retaining the committed order stage and marking unconfirmed GPS and ETA as unavailable. Never infer delivery from GPS alone.

## Open items

1. **Medium — Demo recovery still has an order-creation gap.** [demo.ts](demo.ts#L50) persists the order, payment and acceptance separately. Losing a response between them can leave a PLACED order. [resume.ts](resume.ts#L8) refuses ambiguous recovery. Retain an idempotency key per replacement and reconcile by persisted state before retrying. The recovery performed here had 298 active orders, two customers awaiting replacements and no ambiguous customers.
2. **Medium — Benchmark confidence is limited.** The jobs shared one Mac. CPU contention varied between trials, and the protocols, API counts and Redis counts changed. The tests measure a common deadline through parsed acknowledgement with synthetic coordinates and an isolated database. They do not establish a causal speedup from sharding alone. Repeat on separate load and service hosts, with independent connections, network delay, continuous traffic and a shard outage before setting a production SLO.

## Original benchmark before remediation

Each original run submitted 300 orders over 120 seconds with 300 customers and capacity two. The 27 GPS cycles include the first wave and delivery drain. All riders share one due time per cycle. The table uses scheduled-send p95 across all pings in milliseconds.

| Riders | Original burst | Pipelined HTTP | Enrolled batches | Batch p99 | Setup | HTTP posts per batch cycle | Accepted |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 5,000 | 212 | 139 | 52 | 70 | 172 | 52 | 135,000 |
| 10,000 | 636 | 139 | 68 | 105 | 221 | 104 | 270,000 |

Both enrolled runs had zero failed fixes, zero late five-second cycles, zero tracking stream errors and 300 deliveries. At 10,000 riders the first two waves individually exceeded 100 ms p95. Generator setup includes process startup and enrollment before any GPS traffic. The local Routes counter stayed at 188.

The [original snapshot](data/batch-before-resilience.json) preserves the results before remediation. Earlier pipeline and batch trials are stored in the numbered trial files under data. One interrupted trial was excluded from verified results. The normal dashboard keeps subsequent tests in memory until restart.

## Interruption checks

A separate isolated stop test interrupted 1,000 riders after the first acknowledged wave. Its Redis instances, temporary PostgreSQL cluster, clients and runner were gone after shutdown. An API restart had separately interrupted the city demo. Its Redis roster and GPS keys had expired. The recovery path verifies the dedicated database, reuses actor and order IDs and reconstructs display numbers and missing positions from local data. Original in-flight positions and display numbers cannot be guaranteed after expiry. The restored city returned 100 moving riders and 300 orders. Google routing was disabled for the resumed simulator.

### 30-minute local CPU contention run

The 10,000-rider synchronized batch run on 23 December 2026 missed the sustained 100 ms target. With five busy workers on ten logical CPUs, the host averaged 70.2% busy. Scheduled GPS p95 was 94.41 ms and p99 was 122.13 ms across 3,600,000 fixes. The p95 target held for 21/30 minutes and 317/360 waves. The p99 target held for 15/30 minutes and 312/360 waves.

Wave 261 had the highest rounded p95 and p99 at 195 and 201 ms. Its reporting interval measured 99.9% host CPU. The p99 fix spent 49.74 ms on the server, including 47.16 ms waiting on Redis. Shared-host contention affects both the generators and the service, so these timings cannot isolate a single cause. All 3,600,000 writes succeeded with zero retries or missed five-second cycles. All 300 orders completed. The run used a 30-minute order window and no Maps credentials. See `data/soak.json` and `/load-test#soak` for the latest run.

### CPU contention comparison, 23 December 2026

The [baseline](data/soak-before.json) and [rerun](data/soak.json) used six generators, six GPS replicas, six Redis stores and five CPU workers on the same ten-core Mac. Both measured all 360 waves from the common scheduled deadline. The generator now allows 20 concurrent roster requests per process instead of six. Fresh randomized rider IDs produced 103 batches per wave versus 101 in the baseline. The writer reads the whole roster in Lua and batches expiring writes when Redis supports MSETEX. It still checks each rider's rate, timestamp and epoch, commits the location before responding, and emits one result per rider. The local runner requests macOS application scheduling for Redis and GPS replicas.

| Metric | Before | After |
| --- | ---: | ---: |
| Mean host CPU | 70.2% | 84.7% |
| Overall p95 | 94.41 ms | 222.36 ms |
| Overall p99 | 122.13 ms | 615.51 ms |
| Waves missing p95 | 43/360 | 91/360 |
| Waves missing p99 | 48/360 | 95/360 |
| Host CPU at least 90% | 32/360 | 158/360 |
| GPS accepted and written | 3,600,000 | 3,600,000 |

Both targets failed in the rerun. The last five minutes included 53 of 60 CPU readings at or above 99%. In wave 358 the p99 fix reached a socket after 857.64 ms, with 113.39 ms measured inside the API. The five competing workers together received only 0.79 cores in the final reporting interval. The one-minute system load average was still over 200 after cleanup. Host CPU samples are interval averages and cannot attribute an individual delay to a specific process. No workload was discarded. These runs do not establish a speedup. The local dashboard includes miss rates by CPU band. Testing a guaranteed latency budget requires reserved compute on both sides of the transport.
