import { percentiles } from "./load-latency.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { isFleet, parseConfig, presets, timeoutMs } from "./load-config.ts";

test("original order window and sustained concurrency are distinct presets", () => {
  assert.deepEqual(parseConfig(presets.original), {
    users: 300,
    orders: 300,
    riders: 100,
    capacity: 2,
    duration: 120,
    hold: false,
  });
  assert.deepEqual(parseConfig(presets.concurrent), {
    users: 1000,
    orders: 1000,
    riders: 500,
    capacity: 2,
    duration: 10,
    hold: true,
  });
});
test("independent order counts and capacity waves", () => {
  const c = { users: 2, orders: 12, riders: 1, capacity: 3, duration: 600 };
  assert.deepEqual(parseConfig({ ...c, PATH: "ignored" }), {
    ...c,
    hold: false,
  });
  assert.ok(
    timeoutMs(parseConfig(c)) > timeoutMs(parseConfig({ ...c, riders: 4 })),
  );
  assert.throws(() => parseConfig({ ...c, hold: true }));
  assert.ok(parseConfig({ ...c, riders: 4, hold: true }).hold);
});
test("reject invalid settings before starting any services", () => {
  for (const change of [
    { users: 301 },
    { users: 1 },
    { users: 0 },
    { capacity: 11 },
    { capacity: null },
    { riders: 10001 },
    { orders: 1001 },
    { duration: 601 },
    { duration: 1.5 },
    { orders: "300" },
    { hold: "true" },
  ])
    assert.throws(() => parseConfig({ ...presets.original, ...change }));
});

test("fleet comparison keeps order and capacity settings fixed", () => {
  for (const [name, riders] of [
    ["fleet", 1000],
    ["fleet5k", 5000],
    ["fleet10k", 10000],
  ] as const) {
    const config = parseConfig(presets[name]);
    assert.deepEqual(config, { ...presets.original, riders });
    assert(isFleet(config));
    for (const edit of [
      { users: 299 },
      { duration: 119 },
      { orders: 301 },
      { capacity: 1 },
      { hold: true },
      { riders: riders - 1 },
    ])
      assert(!isFleet({ ...config, ...edit }));
  }
  assert.throws(() => parseConfig({ ...presets.fleet10k, orders: 1001 }));
  assert.throws(() => parseConfig({ ...presets.fleet10k, users: 1001 }));
});

test("large-fleet timing bins reproduce sorted nearest-rank p95 and tail values", () => {
  for (const size of [10000, 10001, 135000, 270000]) {
    const values = Array.from(
      { length: size },
      (_, i) => ((i * 9817) % 20003) / 19,
    );
    const sorted = values.slice().sort((a, b) => a - b);
    const expected = (q: number) => Math.ceil(sorted[Math.ceil(q * size) - 1]);
    assert.deepEqual(percentiles(values), {
      samples: size,
      p50: expected(0.5),
      p95: expected(0.95),
      p99: expected(0.99),
    });
  }
  assert.equal(percentiles([]), null);
  assert.equal(percentiles([0.032], 100)?.p95, 0.04);
});

import { partition, sendGroups, fleetConcurrency } from "./gps-generators.ts";

test("distributed profiles require a supported schedule and fleet size", () => {
  for (const generator of ["spread", "burst", "pipeline", "batch"]) {
    for (const preset of [presets.fleet5k, presets.fleet10k]) {
      const c = parseConfig({ ...preset, generator });
      assert.equal(c.generator, generator);
      assert(isFleet(c));
    }
    assert.throws(() => parseConfig({ ...presets.original, generator }));
  }
  assert.throws(() => parseConfig({ ...presets.fleet, generator: "invalid" }));
});

test("four generators cover every rider once including uneven shard sizes", () => {
  for (const size of [5000, 5003, 10000]) {
    const riders = Array.from({ length: size }, (_, i) => ({
      id: String(i),
      token: "test",
    }));
    const shards = partition(riders, 4, true);
    assert.equal(shards.length, 4);
    assert.deepEqual(
      shards.flatMap((s) => s.riders),
      riders,
    );
    for (const shard of shards) {
      assert.equal(shard.riders[0].id, String(shard.offset));
      assert(shard.spread);
    }
  }
});

