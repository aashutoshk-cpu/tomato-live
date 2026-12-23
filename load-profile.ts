import type { FastifyInstance } from "fastify";
import { pool } from "./db.ts";
import { monitorEventLoopDelay, createHistogram } from "node:perf_hooks";

export function profileApi(app: FastifyInstance) {
  const lag = monitorEventLoopDelay({ resolution: 10 });
  lag.enable();
  const timings: Record<string, ReturnType<typeof createHistogram>> = {};
  function record(name: string, value: number) {
    const series = (timings[name] ??= createHistogram());
    series.record(Math.max(1, Math.round(value * 1000)));
  }
  let maxQueue = 0;
  // GPS replicas return individual timings to the coordinator.
  if (process.env.GPS_REPLICA === "1") {
    app.decorateRequest("gpsArrival", 0);
    app.addHook("onRequest", (q, _, next) => {
      (q as any).gpsArrival = performance.now();
      next();
    });
  } else
    app.addHook("onResponse", (q, r, done) => {
      const path = q.routeOptions.url;
      if (path === "/api/orders") record("createServer", r.elapsedTime);
      if (path === "/api/riders/:id/location")
        record("gpsServer", r.elapsedTime);
      if (path === "/api/riders/:id/offers")
        record("offersServer", r.elapsedTime);
      done();
    });
  return {
    start() {
      return performance.now();
    },
    end(name: string, start: number) {
      record(name, performance.now() - start);
    },
    queue() {
      maxQueue = Math.max(maxQueue, pool.waitingCount);
    },
    summary() {
      return {
        maxQueue,
        serverLoopMaxMs: lag.max / 1e6,
        p95: Object.fromEntries(
          Object.entries(timings).map(([k, v]) => [k, v.percentile(95) / 1000]),
        ),
      };
    },
  };
}
