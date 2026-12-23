import {
  type LoadConfig,
  presets,
  soakConfig,
  parseConfig,
  timeoutMs,
} from "./load-config.ts";
// Both local entry points start services with a fresh allowlisted environment.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { once } from "node:events";

const faults = process.argv[2] === "--faults";
const integration = faults || process.argv[2] === "--integration";
const control = process.argv[2] === "--fleet-control";
if (!integration && !control && !process.send)
  throw Error("Launch through the local dashboard");
const soak = process.env.TOMATO_SOAK;
const config: LoadConfig = soak
  ? soakConfig(soak)
  : integration
    ? presets.original
    : control
      ? presets.fleet
      : parseConfig(JSON.parse(process.env.LOAD_CONFIG!));
const dir = await mkdtemp("/tmp/tl-");
const secret = () => randomBytes(32).toString("hex");
const env: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  LANG: "C",
  HOME: dir,
  PGHOST: dir,
  PGUSER: "load_test",
  PGDATABASE: "postgres",
  REDIS_SOCKET: dir + "/redis",
  ADMIN_PASSWORD: secret(),
  PAYMENT_WEBHOOK_SECRET: secret(),
  JWT_SECRET: secret(),
  PORT: "0",
  HOST: "127.0.0.1",
  ISOLATED_LOAD: "1",
  TOMATO_SOAK: soak,
  RIDER_FETCH_CONTROL: control ? "1" : "0",
  LOCAL_DEMO: "false",
  EVAL_ENABLED: "true",
  GOOGLE_MAPS_ENABLED: "false",
  GOOGLE_ROUTES_DAILY_LIMIT: "0",
};
const children = new Set<ChildProcess>();
let stopping = false;
let rejectRun: (e: Error) => void;
const abort = new Promise<never>((_, reject) => (rejectRun = reject));
function stop() {
  rejectRun(Error("Stopped"));
}
process.on("disconnect", stop);
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
process.on("message", (m) => {
  if (m === "stop") stop();
});
const timeout = setTimeout(
  () => rejectRun(Error("Time limit reached")),
  timeoutMs(config) + 30000,
);
function send(data: object) {
  if (process.connected) process.send?.(data);
  if (control && "phase" in data && data.phase === "Verified")
    console.log(JSON.stringify({ config, ...data }));
}
function launch(cmd: string, args: string[], service = false, ipc = false) {
  if (stopping) throw Error("Stopped");
  // Give the latency-sensitive local services an interactive scheduling
  // policy on Darwin. Leave load generators and CPU workers unchanged.
  const interactive =
    process.platform === "darwin" &&
    existsSync("/usr/sbin/taskpolicy") &&
    (cmd === "redis-server" || args.includes("--gps-replica"));
  const child = spawn(
    interactive ? "/usr/sbin/taskpolicy" : cmd,
    interactive ? ["-a", "-l", "1", "-t", "1", cmd, ...args] : args,
    {
      env: args.includes("--gps-replica")
        ? { ...env, PORT: "0", GPS_REPLICA: "1" }
        : env,
      stdio: ipc
        ? ["ignore", "ignore", "pipe", "ipc"]
        : ["ignore", "pipe", "pipe"],
    },
  );
  children.add(child);
  let log = "";
  child.stderr?.on("data", (buf) => {
    log = (log + buf).slice(-1400);
  });
  if (integration && args[0] === "--test") child.stdout?.pipe(process.stdout);
  else child.stdout?.resume();
  child.once("error", () =>
    rejectRun(
      Error(
        "Could not start " +
          (cmd === process.execPath ? args[0] : cmd) +
          ". Check the local installation.",
      ),
    ),
  );
  child.once("close", (code) => {
    children.delete(child);
    if (!stopping && (code !== 0 || service)) {
      console.warn("Load test", args[0], log);
      rejectRun(
        Error(
          "Test failed during " +
            (cmd === process.execPath ? args[0] : cmd) +
            ". Check the local server log.",
        ),
      );
    }
  });
  return child;
}
async function run() {
  await once(
    launch("initdb", [
      "-U",
      "load_test",
      "-D",
      dir + "/db",
      "-A",
      "trust",
      "--no-locale",
      "-E",
      "UTF8",
    ]),
    "close",
  );
  const pg = launch(
    "postgres",
    ["-D", dir + "/db", "-k", dir, "-c", "listen_addresses="],
    true,
  );
  const sockets = Array.from(
    {
      length: faults
        ? 2
        : config.generator === "batch" && config.riders > 5000
          ? 6
          : config.generator === "pipeline" || config.generator === "batch"
            ? 4
            : 1,
    },
    (_, i) => dir + "/redis" + (i || ""),
  );
  env.GPS_SOCKETS = sockets.slice(1).join(",");
  for (const socket of sockets) {
    const args = [
      "--port",
      "0",
      "--unixsocket",
      socket,
      "--dbfilename",
      socket.split("/").pop() + ".rdb",
      "--dir",
      dir,
      "--save",
      "",
    ];
    // The fault fixture can stop only the disposable secondary once.
    const restart = faults && socket === sockets[1];
    const instance = launch("redis-server", args, !restart);
    if (restart) {
      env.TEST_SECONDARY_PID = String(instance.pid);
      instance.once("close", (code) => {
        if (!stopping && code === 0)
          setTimeout(() => {
            if (!stopping) launch("redis-server", args, true);
          }, 700).unref();
      });
    }
  }
  for (let i = 0; i < 150; i++) {
    if (
      sockets.every((path) => existsSync(path)) &&
      existsSync(dir + "/.s.PGSQL.5432") &&
      pg.pid
    )
      break;
    await pause(100);
  }
  await once(launch(process.execPath, ["db.ts"]), "close");
  const api = launch(process.execPath, ["api.ts"], true, true);
  const [ready] = await once(api, "message");
  env.PORT = String(ready.port.port);
  if (integration) {
    const replica = launch(
      process.execPath,
      ["api.ts", "--gps-replica"],
      true,
      true,
    );
    const [address] = await once(replica, "message");
    env.TEST_GPS_PORT = String(address.port.port);
    if (faults) {
      const backup = launch(
        process.execPath,
        ["api.ts", "--gps-replica"],
        true,
        true,
      );
      const [second] = await once(backup, "message");
      env.BACKUP_PORT = String(second.port.port);
    }
    await once(
      launch(process.execPath, [
        "--test",
        faults ? "faults.test.ts" : "test.ts",
      ]),
      "close",
    );
    return;
  }
  for (let i = 0; i < 2; i++) launch(process.execPath, ["worker.ts"], true);
  if (config.generator) {
    send({ phase: "Starting GPS replicas" });
    const ports = await Promise.all(
      Array.from(
        {
          length:
            (config.generator === "pipeline" || config.generator === "batch") &&
            config.riders > 5000
              ? 6
              : 4,
        },
        async () => {
          const server = launch(
            process.execPath,
            ["api.ts", "--gps-replica"],
            true,
            true,
          );
          const [bound] = await once(server, "message");
          return bound.port.port;
        },
      ),
    );
    env.GPS_PORTS = ports.join(",");
  }
  send({ phase: "Starting clients" });
  const sim = launch(
    process.execPath,
    ["sim.ts", "--dashboard", JSON.stringify(config)],
    false,
    true,
  );
  sim.on("message", send);
  await once(sim, "close");
}
try {
  await Promise.race([abort, run()]);
} catch (e) {
  if (integration || control) console.error(e);
  process.exitCode = 1;
  send({ error: (e as Error).message });
} finally {
  stopping = true;
  clearTimeout(timeout);
  const closing = [...children].map(async (child) => {
    const done = once(child, "close").catch(() => {});
    child.kill(child.spawnfile === "postgres" ? "SIGINT" : "SIGTERM");
    const force = setTimeout(() => child.kill("SIGKILL"), 4000);
    await done;
    clearTimeout(force);
  });
  await Promise.all(closing);
  await rm(dir, { recursive: true, force: true });
  if (process.connected) process.disconnect();
}
