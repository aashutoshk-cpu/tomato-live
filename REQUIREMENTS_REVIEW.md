# Tomato Live release review · 23 December 2026

The [public repository](https://github.com/aashutoshk-cpu/tomato-live) and [recorded dashboard](https://tomato-live-steel.vercel.app/#soak) are available. The [live API](https://tomato-live-steel.vercel.app/docs) passed an authenticated synthetic order through Vercel and a separate direct Railway test, including moving SSE updates.

- [CI run 51292309909](https://github.com/aashutoshk-cpu/tomato-live/actions/runs/51292309909) passed the API tests, shard failure and retry checks, and a two-worker simulation with 100 riders. The last order reached READY at 116.031 seconds. The audit counted 300 unique orders in 125.936 seconds, with 30 peak tracking streams, zero stream errors and maximum rider load two.
- The bonus implementation now covers compatible shared pickups with ordered drop-offs, surge-aware dispatch and rate limits. See [policy tests](dispatch-policy.test.ts) and [API tests](test.ts). Scoring remains with the evaluator.
- The Git history began on one day. The requested five-day history, official evaluator results and availability through January 31 remain unverified. The participant must review the code and complete the submission personally.
- See [architecture](ARCHITECTURE.md), [AI usage](AI_USAGE.md), [deployment](DEPLOYMENT.md) and [performance evidence](BACKEND_REVIEW.md).

## Historical local review · 22 December 2026

The table below records the original state before publication and the bonus changes.

The saved India AI Open Round 2 registration page defines scoring. The 32-page engineering plan proposes implementation choices and additional verification. This review uses code inspection and existing local run results. No hosted evaluator run has been verified.

| Brief | Local evidence | Remaining checks |
|---|---|---|
| M1 • 10 | JWT roles, validation, common errors and OpenAPI in api.ts. test.ts checks ownership and tracking docs. | Exercise all roles and exact evaluator hooks on the public link, including the evaluation flag. |
| M2 • 15 | Order transitions and per-customer idempotency in api.ts and schema.sql. test.ts exercises 100 simultaneous creates and a conflicting payload. | Complete cancellation and competing-transition matrix. |
| M3 • 10 | db.ts updates the latest rider fix, GEO index and heartbeat atomically. worker.ts searches within 5 km. test.ts checks late GPS, TTL and stale exclusion. | Verify restart recovery and sustained high rider counts. Plan page 11 also proposes a distinct 30–60 second stale warning. The tracking snapshot currently marks missing GPS stale at expiry. |
| M4 • 20 | SQL queue, 30-second offers and unique active reservations. test.ts races accepts and forces expiry. Earlier burst reached 200 active and 100 waiting. | Run the evaluator remotely. Exercise natural timeouts, worker crashes, skewed demand and an independent audit of overlapping assignment intervals. |
| M5 • 15 | Shared authenticated SSE and changing ETA. Local tracking measurements below. | Check public proxy buffering, reconnects, GPS outages and ETA accuracy. Load tests use synthetic motion with Google disabled. |
| M6 • 10 | Signed raw webhook, amount and payment gate. test.ts covers forged, old and repeated requests. | Confirm evaluator configuration on deployment. |
| M7 • 10 | tracking.ts and intent.ts use order data and scoped tools. Local classifier and mocked model tests exist. | Verify delay classifications across scenarios and external model integration if enabled. |
| Engineering • 10 | README, architecture, local tests and simulation scripts exist. G1 races and G2 default 200 orders with 100 moving riders are present. | Public repository, real commit history, secret review, deployment, incognito testing and uptime through 31 January remain unverified. Local Git had zero commits and no remote at review. |
| Bonus | Rate limits implemented. | Compatible shared-route batching and surge-aware dispatch are absent. Two slots alone do not demonstrate route optimization. |

## Load evidence and assumptions

The original preset uses 300 customers, 300 orders over 120 seconds, 100 riders and two slots each. The brief specifies orders and riders. One user per order is a simulation choice. The last order reached READY at 119.61 seconds. All 300 completed by approximately 130 seconds. Peak viewers were 24 and stream errors were zero. Earlier 1,000-viewer testing used 500 riders. The separate 1,000-rider run below covers synchronized bursts. A 24-hour soak remains unverified.

| Plan page 27 metric | Proposed p95 | Original preset local p95 |
|---|---:|---:|
| Creation | <250 ms | 7 ms |
| GPS write | <100 ms | 21 ms |
| First offer | <2 seconds with supply | 96 ms |
| Tracking after initial fix | <1 second | 11 ms |

First offer is measured from the client READY response, which can understate the interval from database commit. The plan also requests separate acceptance latency, backlog at exactly 120 seconds, a seeded mixed-failure profile and recovery drills. These are incomplete. Prior higher-load GPS measurements exceeded 100 ms on some runs.

## Storage choice

Use Redis GEO for current location, PostgreSQL for durable orders and reservations. The official five-second cadence yields 20 writes/s for 100 riders. The city demo uses four seconds and the evaluation simulator uses five. The 50,000 orders/day figure is workload context, about 0.58 creations/s on average. It does not specify the number of simultaneous riders.

Pages 3, 11 and 27 reserve Cassandra for optional history and replay after retention, throughput and access requirements are measured. No historical GPS archive is enabled. If replay becomes necessary, benchmark asynchronous, time-partitioned PostgreSQL history separately before adding a distributed store. Keep dispatch independent of archival writes.

## 1,000 moving riders • 22 December 2026

The isolated **1,000 riders** dashboard preset ran for 130.011 seconds including drain. It issued 300 orders over 120 seconds. All delivered with zero stream errors. Each of 26 synchronized waves sent one authenticated GPS request per rider. All 26,000 were acknowledged and matched Redis GEOADD counts. Maximum wave start delay was 290 ms and the slowest wave took 1,868 ms. The separate demo's Routes counter stayed at 188.

Redis averaged 200 GPS writes/s and 1,455 commands/s. CPU averaged 0.62% of one core and peaked at 2.73% in sampled intervals. Peak allocated memory was 1.98 MiB and sampled peak RSS was 7.56 MiB. No keys were evicted. Mean GEOADD execution was 2.87 µs. The simulator's Redis PING round trip p95 was 35.54 ms.

GPS HTTP p50/p95/p99 were 105/1,002/1,680 ms. Creation p95 was 295 ms. Both GPS and creation missed the plan targets. First offer p95 was 99 ms and tracking p95 was 674 ms. Synthetic movement, offer polling, workers and the test client all shared one machine. These measurements do not isolate the cause of HTTP latency.

## Profiling and rerun • 22 December 2026

Two short diagnostic runs used 1,000 moving riders and 60 orders over 24 seconds with the original HTTP client. The maximum pool wait count sampled at order creation fell from 947 to 0 after batching offer reads and adding JWT and Redis script caching. Creation SQL p95 including checkout dropped from 13.32 to 3.02 ms. GPS server p95 fell from 50.50 to 22.24 ms. Client GPS p95 was still 105 ms. This led to separate reusable socket pools in the rider simulator.

The full optimized run used 300 users, 300 orders in 120 seconds, 1,000 riders at capacity two, 20 restaurants and two workers. All 26,000 GPS requests succeeded. The largest burst start delay was 2 ms. The slowest wave completed in 141.31 ms. The run drained by 130.012 seconds with 300 deliveries and no stream errors. GPS p50/p95/p99 were 24/38/106 ms and creation p50/p95/p99 were 3/6/14 ms. API server p95 values were 3.79 ms for GPS and 2.14 ms for creation. Peak queue depth sampled at order insert was zero.

Each interval starts at the same time for all simulated riders. HTTP connection limits affect how requests reach the server. The comparison below separates the original client and the pooled client. All timings are local to this machine, with the load generator running alongside the services. These single runs include scheduling variation.

| Client p95 | Plan | Original baseline | Optimized server, original client | Optimized server, pooled client |
|---|---:|---:|---:|---:|
| GPS API | <100 ms | 1,002 ms | 96 ms | 38 ms |
| Order creation | <250 ms | 295 ms | 32 ms | 6 ms |
| First offer | <2,000 ms | 99 ms | 97 ms | 97 ms |
| Tracking | <1,000 ms | 674 ms | 53 ms | 9 ms |

The full original-client control completed in 130.014 seconds with 26,000 accepted pings, zero failed pings, all 300 orders delivered and zero stream errors. Server p95 was 17.07 ms for GPS and 4.80 ms for creation. The largest sampled queue at creation was zero. The maximum client event-loop delay was 131.47 ms compared with 32.46 ms using separate pools. GPS with the original client was only 4 ms below its target. Repeat under representative deployment conditions before treating this margin as reliable.

## Fleet scaling • 22 December 2026

The two larger profiles ran sequentially against separate temporary databases with Maps disabled. The 1,000-rider reference is the previous optimized run. All three used 300 customers and 300 orders over 120 seconds, 20 restaurants, two workers, capacity two and the same rider client pools. The live Routes counter remained at 188. [Aggregate measurements](data/fleet-results.json) include the sample counts.

| Metric | 1,000 riders | 5,000 riders | 10,000 riders |
|---|---:|---:|---:|
| GPS API p95, goal <100 ms | 38 ms | 243 ms | 567 ms |
| GPS server p95 | 3.79 ms | 5.71 ms | 7.59 ms |
| Order creation p95, goal <250 ms | 6 ms | 10 ms | 13 ms |
| First offer p95, goal <2 s | 97 ms | 97 ms | 97 ms |
| Tracking p95, goal <1 s | 9 ms | 14 ms | 25 ms |
| Redis GPS writes/s | 200 | 1,000 | 1,993 |
| Redis CPU mean, one core | 0.42% | 1.31% | 3.20% |
| Redis peak allocated memory | 2.05 MiB | 5.10 MiB | 8.80 MiB |
| Slowest GPS burst | 141 ms | 444 ms | 1,396 ms |
| Accepted pings | 26,000 | 135,000 | 270,000 |

All 300 orders completed in each run with zero stream errors, failed pings, missed five-second deadlines or Redis evictions. The larger runs continued through 27 GPS waves including delivery drain. The 10,000-rider run lasted 135.448 seconds, which slightly lowers its measured average relative to the nominal 2,000 writes/s.

Only end-to-end GPS p95 exceeded target at both larger sizes. Fastify service time remained below 8 ms at p95. The client schedules every rider at once and permits 128 simultaneous GPS sockets. Client queueing, network timing and scheduling outside the handler are included in end-to-end timings. These local results do not isolate their individual contributions or measure 10,000 independent network connections.

### Distributed GPS rerun

All timings are local p95 in ms, except the counts. Four generator processes and four GPS API replicas share the host and one Redis. Each run used 300 orders in 120 seconds and capacity two. The previous single-generator HTTP p95 was 243 ms for 5,000 and 567 ms for 10,000 riders.

| Riders | Schedule | Requests | HTTP | Scheduled | Socket | Server | Redis wait | Late cycles |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 5,000 | Burst | 135,000 | 190 | 212 | 172 | 16.49 | 16.43 | 0/27 |
| 10,000 | Burst | 280,000 | 502 | 636 | 475 | 25.30 | 25.21 | 0/28 |
| 5,000 | Staggered | 135,000 | 5 | 7 | 1 | 1.76 | 1.67 | 0/27 |
| 10,000 | Staggered | 280,000 | 14 | 18 | 3 | 5.78 | 5.67 | 4/28 |

All 830,000 writes were acknowledged, all 1,200 orders delivered and no stream errors occurred. The local Routes counter stayed at 188. The 100 ms target was met for fixed-offset pings. Bursts remain over target, with substantial client socket delays. The last staggered group is due just 50 ms before the next cycle. A late cycle measures completion of the entire group including IPC, so it cannot tell us how many individual pings were late. Scheduled p99 at 10,000 staggered riders was 34 ms. These are single trials on one host.
