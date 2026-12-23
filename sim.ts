import { traceWave } from "./load-latency.ts";
import { generators, fleetConcurrency } from "./gps-generators.ts";
import { Distribution, percentiles } from "./load-latency.ts";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { monitorRedis } from "./redis-sample.ts";
import { parseConfig, timeoutMs, soakConfig } from "./load-config.ts";
import {
  api,
  base,
  actors,
  place,
  status,
  pay,
  gps,
  offers,
  accept,
  near,
} from "./client.ts";
import { setTimeout as sleep } from "node:timers/promises";
import { pool, redis, gpsStores, connectStores } from "./db.ts";
import assert from "node:assert/strict";
const soak =
  process.env.ISOLATED_LOAD === "1" ? process.env.TOMATO_SOAK : undefined;
const config = soak
  ? soakConfig(soak)
  : process.argv[2] === "--dashboard"
    ? parseConfig(JSON.parse(process.argv[3]))
    : undefined;
const count = config?.orders ?? Number(process.argv[2] || 200),
  users = config?.users ?? count,
  duration = Number(config?.duration ?? (process.argv[3] || 0)) * 1000;
const deadline = config ? timeoutMs(config) : duration + 120000;
const sustained = config?.hold ?? process.argv.includes("--sustain");
// Keep the public evaluator's 1,000-actor request limit intact.
const fleetSize = config?.riders ?? (sustained ? Math.ceil(count / 2) : 100);
const { customers, riders, restaurants } = await actors(
  users,
  Math.min(fleetSize, 1000),
  20,
  config?.capacity,
);
while (riders.length < fleetSize) {
  const batch = await actors(
    0,
    Math.min(1000, fleetSize - riders.length),
    0,
    config?.capacity,
  );
  assert(batch.riders.length);
  riders.push(...batch.riders);
}
assert.equal(new Set(riders.map((r: any) => r.id)).size, fleetSize);
const admin =
  sustained || config
    ? await api("auth/login", null, { password: process.env.ADMIN_PASSWORD })
    : null;
const hold = sustained || process.argv.includes("--hold");
const track = !!config || sustained || process.argv.includes("--track");
const metrics: Record<string, number[]> = {
  create: [],
  gps: [],
  firstOffer: [],
  tracking: [],
  initialFixAge: [],
};
const readyAt = new Map<string, number>();
let open = 0,
  peakStreams = 0,
  streamErrors = 0,
  maxLoad = 0,
  lastReady = 0;
const viewers = new Map<string, number>();
let peakUsers = 0;
const streams: Promise<void>[] = [];
async function watch(id: string, c: any) {
  const res = await fetch(base + "orders/" + id + "/track", {
    headers: { Authorization: "Bearer " + c.token },
    signal: AbortSignal.timeout(deadline + 60000),
  });
  assert(res.ok && res.body);
  peakStreams = Math.max(peakStreams, ++open);
  viewers.set(c.id, (viewers.get(c.id) ?? 0) + 1);
  peakUsers = Math.max(peakUsers, viewers.size);
  let fixes = 0;
  let buf = "",
    last = 0,
    terminal = false;
  try {
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      const frames = (buf + chunk).split("\n\n");
      buf = frames.pop()!;
      for (const frame of frames)
        if (frame.includes("data: ")) {
          const event = JSON.parse(frame.split("data: ")[1]);
          assert.equal(event.id, id);
          if (event.location?.seen > last) {
            // Assignment includes the last stored fix, which can predate the
            // assignment by one sampling interval. Measure that separately.
            const age = Date.now() - event.location.seen;
            if (last) {
              fixes++;
              metrics.tracking.push(age);
            } else metrics.initialFixAge.push(age);
            last = event.location.seen;
          }
          terminal = event.status === "DELIVERED";
        }
    }
    assert(terminal);
    if (sustained) assert(fixes >= 5);
  } finally {
    open--;
    const remaining = viewers.get(c.id)! - 1;
    if (remaining) viewers.set(c.id, remaining);
    else viewers.delete(c.id);
  }
}
let phase = "Ramping up",
  holdStart = 0;
