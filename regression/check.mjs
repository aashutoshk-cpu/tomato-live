// Deterministic release checks. Only record a baseline after assertions pass.
// Use --record on the first run of a suite. Existing snapshots never auto-update.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { simulation, support } from "../site/city.js";
import routes from "../site/city.json" with { type: "json" };
import { predict } from "../site/intent.js";

const base = "https://tomato-live-steel.vercel.app";
async function get(path, status = 200) {
  const res = await fetch(base + path, {
    signal: AbortSignal.timeout(12000),
    redirect: "error",
  });
  assert.equal(res.status, status, path);
  return res;
}
async function health() {
  const state = await (await get("/health")).json();
  assert(state.ok && state.unavailable === 0);
  assert.match(await (await get("/")).text(), /data-fleet/);
}
function fleet() {
  const sim = simulation(routes, 0);
  sim.setSpeed(1, 0);
  const start = sim.snapshot(0);
  assert.equal(start.riders.length, 100);
  assert.equal(start.orders.length, 300);
  const samples = [];
  for (const [i, origin] of start.riders.entries()) {
    const jobs = start.orders.filter((o) => (o.no - 8201) % 100 === i);
    const end = jobs.at(-1).end * 1000;
    const before = sim.snapshot(end - 1).riders[i];
    const after = sim.snapshot(end + 1).riders[i];
    for (const r of [before, after])
      assert(
        Math.hypot(origin.lat - r.lat, origin.lng - r.lng) < 1e-6,
        "route seam " + i,
      );
    for (const job of jobs) {
      const at = (t) => sim.snapshot(t * 1000).orders[job.no - 8201];
      assert.equal(at(job.pickup - 0.01).status, "READY");
      assert.equal(at(job.pickup + 0.01).status, "PICKED_UP");
      assert.equal(at(job.end + 0.01).status, "DELIVERED");
    }
    samples.push({
      rider: origin.id,
      cycleSeconds: Math.round(end / 1000),
      pickupSeconds: jobs.map((o) => Math.round(o.pickup - o.begin)),
    });
  }
  const change = simulation(routes, 0);
  for (const [t, speed] of [
    [1234, 15],
    [5700, 1],
    [9251, 6],
  ]) {
    const pos = () => change.snapshot(t).riders.map((r) => [r.lat, r.lng]);
    const old = pos();
    change.setSpeed(speed, t);
    assert.deepEqual(pos(), old);
  }
  return samples;
}
function intents() {
  const groups = {
    getOrderStatus: [
      "track my order",
      "order update",
      "is my meal ready",
      "what is the status",
    ],
    getRiderLocation: [
      "where is my rider",
      "track my driver",
      "courier location",
      "delivery partner GPS",
    ],
    getDeliveryETA: [
      "when will it arrive",
      "minutes left",
      "ETA?",
      "how long until delivery",
    ],
    classifyDelayReason: [
      "why is it slow",
      "why is my order delayed",
      "stuck waiting",
      "why is it late",
    ],
  };
  const picked = { status: "PICKED_UP", location: {}, eta_minutes: 11 };
  const delivered = { status: "DELIVERED", eta_minutes: 0 };
  const cases = [];
  for (const [tool, phrases] of Object.entries(groups))
    for (const q of phrases) {
      for (const text of [q, "  " + q.toUpperCase() + "?!"])
        assert.equal(predict(text), tool, text);
      const active = support(q, picked, "Rider 012"),
        finished = support(q, delivered, "Rider 012");
      assert.doesNotMatch(finished, /Rider 012|11 min/);
      assert.doesNotMatch(active, /has arrived|was delivered/);
      if (tool === "getDeliveryETA") assert.match(active, /11 min/);
      if (tool === "getRiderLocation") assert.match(active, /Rider 012/);
      cases.push({ q, tool, active, finished });
    }
  return cases;
}
async function mobile() {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const results = [];
    for (const width of [320, 360, 390, 430]) {
      const page = await browser.newPage({
        viewport: { width, height: 844 },
        reducedMotion: "reduce",
      });
      await page.route("**/*", (route) =>
        new URL(route.request().url()).origin === base
          ? route.continue()
          : route.abort(),
      );
      await page.goto(base + "/#customer", {
        waitUntil: "domcontentloaded",
        timeout: 20000,
      });
      await page.locator("#freshness").waitFor({ timeout: 12000 });
      const read = () =>
        page.evaluate(() => ({
          fits: document.documentElement.scrollWidth <= innerWidth + 1,
          namedBack: !!document.querySelector(".tripbar a[aria-label]"),
          inputLabel: document
            .querySelector("form input")
            ?.getAttribute("aria-label"),
          stage: document
            .querySelector('[aria-current="step"]')
            ?.textContent.trim(),
          reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
        }));
      const info = await read();
      assert(
        info.fits && info.namedBack && info.inputLabel && info.reduced,
        JSON.stringify({ width, ...info }),
      );
      assert.equal(info.stage, "Picked up");
      await page.getByRole("button", { name: "ETA?", exact: true }).click();
      await page.locator("#messages p:not(.mine)").waitFor({ timeout: 4000 });
      assert((await read()).fits);
      results.push({ width, ...info });
      await page.close();
    }
    return results;
  } finally {
    await browser.close();
  }
}
async function contract() {
  const spec = await (await get("/docs/json")).json();
  const operations = [];
  for (const [path, item] of Object.entries(spec.paths).sort()) {
    if (!path.startsWith("/api/")) continue;
    for (const method of ["get", "post"])
      if (item[method]) {
        const op = item[method],
          schema = op.requestBody?.content?.["application/json"]?.schema;
        operations.push({
          path,
          method,
          required: [...(schema?.required || [])].sort(),
          parameters: (op.parameters || []).map((p) => p.name).sort(),
        });
      }
  }
  for (const key of [
    "post /api/orders",
    "get /api/orders/{id}/track",
    "post /api/support/ask",
    "post /api/riders/{id}/location",
    "post /api/payments/webhook",
    "post /api/eval/actors",
  ]) {
    assert(
      operations.some((o) => o.method + " " + o.path === key),
      key,
    );
  }
  await get("/api/admin/metrics", 401);
  await get("/demo/city", 404);
  return operations;
}
const suites = { fleet, intents, mobile, contract };
const key = process.argv[2];
assert(Object.hasOwn(suites, key));
await health();
const result = await suites[key]();
const path = "regression/" + key + ".json";
const json = JSON.stringify(result, null, 2) + "\n";
if (existsSync(path))
  assert.deepEqual(
    result,
    JSON.parse(readFileSync(path, "utf8")),
    key + " regression",
  );
else if (process.argv.includes("--record"))
  writeFileSync(path, json, { flag: "wx" });
console.log(key, result.length, "cases passed");
