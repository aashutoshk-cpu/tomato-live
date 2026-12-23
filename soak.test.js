import test from "node:test";
import assert from "node:assert/strict";
import { summarize, underLimit } from "./web/soak-metrics.js";
import { parseConfig, soakConfig } from "./load-config.ts";
import { traceWave } from "./load-latency.ts";

test("long duration is restricted to the local runner", () => {
  const c = soakConfig("full");
  assert.equal((c.riders * c.duration) / 5, 3600000);
  assert.throws(() => parseConfig(c));
  assert.throws(() => soakConfig("bad"));
  assert.equal(soakConfig("smoke").duration, 20);
});

test("a rounded wave of 100ms may pass, a raw 100ms is slow", () => {
  const scheduled = Array(99).fill(99.996).concat(100);
  const sample = {
    scheduled,
    server: scheduled,
    redis: scheduled,
    validate: scheduled,
    session: scheduled,
    traces: [
      {
        from: 0,
        retries: 0,
        startMs: 0,
        socketMs: 0,
        queueMs: 0,
        queryMs: 0,
        lookupSize: 1,
      },
    ],
  };
  const w = traceWave([sample]);
  assert.equal(w.p99, 100);
  assert.equal(w.overBudget, 1);
  assert.equal(underLimit(100, w.overBudget, 99), true);
  assert.equal(underLimit(100, 2, 99), false);
  assert.equal(underLimit(10000, 500, 95), true);
  assert.equal(underLimit(10000, 501, 95), false);
});

test("a bad wave can be hidden by a passing minute, CPU is time weighted", () => {
  const d = {
    config: { riders: 10000 },
    cpuSamples: [
      { wave: 1, ms: 2000, host: 40, workerCores: 4 },
      { wave: 2, ms: 4000, host: 70, workerCores: 4.75 },
    ],
    generators: {
      waveTrace: Array.from({ length: 13 }, (_, i) => ({
        overBudget: i === 2 ? 600 : i === 12 ? 1600 : 0,
        p95: 80,
        p99: 90,
        retries: 0,
      })),
      minutes: [{ samples: 120000 }],
      scheduled: { samples: 130000, p95: 86, p99: 105 },
    },
  };
  const { rows, metrics, host, cores } = summarize(d);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].slowWaves, 1);
  assert.equal(metrics[1].minutes, 1);
  assert.equal(metrics[1].waves, 11);
  assert.equal(metrics[1].ok, false);
  assert.equal(metrics[0].ok, true);
  assert.equal(host, 60);
  assert.equal(cores, 4.5);
});

import { pressureBuckets } from "./web/soak-metrics.js";
test("CPU comparison uses reported wave numbers and strict raw p99 misses", () => {
  const data = {
    config: { riders: 10000 },
    cpuSamples: [
      { wave: 1, host: 69.9 },
      { wave: 3, host: 70 },
      { wave: 4, host: 90 },
    ],
    generators: {
      waveTrace: [100, 502, 101, 501].map((overBudget) => ({ overBudget })),
    },
  };
  assert.deepEqual(
    pressureBuckets(data).map((g) => [g.count, g.slow95, g.slow99]),
    [
      [1, 0, 0],
      [1, 0, 1],
      [1, 1, 1],
    ],
  );
});
