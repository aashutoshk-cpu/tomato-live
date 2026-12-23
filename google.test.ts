import test from "node:test";
import assert from "node:assert/strict";
import { compute, sample } from "./google.ts";
test("one traffic-aware request, two road legs, interpolation follows corners", async (t) => {
  const leg = {
    duration: "120s",
    polyline: {
      geoJsonLinestring: {
        coordinates: [
          [77, 0],
          [77.01, 0],
          [77.01, 0.01],
        ],
      },
    },
  };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    assert.equal(body.routingPreference, "TRAFFIC_AWARE");
    assert.equal(body.intermediates.length, 1);
    assert(!url.includes("mock-api-key"));
    return Response.json({ routes: [{ legs: [leg, leg] }] });
  });
  const p = { lat: 0, lng: 77 };
  const legs = await compute(p, p, p, "mock-api-key");
  const first = sample(legs[0], 30),
    second = sample(legs[0], 90);
  assert.equal(first.lat, 0);
  assert.equal(second.lng, 77.01);
  assert.equal(second.remaining, 30);
  assert.equal(sample(legs[1], 150).remaining, 0);
});
import { streets } from "./streets.ts";
test("local routes use connected streets for 100 trips even without Google", () => {
  for (let i = 0; i < 100; i++) {
    const [a, b] = streets(
      { lat: 12.94 + i * 0.0006, lng: 77.55 + i * 0.0009 },
      { lat: 12.972, lng: 77.595 },
      { lat: 12.999 - i * 0.0005, lng: 77.55 + i * 0.0007 },
    );
    assert.deepEqual(a.path.at(-1), b.path[0]);
    for (const l of [a, b]) {
      assert(l.seconds > 0);
      assert(l.path.length >= 2);
      assert(Number.isFinite(sample(l, l.seconds / 2).lat));
    }
  }
});

import { refreshDue } from "./google.ts";
test("moving ETA avoids early, near-arrival and repeated checks", () => {
  assert.equal(refreshDue(300000, 0, 121, 0), true);
  assert.equal(refreshDue(299999, 0, 600, 1), false);
  assert.equal(refreshDue(300000, 0, 120, 1), false);
  assert.equal(refreshDue(300000, 0, 121, 2), false);
});
test("after pickup the traffic request starts at current GPS and skips pickup", async (t) => {
  const p = { lat: 12.98, lng: 77.58 };
  const dest = { lat: 12.99, lng: 77.61 };
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, init: RequestInit) => {
      const req = JSON.parse(String(init.body));
      assert.equal(req.routingPreference, "TRAFFIC_AWARE");
      assert.deepEqual(req.intermediates, []);
      assert.equal(req.origin.location.latLng.latitude, p.lat);
      assert.equal(req.destination.location.latLng.longitude, dest.lng);
      return Response.json({
        routes: [
          {
            legs: [
              {
                duration: "275s",
                polyline: {
                  geoJsonLinestring: {
                    coordinates: [
                      [p.lng, p.lat],
                      [dest.lng, dest.lat],
                    ],
                  },
                },
              },
            ],
          },
        ],
      });
    },
  );
  const [leg] = await compute(p, null, dest, "mock-api-key");
  assert.equal(sample(leg, 10).remaining, 265);
});

import { redis } from "./db.ts";
import { routeUsage } from "./google.ts";
test("admin usage reads both UTC counters and rolls over at 05:30 IST", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-22T05:29:59+05:30"),
  });
  let counters: (string | null)[] = ["189", "1"];
  const reads: string[][] = [];
  t.mock.method(redis, "mGet", async (keys: string[]) => {
    reads.push(keys);
    return counters;
  });
  const usage = await routeUsage();
  assert.equal(usage.used, 189);
  assert.equal(usage.refreshUsed, 1);
  assert.equal(usage.remaining, Math.max(0, usage.limit - 189));
  counters = [String(usage.limit), "0"];
  assert.equal((await routeUsage()).remaining, 0);
  counters = [String(usage.limit + 1), "0"];
  assert.equal((await routeUsage()).remaining, 0);
  t.mock.timers.tick(1000);
  counters = [null, null];
  const tomorrow = await routeUsage();
  assert.equal(tomorrow.used, 0);
  assert.equal(tomorrow.refreshUsed, 0);
  assert.equal(tomorrow.remaining, usage.limit);
  assert.deepEqual(reads[0], [
    "demo:routes:2026-12-21",
    "demo:routes:2026-12-21:refresh",
  ]);
  assert.deepEqual(reads.at(-1), [
    "demo:routes:2026-12-22",
    "demo:routes:2026-12-22:refresh",
  ]);
});
