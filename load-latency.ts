// Aggregate once as each generator reports. Preserve nearest-rank values
// without retaining a full test's worth of raw ping timings in the coordinator.
export class Distribution {
  private bins = new Map<number, number>();
  private scale: number;
  count = 0;
  constructor(scale = 1) {
    this.scale = scale;
  }
  add(samples: number[]) {
    for (const sample of samples) {
      const key = Math.ceil(sample * this.scale);
      this.bins.set(key, (this.bins.get(key) ?? 0) + 1);
    }
    this.count += samples.length;
  }
  summary() {
    if (!this.count) return null;
    const { bins, count, scale } = this;
    const keys = [...bins.keys()].sort((a, b) => a - b);
    const rank = (q: number) => {
      let remaining = Math.ceil(count * q);
      for (const key of keys)
        if ((remaining -= bins.get(key)!) <= 0) return key / scale;
      throw Error("Empty latency distribution");
    };
    return {
      samples: count,
      p50: rank(0.5),
      p95: rank(0.95),
      p99: rank(0.99),
    };
  }
}

export function percentiles(samples: number[], scale = 1) {
  if (!samples.length) return null;
  if (samples.length > 10000) {
    const distribution = new Distribution(scale);
    distribution.add(samples);
    return distribution.summary();
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const pct = (q: number) =>
    Math.ceil(sorted[Math.ceil(q * sorted.length) - 1] * scale) / scale;
  return {
    samples: sorted.length,
    p50: pct(0.5),
    p95: pct(0.95),
    p99: pct(0.99),
  };
}

// Associate stages with the same fix, rather than subtracting unrelated percentiles.
export type BatchTrace = {
  from: number;
  startMs: number;
  socketMs: number;
  retries: number;
  queueMs: number;
  queryMs: number;
  lookupSize: number;
};
export function traceWave(
  results: {
    scheduled: number[];
    server: number[];
    redis: number[];
    session?: number[];
    validate?: number[];
    traces?: BatchTrace[];
  }[],
) {
  const ranked = results
    .flatMap((s, shard) =>
      s.scheduled.map((ms, index) => ({ ms, shard, index })),
    )
    .sort((a, b) => a.ms - b.ms);
  if (!ranked.length) throw Error("Empty GPS wave");
  const rank = (q: number) => ranked[Math.ceil(ranked.length * q) - 1];
  const { ms, shard, index } = rank(0.99);
  const sample = results[shard];
  const trace = sample.traces?.findLast((b) => b.from <= index);
  if (!trace || !sample.session || !sample.validate)
    throw Error("Missing GPS batch timing");
  const round = (v: number) => Math.round(v * 100) / 100;
  return {
    p95: Math.ceil(rank(0.95).ms),
    p99: Math.ceil(ms),
    overBudget: ranked.filter((s) => s.ms >= 100).length,
    retries: results.reduce(
      (n, s) => n + (s.traces ?? []).reduce((r, b) => r + b.retries, 0),
      0,
    ),
    tail: {
      shard: shard + 1,
      start: round(trace.startMs),
      socket: round(trace.socketMs),
      validate: round(sample.validate[index]),
      session: round(sample.session[index]),
      queue: round(trace.queueMs),
      query: round(trace.queryMs),
      lookupSize: trace.lookupSize,
      redis: round(sample.redis[index]),
      server: round(sample.server[index]),
      retries: trace.retries,
    },
  };
}
