import { enabled, plan, sample, refreshDue } from "./google.ts";
import { api, near, pay, status, accept, offers, gps } from "./client.ts";
import { pool, redis } from "./db.ts";
import { setTimeout as sleep } from "node:timers/promises";
import { randomUUID } from "node:crypto";
if (process.env.LOCAL_DEMO !== "true")
  throw Error("Use a dedicated local database with LOCAL_DEMO=true");
await redis.connect();
import { streets, snap } from "./streets.ts";
import { resume } from "./resume.ts";
const random = (n: number) => Math.random() * n;
const point = () =>
  snap({
    lat: near.lat + random(0.064) - 0.032,
    lng: near.lng + random(0.1) - 0.05,
  });
async function seed() {
  const { customers, riders, restaurants } = await api("eval/actors", null, {
    near,
    customers: 300,
    riders: 100,
    restaurants: 20,
    rider_capacity: 1,
  });
  const stops = restaurants.map((s: any, i: number) => ({
    ...s,
    ...snap({
      lat: near.lat + (Math.floor(i / 5) - 1.5) * 0.015 + random(0.006) - 0.003,
      lng: near.lng + ((i % 5) - 2) * 0.019 + random(0.008) - 0.004,
    }),
  }));
  for (const s of stops)
    await pool.query("update actors set lat=$1,lng=$2 where id=$3", [
      s.lat,
      s.lng,
      s.id,
    ]);
  return {
    customers,
    stops,
    fleet: riders.map((r: any) => ({ ...r, ...point() })),
    orders: [] as any[],
  };
}
const { customers, stops, fleet, orders } = process.argv.includes("--resume")
  ? await resume(process.argv.includes("--recover"))
  : await seed();
let seq = Math.max(8200, ...orders.map((o: any) => o.no)) + 1;
async function create(i: number) {
  const s = stops[i % 20],
    c = customers[i],
    dropoff = point();
  const o = await api(
    "orders",
    c,
    {
      restaurant_id: s.id,
      items: [{ item_id: "meal_1", quantity: 1 }],
      dropoff,
    },
    { "Idempotency-Key": randomUUID() },
    201,
  );
  await pay(o);
  await status(o, s, "ACCEPTED");
  const item = {
    id: o.id,
    no: seq++,
    s,
    dropoff,
    ready:
      Date.now() +
      (orders.length < 300
        ? i < 120
          ? 0
          : random(220000)
        : 90000 + random(150000)),
    sent: false,
    replace: Infinity,
  };
  orders[i] = item;
}
for (let i = orders.length; i < 300; i += 30)
  await Promise.all(Array.from({ length: 30 }, (_, j) => create(i + j)));
async function publish() {
  await redis.set(
    "demo:city",
    JSON.stringify({
      riders: fleet.map((r: any) => r.id),
      routes: Object.fromEntries(
        fleet.map((r: any) => [r.id, { source: r.source, trail: r.trail }]),
      ),
      orders: orders.map(({ id, no, s }) => ({
        id,
        no,
        shop: stops.indexOf(s),
      })),
    }),
    { EX: 25 },
  );
}
async function drive(r: any) {
  if (!r.load) {
    const [f] = await offers(r);
    if (f) {
      const o = orders.find((x) => x.id === f.order_id);
      if (o) {
        await accept(r, f);
        r.load = o;
        const google = enabled ? await plan(r, o.s, o.dropoff) : null;
        r.legs = google || streets(r, o.s, o.dropoff);
        r.source = google ? "google" : "osm";
        r.departed = Date.now();
        r.lastLeg = null;
        r.checkedAt = r.departed;
        r.refreshedAt = undefined;
        r.refreshAttempts = 0;
      }
    }
  }
  if (
    !r.load &&
    (!r.legs || Date.now() - r.departed >= r.legs[0].seconds * 1000)
  ) {
    r.legs = streets(r, point(), point());
    r.source = "osm";
    r.departed = Date.now();
  }
  let arrived = false;
  {
    const leg = r.legs[r.load?.picked ? 1 : 0];
    const pos = sample(leg, (Date.now() - r.departed) / 1000);
    r.lat = pos.lat;
    r.lng = pos.lng;
    r.trail = r.lastLeg === leg ? leg.path.slice(r.lastIndex, pos.index) : [];
    r.lastLeg = leg;
    r.lastIndex = pos.index;
    const next = r.load?.picked ? null : r.legs[1];
    await gps(r, { lat: r.lat, lng: r.lng, heading: pos.heading });
    if (!r.load) return;
    await redis.set(
      "demo:road:" + r.load.id,
      JSON.stringify({
        rider: r.id,
        source: r.source,
        checkedAt: r.checkedAt,
        refreshedAt: r.refreshedAt,
        refreshAttempts: r.refreshAttempts,
        trail: r.trail,
        split: next ? leg.path.length - pos.index : undefined,
        pickupSeconds: next ? pos.remaining : undefined,
        seconds: pos.remaining + (next?.seconds || 0),
        path: [
          [pos.lat, pos.lng],
          ...leg.path.slice(pos.index),
          ...(next?.path || []),
        ],
      }),
      { EX: 15 },
    );
    arrived = pos.remaining === 0;
    // Only the simulator recalculates routes. Viewers never call Google directly.
    // Apply a successful replacement on the next tick, keeping this GPS fix as origin.
    if (
      !arrived &&
      r.source === "google" &&
      refreshDue(
        Date.now(),
        r.checkedAt,
        pos.remaining + (next?.seconds || 0),
        r.refreshAttempts,
      ) &&
      (await redis.get("demo:watch:" + r.load.id)) === r.id
    ) {
      r.checkedAt = Date.now();
      r.refreshAttempts++;
      const fresh = await plan(
        r,
        next ? r.load.s : null,
        r.load.dropoff,
        r.load.id,
      );
      if (fresh) {
        r.legs = next ? fresh : [null, fresh[0]];
        r.departed = r.checkedAt;
        r.refreshedAt = r.checkedAt;
        r.lastLeg = r.legs[next ? 0 : 1];
        r.lastIndex = 1;
      }
    }
  }
  if (arrived) {
    if (!r.load.picked) {
      await status(r.load, r, "PICKED_UP");
      r.load.picked = true;
      r.departed = Date.now();
    } else {
      await status(r.load, r, "DELIVERED");
      r.load.replace = Date.now() + 60000;
      r.load = null;
      r.legs = null;
    }
  }
}
while (true) {
  const start = Date.now();
  // An outstanding network request must not block other GPS heartbeats.
  await Promise.all(
    fleet.map(async (r: any) => {
      if (r.busy) return;
      r.busy = true;
      const work = drive(r)
        .catch((e) => console.warn("Rider update failed", e.message))
        .finally(() => (r.busy = false));
      await Promise.race([work, sleep(1800)]);
    }),
  );
  await Promise.all(
    orders.map(async (o, i) => {
      if (o.replace < start) await create(i);
      else if (!o.sent && o.ready < start) {
        try {
          await status(o, o.s, "READY");
          o.sent = true;
        } catch (error) {
          // A restart can interrupt the response after the status committed.
          const current = await api("orders/" + o.id, o.s).catch(() => null);
          if (
            current &&
            ["READY", "PICKED_UP", "DELIVERED"].includes(current.status)
          )
            o.sent = true;
          else console.warn("Ready transition deferred", o.id);
        }
      }
    }),
  );
  await publish();
  await sleep(Math.max(100, start + 4000 - Date.now()));
}
