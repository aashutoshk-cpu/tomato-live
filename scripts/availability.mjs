import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const env = process.env;
const site = "https://tomato-live-steel.vercel.app";
const origin = "https://tomato-live-production-7c02d469.up.railway.app";
const repo = "aashutoshk-cpu/tomato-live";
const end = Date.parse("2027-02-01T00:00:00+05:30");
const output = (k) => appendFileSync(env.GITHUB_OUTPUT, k + "=yes\n");
const request = (url, options = {}) =>
  fetch(url, {
    ...options,
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  });
async function json(url, headers, body) {
  const r = await request(url, {
    headers: { ...headers, "Content-Type": "application/json" },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
  if (!r.ok) throw Error("Provider returned HTTP " + r.status);
  return r.json();
}
const github = (path, body) =>
  json(
    "https://api.github.com/repos/" + repo + path,
    { Authorization: "Bearer " + env.GH_TOKEN },
    body,
  );
async function test(url, validate, opts) {
  try {
    return await validate(await request(url, opts));
  } catch {
    return false;
  }
}
async function api(base) {
  const [health, docs, orders] = await Promise.all([
    test(base + "/health", async (r) => {
      const d = await r.json();
      return r.ok && d.ok === true && d.unavailable === 0;
    }),
    test(base + "/docs/json", async (r) => {
      const p = (await r.json()).paths;
      return Boolean(
        r.ok && p["/api/orders/{id}/track"]?.get && p["/api/orders"]?.post,
      );
    }),
    test(base + "/api/orders", (r) => r.status === 400, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }),
  ]);
  return { health, docs, orders };
}
export function classify(page, proxy, direct) {
  if (!direct)
    return page && Object.values(proxy).every(Boolean) ? "healthy" : "vercel";
  if (direct.docs && direct.orders && !direct.health) return "dependency";
  if (!Object.values(direct).every(Boolean)) return "railway";
  return "vercel";
}
export async function inspect() {
  const [page, proxy] = await Promise.all([
    test(
      site + "/",
      async (r) => r.ok && (await r.text()).includes("data-fleet"),
    ),
    api(site),
  ]);
  const direct = Object.values(proxy).every(Boolean) ? null : await api(origin);
  const state = classify(page, proxy, direct);
  console.log({ state, page, proxy, direct });
  return state;
}
export async function cooldown(service) {
  const since = Date.now() - 86400000;
  const runs = await github(
    "/actions/workflows/availability.yml/runs?per_page=100&created=%3E%3D" +
      encodeURIComponent(new Date(since - 900000).toISOString()),
  );
  if (runs.total_count > 100)
    throw Error("Too many recent runs to safely recover");
  for (const run of runs.workflow_runs) {
    if (
      String(run.id) === env.GITHUB_RUN_ID &&
      Number(env.GITHUB_RUN_ATTEMPT) === 1
    )
      continue;
    const { jobs } = await github(
      "/actions/runs/" + run.id + "/jobs?filter=all&per_page=100",
    );
    if (jobs.length >= 100) throw Error("Too many prior attempts");
    if (
      jobs.some((job) =>
        job.steps?.some(
          (s) =>
            s.name === "Recover " + service &&
            s.conclusion !== "skipped" &&
            Date.parse(s.started_at) >= since,
        ),
      )
    )
      return true;
  }
  return false;
}
async function probe() {
  for (const key of ["RAILWAY", "VERCEL"])
    if (env["HAS_" + key] !== "true")
      console.log("::warning::Missing TOMATO_" + key + " recovery secret");
  let state = await inspect();
  for (const ms of [15000, 30000]) {
    if (state === "healthy") return;
    await sleep(ms);
    const next = await inspect();
    if (next === "healthy") return;
    if (next !== state) throw Error("Inconsistent probes. No redeployment.");
  }
  if (state === "dependency")
    throw Error(
      "API reachable but dependencies unhealthy. Check Redis and PostgreSQL.",
    );
  if (env["HAS_" + state.toUpperCase()] !== "true")
    throw Error("Missing recovery secret for " + state);
  if (await cooldown(state))
    throw Error("Recovery paused by 24-hour cooldown for " + state);
  output("incident");
  output(state);
}
export async function recover(service) {
  if (Date.now() >= end) throw Error("Recovery window closed");
  const state = await inspect();
  if (state === "healthy") return;
  if (state !== service) throw Error("Failure changed before recovery");
  if (service === "railway") {
    const url = "https://backboard.railway.com/graphql/v2";
    const query = async (query) => {
      const r = await json(
        url,
        { "Project-Access-Token": env.TOMATO_RAILWAY },
        { query },
      );
      if (r.errors || !r.data) throw Error("Railway rejected operation");
      return r.data;
    };
    const { serviceInstance: s } = await query(
      'query{serviceInstance(serviceId:"8ec19d55-7017-4030-8e9f-61ff7fc938f2",environmentId:"d3e17ab6-0a65-4f78-bd8b-6b1bd8d1eed7"){latestDeployment{id status canRedeploy} domains{serviceDomains{domain}}}}',
    );
    const d = s.latestDeployment;
    if (
      !s.domains.serviceDomains.some((x) => "https://" + x.domain === origin) ||
      !d?.canRedeploy ||
      !["SUCCESS", "CRASHED"].includes(d.status) ||
      !/^[a-f0-9-]{36}$/.test(d.id)
    )
      throw Error("No eligible Tomato API deployment");
    if (Date.now() >= end) throw Error("Recovery window closed");
    await query(
      'mutation{deploymentRedeploy(id:"' +
        d.id +
        '",usePreviousImageTag:true){id}}',
    );
  } else if (service === "vercel") {
    const url = "https://api.vercel.com",
      team = "?teamId=team_r4nacniLwyK1zWfbYB8cMyUK",
      project = "prj_qyV19chaMnKPggDzbtmufDrsZJYp";
    const headers = { Authorization: "Bearer " + env.TOMATO_VERCEL };
    const p = await json(url + "/v9/projects/" + project + team, headers);
    const d = p.targets?.production;
    if (
      p.id !== project ||
      p.name !== "tomato-live" ||
      d?.readyState !== "READY" ||
      !d.id
    )
      throw Error("No ready Tomato production build");
    if (Date.now() >= end) throw Error("Recovery window closed");
    const result = await json(url + "/v13/deployments" + team, headers, {
      name: p.name,
      project,
      deploymentId: d.id,
      target: "production",
    });
    if (!result.id) throw Error("Vercel declined deployment");
  }
}
export async function notify() {
  const title = "Tomato Live availability needs attention";
  const issues = await github(
    "/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100",
  );
  const incident = issues.find(
    (i) =>
      i.title === title &&
      i.user.login === "github-actions[bot]" &&
      !i.pull_request,
  );
  if (env.STATE === "failure" && !incident) {
    const link =
      "https://github.com/" + repo + "/actions/runs/" + env.GITHUB_RUN_ID;
    await github("/issues", {
      title,
      assignees: ["aashutoshk-cpu"],
      body:
        "@aashutoshk-cpu The production check or recovery failed. [Inspect the run](" +
        link +
        ") for the affected service, cooldown or missing credential. This issue closes automatically after a healthy check.",
    });
  } else if (env.STATE === "success" && incident) {
    const r = await request(
      "https://api.github.com/repos/" + repo + "/issues/" + incident.number,
      {
        method: "PATCH",
        headers: {
          Authorization: "Bearer " + env.GH_TOKEN,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ state: "closed" }),
      },
    );
    if (!r.ok) throw Error("Unable to close incident");
  }
}
async function main(mode) {
  if (Date.now() >= end) return;
  if (mode === "probe") return probe();
  if (mode === "notify") return notify();
  if (mode === "verify") {
    for (let i = 0; i < 10; i++) {
      await sleep(20000);
      if ((await inspect()) === "healthy") return;
    }
    throw Error("Still unavailable after recovery");
  }
  if (["vercel", "railway"].includes(mode)) return recover(mode);
  throw Error("Invalid check mode");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv[2]).catch((e) => {
    console.error("::error::" + e.message);
    process.exitCode = 1;
  });