test("sub-millisecond replica samples retain precision above the bin threshold", () => {
  const values = Array.from({ length: 12000 }, (_, i) => (i % 100) / 1000);
  assert.deepEqual(percentiles(values, 100), {
    samples: 12000,
    p50: 0.05,
    p95: 0.1,
    p99: 0.1,
  });
});

import { parseFrame } from "./gps-pipeline.ts";
test("pipelining requires a fleet and an explicit schedule", () => {
  const config = parseConfig({ ...presets.fleet10k, generator: "pipeline" });
  assert(isFleet(config));
  assert.equal(config.generator, "pipeline");
  assert.throws(() =>
    parseConfig({ ...presets.original, generator: "pipeline" }),
  );
});
test("pipelined replies accept split and concatenated frames and reject failed acknowledgements", () => {
  const frame = (updated: boolean) => {
    const body = JSON.stringify({ updated, redisMs: 2, serverMs: 3 });
    return (
      "HTTP/1.1 200 OK\r\nContent-Length: " + body.length + "\r\n\r\n" + body
    );
  };
  const good = frame(true);
  for (let i = 0; i < good.length; i++)
    assert.equal(parseFrame(good.slice(0, i)), undefined);
  assert.equal(parseFrame(good + good)?.end, good.length);
  assert.throws(() => parseFrame(frame(false)));
  assert.throws(() =>
    parseFrame(good.replace("200 OK", "429 Too Many Requests")),
  );
});

import { Distribution } from "./load-latency.ts";
test("incremental per-wave distributions match combined percentiles", () => {
  const samples = Array.from({ length: 12003 }, (_, i) => (i % 113) / 13);
  const hist = new Distribution(100);
  assert.equal(hist.summary(), null);
  hist.add(samples.slice(0, 120));
  assert.deepEqual(hist.summary(), percentiles(samples.slice(0, 120), 100));
  hist.add(samples.slice(120));
  assert.deepEqual(hist.summary(), percentiles(samples, 100));
});

import { byStore } from "./gps-generators.ts";
test("batch groups preserve every rider and target one Redis shard each", () => {
  const actors = Array.from({ length: 10000 }, (_, i) => ({
    id: (i % 256).toString(16).padStart(2, "0") + "-" + i,
    token: "test",
  }));
  for (const n of [4, 6]) {
    const shards = byStore(actors, n);
    const all = shards.flatMap((s) => s.riders);
    assert.equal(all.length, actors.length);
    assert.deepEqual(new Set(all), new Set(actors));
    let offset = 0;
    shards.forEach((s, i) => {
      assert.equal(s.offset, offset);
      assert(s.riders.every((r) => parseInt(r.id.slice(0, 2), 16) % n === i));
      offset += s.riders.length;
    });
  }
});

import { traceWave } from "./load-latency.ts";
test("wave p99 pairs one rider with its own shard and batch timings", () => {
  const group = (scheduled: number[]) => ({
    scheduled,
    server: scheduled.map((x) => x / 2),
    redis: scheduled.map((x) => x / 4),
    session: scheduled,
    validate: scheduled,
    traces: [
      {
        from: 0,
        startMs: 1,
        socketMs: 2,
        retries: 0,
        queueMs: 3,
        queryMs: 4,
        lookupSize: 10,
      },
    ],
  });
  const slow = group([300, 150]);
  slow.traces.push({ ...slow.traces[0], from: 1, retries: 1, queryMs: 44 });
  const wave = traceWave([group(Array(98).fill(20)), slow]);
  assert.equal(wave.p95, 20);
  assert.equal(wave.p99, 150);
  assert.equal(wave.tail.shard, 2);
  assert.equal(wave.tail.query, 44);
  assert.equal(wave.tail.redis, 37.5);
  assert.equal(wave.overBudget, 2);
  assert.equal(wave.retries, 1);
});

test("bounded batches keep every group including an uneven final batch", async () => {
  const indices: number[] = [];
  let active = 0,
    peak = 0;
  await sendGroups(37, async (index) => {
    indices.push(index);
    peak = Math.max(peak, ++active);
    await new Promise<void>((resolve) => setImmediate(resolve));
    active--;
  });
  assert.deepEqual(
    indices,
    Array.from({ length: 37 }, (_, i) => i),
  );
  assert.equal(peak, fleetConcurrency);
  assert.equal(active, 0);
});