const clientLag = monitorEventLoopDelay({ resolution: 10 });
if (config) clientLag.enable();
const setupStart = performance.now();
const distributed = config?.generator
  ? await generators(
      riders,
      (process.env.GPS_PORTS || "").split(",").filter(Boolean),
      config.generator === "spread",
      config.generator === "pipeline",
      config.generator === "batch",
    )
  : null;
const generatorSetupMs = Math.ceil(performance.now() - setupStart);
const waveP95: number[] = [];
let minute = new Distribution(100);
const minutes: NonNullable<ReturnType<Distribution["summary"]>>[] = [];
let rotations = 0;
const targetWaves = duration / 5000;
const rotateAfter = soak === "smoke" ? 2 : 120;
const waveTrace: ReturnType<typeof traceWave>[] = [];
const parts = {
  gps: new Distribution(),
  scheduled: new Distribution(soak ? 100 : 1),
  socket: new Distribution(),
  server: new Distribution(100),
  validate: new Distribution(100),
  session: new Distribution(100),
  redis: new Distribution(100),
};
const measure = monitorRedis();
const probes: number[] = [];
let waves = 0,
  missedDeadlines = 0,
  failures = 0,
  maxWaveMs = 0,
  maxLateMs = 0;
if (config) {
  await connectStores();
  measure(
    await Promise.all(gpsStores.map((store) => store.info("all"))),
    performance.now(),
  );
}
async function sampleRedis() {
  const begin = performance.now();
  await Promise.all(gpsStores.map((store) => store.ping()));
  probes.push(performance.now() - begin);
  const activeRiders = (
    await Promise.all(
      gpsStores.map((store) =>
        store.zCount("seen", Date.now() - 59999, "+inf"),
      ),
    )
  ).reduce((a, b) => a + b, 0);
  return {
    ...measure(
      await Promise.all(gpsStores.map((store) => store.info("all"))),
      performance.now(),
    ),
    activeRiders,
    ping: percentiles(probes, 100),
    waves,
    missedDeadlines,
    failures,
    maxWaveMs,
    maxLateMs,
    accepted: distributed ? parts.gps.count : metrics.gps.length,
  };
}
const start = Date.now();
let ready = 0,
  delivered = 0,
  peak = 0;
