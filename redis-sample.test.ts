import test from "node:test";
import assert from "node:assert/strict";
import { counters, monitorRedis } from "./redis-sample.ts";
import { parseConfig, presets } from "./load-config.ts";

function sample(writes: number, cpu: number, rss: number) {
  return [
    "# Memory",
    "used_memory:800",
    "used_memory_peak:990",
    "used_memory_rss:" + rss,
    "used_cpu_user:" + cpu,
    "used_cpu_sys:1",
    "evicted_keys:0",
    "connected_clients:5",
    "total_commands_processed:" + (40 + writes * 6),
    "config_file:private",
    writes
      ? "cmdstat_geoadd:calls=" +
        writes +
        ",usec=3000,usec_per_call=3.00,rejected_calls=0,failed_calls=0"
      : "",
  ].join("\r\n");
}
test("Redis metrics distinguish synchronized GPS bursts from average throughput", () => {
  const measure = monitorRedis();
  const initial = measure(sample(0, 0, 900), 100);
  assert.equal(initial.writes, 0);
  assert.equal(initial.geoUs, null);
  const burst = measure(sample(1000, 0.125, 1100), 1100);
  assert.equal(burst.writeRate, 1000);
  assert.equal(burst.cpu, 12.5);
  assert.equal(burst.geoUs, 3);
  const idle = measure(sample(1000, 0.25, 1000), 5100);
  assert.equal(idle.writeRate, 0);
  assert.equal(idle.peakWrites, 1000);
  assert.equal(idle.avgWrites, 200);
  assert.equal(idle.avgOps, 1200);
  assert.equal(idle.peakRss, 1100);
  assert.equal(idle.avgCpu, 5);
  assert.equal(idle.peakCpu, 12.5);
  assert.equal("config_file" in idle, false);
  assert.throws(() => counters(""), /Missing Redis counter/);
});
test("fleet profile creates a thousand riders independently of the viewer count", () => {
  assert.deepEqual(parseConfig(presets.fleet), {
    ...presets.original,
    riders: 1000,
  });
});

import { aggregate } from "./redis-sample.ts";
test("sharded GPS counts sum writes and weight GEOADD timings by call count", () => {
  const stats = aggregate([
    sample(300, 0.75, 900),
    sample(100, 0.5, 850).replace("call=3.00", "call=7.00"),
  ]);
  assert.equal(stats.writes, 400);
  assert.equal(stats.cpu, 3.25);
  assert.equal(stats.rss, 1750);
  assert.equal(stats.geoUs, 4);
  assert.equal(aggregate([sample(0, 0, 0)]).geoUs, null);
});
