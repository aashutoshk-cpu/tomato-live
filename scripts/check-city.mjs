import assert from "node:assert/strict";
import { simulation, support } from "../site/city.js";
import routes from "../site/city.json" with { type: "json" };
const sim = simulation(routes, 0);
const first = sim.snapshot(0);
assert.equal(first.riders.length, 100);
const orders = new Set(),
  delivered = new Set();
let previous = first;
for (let ms = 2000; ms <= 1800000; ms += 2000) {
  const d = sim.snapshot(ms);
  assert.equal(d.orders.length, 300);
  assert.equal(new Set(d.orders.map((o) => o.id)).size, 300);
  const assigned = new Set();
  for (const o of d.orders) {
    if (o.status === "DELIVERED") delivered.add(o.id);
    if (!o.rider_id) continue;
    assert(!assigned.has(o.rider_id));
    assigned.add(o.rider_id);
    assert(o.eta_minutes > 0);
    assert.deepEqual(o.road.at(-1), [o.dropoff.lat, o.dropoff.lng]);
    if (o.status === "PICKED_UP") orders.add(o.id);
  }
  d.riders.forEach(({ lat, lng }, i) => {
    const a = previous.riders[i];
    const delta = Math.hypot(lat - a.lat, lng - a.lng) * 111195;
    assert(delta > 0 && delta < 95);
  });
  previous = d;
}
assert.equal(orders.size, 300);
assert.equal(delivered.size, 300);
const o = previous.orders.find((o) => o.status === "PICKED_UP");
assert(support("ETA?", o, "Courier").includes(o.eta_minutes + " min"));
sim.setSpeed(15, 1800000);
assert.equal(sim.snapshot(1800000).riders[0].lat, previous.riders[0].lat);
console.log(
  "900 snapshots, 100 moving riders, 300 distinct pickups and deliveries, route continuity, speed change and ETA passed.",
);