const seen = new Set();
async function move(step: number) {
  const begin = performance.now();
  maxLateMs = Math.max(maxLateMs, Date.now() - start - waves * 5000);
  if (distributed) {
    const results = await distributed.run(start + waves * 5000, step);
    if (config?.generator === "batch") {
      const trace = traceWave(results);
      waveTrace.push(trace);
      waveP95.push(trace.p95);
    } else waveP95.push(percentiles(results.flatMap((s) => s.scheduled))!.p95);
    for (const samples of results) {
      if (soak) minute.add(samples.scheduled);
      failures += samples.failures;
      if (samples.session && samples.validate) {
        parts.session.add(samples.session);
        parts.validate.add(samples.validate);
      }

      for (const key of [
        "gps",
        "scheduled",
        "socket",
        "server",
        "redis",
      ] as const)
        parts[key].add(samples[key]);
    }
  } else
    await Promise.all(
      riders.map(async (r: any, i: number) => {
        const t = performance.now();
        try {
          const result = await gps(r, {
            lat: near.lat + 0.006 * Math.sin(i + step),
            lng: near.lng + 0.006 * Math.cos(i + step),
          });
          assert.equal(result.updated, true);
          metrics.gps.push(performance.now() - t);
        } catch (e) {
          if (!config) throw e;
          failures++;
        }
      }),
    );
  waves++;
  if (soak && (waves % 12 === 0 || waves === targetWaves)) {
    minutes.push(minute.summary()!);
    minute = new Distribution(100);
  }
  if (Date.now() > start + waves * 5000) missedDeadlines++;
  maxWaveMs = Math.max(
    maxWaveMs,
    config?.generator === "pipeline" || config?.generator === "batch"
      ? Date.now() - (start + (waves - 1) * 5000)
      : performance.now() - begin,
  );
}
const orders: any[] = [];
async function firstOffers() {
  const result = await pool.query(
    "select order_id,min(created) first from offers where order_id=any($1) group by order_id",
    [orders],
  );
  return result.rows
    .filter((row) => readyAt.has(row.order_id))
    .map((row) =>
      Math.max(0, row.first.getTime() - readyAt.get(row.order_id)!),
    );
}
let reporting = false;
async function report(final = false) {
  if (!process.send || !admin || (reporting && !final)) return;
  reporting = true;
  try {
    const [redisStats, data, firstOffer] = await Promise.all([
      config ? sampleRedis() : undefined,
      api("admin/metrics", admin),
      firstOffers(),
    ]);
    if (!final && phase === "Verified") return;
    if (distributed) {
      const server = parts.server.summary(),
        wait = parts.redis.summary();
      data.profile.p95.gpsServer = server?.p95;
      data.profile.p95.gpsRedis = wait?.p95;
      data.generators = {
        count: distributed.count,
        posts: distributed.posts,
        setupMs: generatorSetupMs,
        mode: config!.generator,
        stores: gpsStores.length,
        waveP95,
        waveTrace,
        minutes,
        rotations,
        maxBatchRequests:
          config?.generator === "batch" ? fleetConcurrency : undefined,
        scheduled: parts.scheduled.summary(),
        socket: parts.socket.summary(),
        server,
        redis: wait,
        validate: parts.validate.summary(),
        session: parts.session.summary(),
      };
    }
    process.send({
      phase,
      redisStats,
      clientLoopMaxMs: clientLag.max / 1e6,
      elapsed: Date.now() - start,
      holdStart,
      ready,
      delivered,
      peakStreams,
      peakUsers,
      lastReadyMs: lastReady,
      maxLoad,
      streamErrors,
      ...data,
      latency: Object.fromEntries(
        Object.entries({ ...metrics, firstOffer }).map(([key, samples]) => [
          key,
          key === "gps" && distributed
            ? parts.gps.summary()
            : percentiles(samples),
        ]),
      ),
    });
  } finally {
    reporting = false;
  }
}
const ticker =
  process.send && admin
    ? setInterval(() => void report().catch(() => {}), 1000)
    : undefined;
