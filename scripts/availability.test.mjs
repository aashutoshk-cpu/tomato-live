import test from "node:test";
import assert from "node:assert/strict";
import { classify, recover, cooldown, notify } from "./availability.mjs";

const good = { health: true, docs: true, orders: true };
const bad = { health: false, docs: false, orders: false };
const domain = "tomato-live-production-7c02d469.up.railway.app";
test("distinguishes frontend, origin and dependency failures", () => {
  assert.equal(classify(true, good, null), "healthy");
  assert.equal(classify(false, good, null), "vercel");
  assert.equal(classify(true, bad, good), "vercel");
  assert.equal(classify(true, bad, bad), "railway");
  assert.equal(classify(true, bad, { ...good, health: false }), "dependency");
});
for (const provider of ["vercel", "railway"])
  test(
    provider + " recovery targets only existing production deployment",
    async (t) => {
      t.mock.method(Date, "now", () => Date.parse("2026-12-26T06:00:00Z"));
      let writes = 0;
      t.mock.method(globalThis, "fetch", async (url, opts) => {
        const host = new URL(url).hostname;
        if (provider === "vercel" && host === domain) {
          if (url.endsWith("/health"))
            return Response.json({ ok: true, unavailable: 0 });
          if (url.endsWith("/docs/json"))
            return Response.json({
              paths: {
                "/api/orders/{id}/track": { get: {} },
                "/api/orders": { post: {} },
              },
            });
          return new Response("", { status: 400 });
        }
        if (host === domain || host === "tomato-live-steel.vercel.app")
          return new Response("down", { status: 503 });
        if (provider === "railway") {
          assert.equal(host, "backboard.railway.com");
          const { query } = JSON.parse(opts.body);
          if (query.startsWith("query"))
            return Response.json({
              data: {
                serviceInstance: {
                  latestDeployment: {
                    id: "a".repeat(36),
                    canRedeploy: true,
                    status: "CRASHED",
                  },
                  domains: { serviceDomains: [{ domain }] },
                },
              },
            });
          assert.match(query, /deploymentRedeploy.*usePreviousImageTag:true/);
          writes++;
          return Response.json({ data: { deploymentRedeploy: { id: "ok" } } });
        }
        assert.equal(host, "api.vercel.com");
        if (!opts.body)
          return Response.json({
            id: new URL(url).pathname.split("/").at(-1),
            name: "tomato-live",
            targets: { production: { id: "ready", readyState: "READY" } },
          });
        assert.equal(JSON.parse(opts.body).deploymentId, "ready");
        writes++;
        return Response.json({ id: "new" });
      });
      await recover(provider);
      assert.equal(writes, 1);
    },
  );
test("expiry and per-provider cooldown", async (t) => {
  t.mock.method(Date, "now", () => Date.parse("2027-01-31T18:30:00Z"));
  await assert.rejects(recover("vercel"), /closed/);
  t.mock.method(globalThis, "fetch", async (url) =>
    Response.json(
      url.includes("workflows")
        ? { workflow_runs: [{ id: 999 }] }
        : {
            jobs: [
              {
                steps: [
                  {
                    name: "Recover railway",
                    conclusion: "failure",
                    started_at: new Date(Date.now() - 360000).toISOString(),
                  },
                ],
              },
            ],
          },
    ),
  );
  assert.equal(await cooldown("railway"), true);
  assert.equal(await cooldown("vercel"), false);
});
test("one assigned incident, closed on recovery", async (t) => {
  let issues = [],
    writes = 0;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (!opts.body) return Response.json(issues);
    writes++;
    const body = JSON.parse(opts.body);
    if (opts.method === "POST") {
      assert.deepEqual(body.assignees, ["aashutoshk-cpu"]);
      issues.push({
        ...body,
        user: { login: "github-actions[bot]" },
        number: 1,
      });
    } else assert.equal(body.state, "closed");
    return Response.json({});
  });
  process.env.STATE = "failure";
  await notify();
  await notify();
  assert.equal(writes, 1);
  process.env.STATE = "success";
  await notify();
  assert.equal(writes, 2);
});
