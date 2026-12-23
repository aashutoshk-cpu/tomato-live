import { readFileSync } from "node:fs";
import { presets, parseConfig, isFleet } from "./load-config.ts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";

function local(q: FastifyRequest) {
  return (
    q.ip === "127.0.0.1" && ["127.0.0.1", "localhost"].includes(q.hostname)
  );
}
export function loadMode(app: FastifyInstance) {
  const fleetResults = JSON.parse(
    readFileSync(new URL("./data/fleet-results.json", import.meta.url), "utf8"),
  );
  const distributedResults = JSON.parse(
    readFileSync(
      new URL("./data/distributed-results.json", import.meta.url),
      "utf8",
    ),
  );
  let job: ChildProcess | undefined;
  let state: any = { status: "idle", history: [] };
  function stop() {
    if (!job || state.status === "stopping") return;
    state.status = "stopping";
    job.send("stop");
  }
  app.get("/demo/soak", async (q, r) => {
    if (!local(q)) return r.code(403).send({});
    r.header("Cache-Control", "no-store");
    try {
      return r
        .type("application/json")
        .send(
          readFileSync(new URL("./data/soak.json", import.meta.url), "utf8"),
        );
    } catch (error: any) {
      if (error.code === "ENOENT") return { status: "idle" };
      throw error;
    }
  });
  app.get("/demo/load", async (q, r) => {
    if (!local(q)) return r.code(403).send({});
    return r
      .header("Cache-Control", "no-store")
      .send({ ...state, presets, fleetResults, distributedResults });
  });
  app.post("/demo/load", async (q, r) => {
    if (
      !local(q) ||
      q.headers.origin !== "http://" + q.headers.host ||
      q.headers["x-tomato-load"] !== "1"
    )
      return r.code(403).send({});
    const {
      action,
      id,
      config: input = presets.concurrent,
    } = (q.body || {}) as any;
    if (action === "stop" && id === state.id && job) {
      stop();
      return state;
    }
    if (action !== "start" || job) return r.code(409).send(state);
    let config;
    try {
      config = parseConfig(input);
    } catch (e) {
      return r.code(400).send({ error: (e as Error).message });
    }
    state = {
      config,
      id: randomUUID(),
      status: "running",
      phase: "Preparing sandbox",
      history: [],
    };
    // Never inherit --env-file, provider keys, live credentials or database URLs.
    const child = (job = fork("load-runner.ts", [], {
      execArgv: [],
      env: {
        LOAD_CONFIG: JSON.stringify(config),
        PATH: process.env.PATH,
        LANG: "C",
        TZ: "UTC",
      },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    }));
    child.on("message", (sample: any) => {
      if (job !== child || state.status !== "running") return;
      if (sample.tracking)
        state.history.push({
          s: Math.round(sample.elapsed / 1000),
          users: sample.tracking.users,
          waiting: sample.dispatch.waiting,
          assigned: sample.dispatch.assigned,
          pending: sample.dispatch.pending,
        });
      Object.assign(state, sample);
    });
    child.on("error", () => {
      state.error = "Could not launch the local test runner.";
    });
    child.once("close", (code) => {
      if (job !== child) return;
      job = undefined;
      state.status =
        state.status === "stopping"
          ? "stopped"
          : code === 0 && state.phase === "Verified"
            ? "passed"
            : "failed";
      if (state.status === "passed" && isFleet(config)) {
        const {
          redisStats,
          latency,
          profile,
          delivered,
          elapsed,
          streamErrors,
          clientLoopMaxMs,
        } = state;
        const dest = config.generator ? distributedResults : fleetResults;
        const key = config.generator
          ? config.generator + config.riders
          : config.riders;
        dest[key] = {
          generators: state.generators,
          config,
          redisStats,
          latency,
          profile,
          delivered,
          elapsed,
          streamErrors,
          clientLoopMaxMs,
        };
      }
      if (state.status === "failed" && !state.error)
        state.error = "The isolated test exited early. Check the server log.";
    });
    return state;
  });
  app.addHook("onClose", async () => stop());
}
