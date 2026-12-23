import { fork } from "node:child_process";
import { Worker } from "node:worker_threads";
import { cpus } from "node:os";
import { once } from "node:events";
import { writeFileSync, renameSync, readFileSync, existsSync } from "node:fs";
import { soakConfig } from "./load-config.ts";

const mode = process.argv[2] === "--smoke" ? "smoke" : "full";
const config = soakConfig(mode);
const path = mode === "full" ? "data/soak.json" : "data/soak-smoke.json";
const baselinePath = "data/soak-simulators.json";
const baseline =
  mode === "full" && existsSync(baselinePath)
    ? JSON.parse(readFileSync(baselinePath, "utf8"))
    : undefined;
if (baseline) delete baseline.baseline;
const cores = cpus().length;
const threads = Math.max(1, Math.floor(cores / 2));
const workers = Array.from(
  { length: threads },
  () =>
    new Worker(
      `
 const {parentPort}=require('node:worker_threads');
 parentPort.postMessage('ready');
 let n=1;
 for(;;){
   for(let i=0;i<1000000;i++)n=Math.imul(n,1664525)+1013904223|0;
   if(n===0)parentPort.postMessage(n);
 }
`,
      { eval: true, env: {}, execArgv: [] },
    ),
);
function cpu() {
  const counts = cpus().reduce(
    ([idle, total], { times: t }) => [
      idle + t.idle,
      total + Object.values(t).reduce((a, b) => a + b, 0),
    ],
    [0, 0],
  );
  const use = process.cpuUsage();
  return {
    idle: counts[0],
    total: counts[1],
    ms: performance.now(),
    busy: (use.user + use.system) / 1000,
  };
}
const started = new Date().toISOString();
const cpuSamples: {
  wave: number;
  ms: number;
  host: number;
  workerCores: number;
}[] = [];
let last: any,
  verified = false,
  stopping = false;
function save(status: string) {
  const data = {
    started,
    updated: new Date().toISOString(),
    status,
    config,
    cores,
    threads,
    cpuSamples,
    baseline,
    simulators: process.argv.includes("--simulators-closed")
      ? "closed"
      : "unspecified",
    ...last,
  };
  writeFileSync(path + ".tmp", JSON.stringify(data) + "\n");
  renameSync(path + ".tmp", path);
}
try {
  await Promise.all(workers.map((w) => once(w, "message")));
  const runner = fork("load-runner.ts", [], {
    execArgv: [],
    env: { PATH: process.env.PATH, TOMATO_SOAK: mode },
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  const done = once(runner, "close");
  function stop() {
    stopping = true;
    if (runner.connected) runner.send("stop");
  }
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  let previous = cpu();
  save("running");
  runner.on("message", (d: any) => {
    if (d.error) {
      console.error(d.error);
      return;
    }
    if (!d.generators) return;
    const waves = d.generators.waveTrace.length;
    if (!waves || (waves === cpuSamples.at(-1)?.wave && d.phase !== "Verified"))
      return;
    if (waves > (cpuSamples.at(-1)?.wave ?? 0)) {
      const c = cpu();
      cpuSamples.push({
        wave: waves,
        ms: Math.round(c.ms - previous.ms),
        host: +(
          100 *
          (1 - (c.idle - previous.idle) / (c.total - previous.total))
        ).toFixed(1),
        workerCores: +((c.busy - previous.busy) / (c.ms - previous.ms)).toFixed(
          2,
        ),
      });
      previous = c;
    }
    const { elapsed, delivered, redisStats, generators, streamErrors, phase } =
      d;
    last = { elapsed, delivered, redisStats, generators, streamErrors, phase };
    verified = phase === "Verified";
    save("running");
    if (waves % 12 === 0 || waves === 1 || verified)
      console.log({
        waves,
        delivered,
        scheduled: generators.scheduled,
        lastMinute: generators.minutes.at(-1),
        cpu: cpuSamples.at(-1),
        rotations: generators.rotations,
      });
  });
  const [code] = await done;
  const passed =
    code === 0 &&
    verified &&
    last.elapsed >= config.duration * 1000 &&
    last.generators.scheduled.samples === (config.riders * config.duration) / 5;
  save(passed ? "completed" : stopping ? "stopped" : "failed");
  if (!passed) process.exitCode = 1;
} finally {
  await Promise.all(workers.map((w) => w.terminate()));
}
