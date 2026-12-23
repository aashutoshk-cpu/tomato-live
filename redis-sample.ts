// Keep INFO inside the sandbox. Only explicitly selected numbers reach the dashboard.
export function counters(info: string) {
  const fields = Object.fromEntries(
    info.split(/\r?\n/).map((line) => line.split(":", 2)),
  );
  const n = (key: string) => {
    const value = Number(fields[key]);
    if (!Number.isFinite(value)) throw Error("Missing Redis counter " + key);
    return value;
  };
  const geo = fields.cmdstat_geoadd;
  return {
    cpu: n("used_cpu_user") + n("used_cpu_sys"),
    commands: n("total_commands_processed"),
    writes: geo ? Number(geo.match(/calls=(\d+)/)?.[1]) : 0,
    geoUs: geo ? Number(geo.match(/usec_per_call=([\d.]+)/)?.[1]) : null,
    memory: n("used_memory"),
    peakMemory: n("used_memory_peak"),
    rss: n("used_memory_rss"),
    evictions: n("evicted_keys"),
    clients: n("connected_clients"),
  };
}
export function aggregate(info: string | string[]) {
  if (typeof info === "string") return counters(info);
  const samples = info.map(counters);
  const total = { ...samples[0] };
  for (const key of Object.keys(total) as (keyof typeof total)[]) {
    if (key !== "geoUs")
      total[key] = samples.reduce((sum, s) => sum + s[key], 0);
  }
  total.geoUs = total.writes
    ? samples.reduce((sum, s) => sum + s.writes * (s.geoUs ?? 0), 0) /
      total.writes
    : null;
  return total;
}
export function monitorRedis() {
  let baseline: ReturnType<typeof counters>, last: typeof baseline;
  let start = 0,
    previous = 0,
    peakCpu = 0,
    peakOps = 0,
    peakWrites = 0,
    peakRss = 0;
  return (info: string | string[], now: number) => {
    const current = aggregate(info);
    if (!baseline) {
      baseline = last = current;
      start = previous = now;
    }
    const dt = (now - previous) / 1000,
      elapsed = (now - start) / 1000;
    const cpu = dt > 0 ? (100 * (current.cpu - last.cpu)) / dt : 0;
    const ops = dt > 0 ? (current.commands - last.commands) / dt : 0;
    const writes = dt > 0 ? (current.writes - last.writes) / dt : 0;
    if (dt >= 0.8) {
      peakCpu = Math.max(cpu, peakCpu);
      peakOps = Math.max(ops, peakOps);
      peakWrites = Math.max(writes, peakWrites);
    }
    peakRss = Math.max(current.rss, peakRss);
    previous = now;
    last = current;
    return {
      ...current,
      writes: current.writes - baseline.writes,
      cpu,
      ops,
      writeRate: writes,
      peakWrites,
      peakOps,
      peakCpu,
      peakRss,
      avgCpu: elapsed ? (100 * (current.cpu - baseline.cpu)) / elapsed : 0,
      avgOps: elapsed ? (current.commands - baseline.commands) / elapsed : 0,
      avgWrites: elapsed ? (current.writes - baseline.writes) / elapsed : 0,
    };
  };
}
