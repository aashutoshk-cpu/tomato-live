// Nearest rank. Use raw >=100 counts because displayed latencies round up.
export function underLimit(count, overBudget, percentile) {
  return (
    count > 0 && overBudget <= Math.floor((count * (100 - percentile)) / 100)
  );
}

export function summarize(d) {
  const { waveTrace: waves, minutes, scheduled } = d.generators;
  const weighted = (samples, key) => {
    const duration = samples.reduce((n, s) => n + s.ms, 0);
    return duration
      ? samples.reduce((n, s) => n + s.ms * s[key], 0) / duration
      : null;
  };
  const misses = (rows) => rows.reduce((n, w) => n + w.overBudget, 0);
  const rows = minutes.map((m, i) => {
    const start = i * 12;
    const group = waves.slice(start, start + 12);
    const cpu = d.cpuSamples.filter(
      (s) => s.wave > start && s.wave <= start + 12,
    );
    return {
      ...m,
      host: weighted(cpu, "host"),
      overBudget: misses(group),
      slowWaves: group.filter(
        (w) => !underLimit(d.config.riders, w.overBudget, 99),
      ).length,
    };
  });
  const overBudget = misses(waves);
  const metrics = [95, 99].map((p) => {
    const key = "p" + p;
    const slow = waves.filter(
      (w) => !underLimit(d.config.riders, w.overBudget, p),
    ).length;
    const worst = Math.max(...waves.map((w) => w[key]));
    return {
      key,
      value: scheduled[key],
      ok: underLimit(scheduled.samples, overBudget, p),
      minutes: rows.filter((m) => underLimit(m.samples, m.overBudget, p))
        .length,
      waves: waves.length - slow,
      worst,
      wave: waves.findIndex((w) => w[key] === worst) + 1,
    };
  });
  return {
    rows,
    metrics,
    overBudget,
    retries: waves.reduce((n, w) => n + w.retries, 0),
    host: weighted(d.cpuSamples, "host"),
    cores: weighted(d.cpuSamples, "workerCores"),
  };
}

// Keep host utilization separate from the fraction of waves over target.
// The CPU reading is over the interval ending at the reported wave.
export function pressureBuckets(d) {
  const groups = [
    { label: "Below 70%" },
    { label: "70–89.9%" },
    { label: "90% and up" },
  ].map((g) => ({ ...g, count: 0, slow95: 0, slow99: 0 }));
  for (const { wave, host } of d.cpuSamples) {
    const sample = d.generators.waveTrace[wave - 1];
    if (!sample) continue;
    const bucket = groups[host < 70 ? 0 : host < 90 ? 1 : 2];
    bucket.count++;
    if (!underLimit(d.config.riders, sample.overBudget, 95)) bucket.slow95++;
    if (!underLimit(d.config.riders, sample.overBudget, 99)) bucket.slow99++;
  }
  return groups;
}