if (config?.generator !== "spread") await move(0);
async function create() {
  const batch = config ? Math.max(1, Math.ceil((count * 100) / duration)) : 10;
  for (let i = 0; i < count; i += batch) {
    await sleep(Math.max(0, start + (duration * i) / count - Date.now()));
    await Promise.all(
      Array.from({ length: Math.min(batch, count - i) }, async (_, j) => {
        const c = customers[(i + j) % users];
        const t = performance.now();
        const s = restaurants[(i + j) % 20],
          o = await place(c, s);
        metrics.create.push(performance.now() - t);
        orders.push(o.id);
        if (track)
          streams.push(
            watch(o.id, c).catch(() => {
              streamErrors++;
            }),
          );
        await pay(o);
        await status(o, s, "ACCEPTED");
        await status(o, s, "READY");
        readyAt.set(o.id, Date.now());
        lastReady = Date.now() - start;
        ready++;
      }),
    );
  }
  if (!hold) phase = "Completing deliveries";
}
const active = new Map<any, any[]>();
async function pings() {
  for (let n = waves; soak ? n < targetWaves : delivered < count; n++) {
    // Rotate only between completed waves. Any overrun counts against the
    // same absolute deadline as the rest of the run.
    if (soak && n % rotateAfter === 0) {
      await distributed!.renew();
      rotations++;
    }
    await sleep(
      Math.max(
        0,
        start +
          n * 5000 -
          Date.now() -
          (config?.generator === "pipeline" || config?.generator === "batch"
            ? 200
            : 0),
      ),
    );
    if (soak || delivered < count) await move(n / 2);
  }
  if (soak) {
    await sleep(Math.max(0, start + duration - Date.now()));
    assert.equal(waves, targetWaves);
    assert.equal(rotations, Math.floor((targetWaves - 1) / rotateAfter));
    assert.equal(
      minutes.reduce((n, m) => n + m.samples, 0),
      targetWaves * fleetSize,
    );
  }
}
async function drive() {
  let barrier = hold;
  for (let tick = 0; delivered < count; tick++) {
    if (Date.now() - start > deadline)
      throw Error("Timed out. Check workers and isolated data.");

    // Keep the 48 offer sockets busy without allocating one waiting HTTP
    // request per rider. Each rider still polls once per tick.
    let cursor = 0;
    const concurrency =
      config?.generator === "batch"
        ? Math.min(48, riders.length)
        : riders.length;
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (cursor < riders.length) {
          const r = riders[cursor++];
          const loads = active.get(r) || [];
          for (const f of await offers(r)) {
            const o = await accept(r, f);
            assert(!seen.has(o.id));
            seen.add(o.id);
            loads.push({ o, tick });
            maxLoad = Math.max(maxLoad, loads.length);
            assert(loads.length <= r.capacity);
          }
          active.set(r, loads);
        }
      }),
    );
    peak = Math.max(peak, seen.size - delivered);
    console.log({ ready, active: seen.size - delivered, delivered, peak });
    if (barrier) {
      const capacity = riders.reduce((n: number, r: any) => n + r.capacity, 0);
      if (ready < count || seen.size < Math.min(count, capacity)) {
        await sleep(500);
        continue;
      }
      console.log({ held: seen.size, waiting: count - seen.size });
      for (const loads of active.values())
        for (const load of loads) load.tick = tick;
      if (sustained) {
        phase = "Checking assignments";
        await sleep(process.send ? 2200 : 1000);
        const before = await api("admin/metrics", admin);
        console.log("start sustained", before);
        assert.equal(before.tracking.users, users);
        assert.equal(before.tracking.streams, count);
        assert.equal(before.dispatch.assigned, count);
        phase = "Holding peak";
        holdStart = Date.now();
        await sleep(30000);
        phase = "Completing deliveries";
        const after = await api("admin/metrics", admin);
        console.log("end sustained", after);
        assert.equal(after.tracking.streams, count);
        assert.equal(after.tracking.reads, before.tracking.reads);
        assert(after.tracking.frames - before.tracking.frames >= count * 5);
      }
      barrier = false;
    }
    await Promise.all(
      [...active].map(async ([r, loads]) => {
        for (const load of [...loads]) {
          if (tick - load.tick === 2) await status(load.o, r, "PICKED_UP");
          if (tick - load.tick === 8) {
            await status(load.o, r, "DELIVERED");
            delivered++;
            loads.splice(loads.indexOf(load), 1);
          }
        }
      }),
    );
    await sleep(1000);
  }
}
try {
  await Promise.all([create(), drive(), pings()]);
} finally {
  distributed?.stop();
}
await Promise.all(streams);
if (admin) {
  const final = await api("admin/metrics", admin);
  console.log("drained", final);
  assert.equal(final.tracking.streams, 0);
  assert.equal(final.tracking.orders, 0);
}
if (config) {
  const stats = await sampleRedis();
  assert.equal(failures, 0);
  assert.equal(stats.activeRiders, config.riders);
  assert.equal(stats.writes, waves * config.riders);
  if (distributed) assert.equal(parts.scheduled.count, stats.writes);
  assert.equal(stats.accepted, stats.writes);
}
assert.equal(streamErrors, 0);
if (track) assert(metrics.tracking.length > 0);
metrics.firstOffer = await firstOffers();
for (const [name, values] of Object.entries(metrics))
  if (values.length) console.log(name, percentiles(values));
console.log({ lastReadyMs: lastReady, peakStreams, streamErrors, maxLoad });
const audit = await pool.query(
  `select count(*)::int total,count(distinct order_id)::int unique_orders from offers where order_id=any($1) and state='released'`,
  [orders],
);
assert.deepEqual(audit.rows[0], { total: count, unique_orders: count });
console.log({
  delivered,
  peak,
  elapsedSeconds: (Date.now() - start) / 1000,
  audit: audit.rows[0],
});
clearInterval(ticker);
phase = "Verified";
await report(true);
if (!config) await connectStores();
const ids = riders.map((r: any) => r.id);
for (const redis of gpsStores) {
  await redis
    .multi()
    .del(ids.map((id: string) => "gps:" + id))
    .zRem("geo", ids)
    .zRem("seen", ids)
    .exec();
  redis.destroy();
}
await pool.end();
