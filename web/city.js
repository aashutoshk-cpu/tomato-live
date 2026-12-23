// A read-only demo. Each rider follows three consecutive road journeys on a loop.
import { predict } from "./intent.js";
export { predict };
const pair = ([lat, lng]) => ({ lat, lng });
export function simulation(routes, epoch = Date.now()) {
  let base = epoch / 1000,
    start = epoch,
    speed = 6;
  const time = (now) => base + ((now - start) * speed) / 1000;
  const runs = routes.map((jobs, i) => {
    const path = [],
      seconds = [];
    const orders = jobs.map(([shop, via, coords], k) => {
      const first = Math.max(0, path.length - 1);
      for (let p = 0; p < coords.length; p += 2) {
        const y = (coords[p] + 1297000) / 1e5,
          x = (coords[p + 1] + 7759000) / 1e5;
        const prev = path.at(-1);
        if (prev && p === 0) {
          if (prev[0] !== y || prev[1] !== x)
            throw Error("Disconnected street route");
          continue;
        }
        const metres = prev
          ? 111195 * Math.hypot(y - prev[0], 0.974 * (x - prev[1]))
          : 0;
        path.push([y, x]);
        seconds.push((seconds.at(-1) || 0) + metres / (5.2 + (i % 7) * 0.35));
      }
      const no = 8201 + i + 100 * k;
      return {
        id: "tl-" + no,
        no,
        shop,
        total: 100 * (165 + ((no * 17) % 59) * 5),
        ...pair(path[first + via]),
        dropoff: pair(path.at(-1)),
        begin: seconds[first],
        pickup: seconds[first + via],
        end: seconds.at(-1),
        last: path.length - 1,
      };
    });
    return { path, orders, seconds, length: seconds.at(-1), previous: null };
  });
  function snapshot(now = Date.now()) {
    const orders = [],
      t = time(now);
    const riders = runs.map((run, i) => {
      const { path, seconds, length } = run;
      const cursor = t % length;
      let lo = 1,
        hi = seconds.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (seconds[mid] <= cursor) lo = mid + 1;
        else hi = mid;
      }
      const a = path[lo - 1],
        b = path[lo],
        ratio = (cursor - seconds[lo - 1]) / (seconds[lo] - seconds[lo - 1]);
      const pos = a.map((v, j) => v + (b[j] - v) * ratio);
      const old = run.previous;
      const trail =
        !old || now - old.now > 5000
          ? []
          : old.lo <= lo
            ? path.slice(old.lo, lo)
            : path.slice(old.lo).concat(path.slice(1, lo));
      run.previous = { lo, now };
      const rider = {
        id: "r" + (i + 1),
        index: i,
        ...pair(pos),
        seen: now,
        trail,
        source: "osm",
        heading:
          (Math.round((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI) +
            360) %
          360,
      };
      for (const job of run.orders) {
        const elapsed = (cursor - job.begin + length) % length;
        const duration = job.end - job.begin;
        const active = elapsed < duration;
        const wait = length - elapsed;
        const available =
          active && elapsed < Math.min(55, (job.pickup - job.begin) * 0.18);
        const status = active
          ? available
            ? "ACCEPTED"
            : elapsed < job.pickup - job.begin
              ? "READY"
              : "PICKED_UP"
          : elapsed - duration < Math.min(600, (length - duration) * 0.48)
            ? "DELIVERED"
            : wait < 100
              ? "READY"
              : "ACCEPTED";
        const assigned = active && !available;
        orders.push({
          ...job,
          status,
          state: assigned ? "assigned" : null,
          rider_id: assigned ? rider.id : null,
          location: assigned ? rider : null,
          road: assigned ? [pos, ...path.slice(lo, job.last + 1)] : null,
          routeSource: "osm",
          trail,
          eta_minutes:
            status === "DELIVERED"
              ? 0
              : Math.max(
                  1,
                  Math.ceil(
                    (active ? duration - elapsed : wait + duration) / 60,
                  ),
                ),
        });
      }
      return rider;
    });
    orders.sort((a, b) => a.no - b.no);
    return { orders, riders };
  }
  return {
    snapshot,
    setSpeed(value, now = Date.now()) {
      base = time(now);
      start = now;
      speed = value;
    },
  };
}
export function support(question, order, name) {
  const { status, eta_minutes: eta, location: r } = order;
  const arrival = eta
    ? "About " + eta + " min remaining at the simulated pace."
    : "Your order has arrived.";
  const stage =
    status === "DELIVERED"
      ? "Your order was delivered."
      : status === "PICKED_UP"
        ? name + " has picked up your meal and is on the way."
        : r
          ? name + " is heading to the restaurant."
          : status === "READY"
            ? "Your meal is ready and waiting for a rider."
            : "The restaurant is preparing your meal.";
  if (
    !/\b(order|rider|driver|food|delivery|late|long|when|arrive|time|delay|eta|where|status|minutes|track|stuck|slow|courier|partner|gps|location)\b/i.test(
      question,
    )
  )
    return "I can help with this order’s status, rider, ETA or delays.";
  switch (predict(question)) {
    case "getDeliveryETA":
      return arrival;
    case "getRiderLocation":
      return r
        ? stage + " Follow the scooter on the map for the latest position."
        : stage;
    case "classifyDelayReason":
      return (
        stage +
        (eta
          ? " This demo estimates travel from the route length and speed. It has no live traffic reports."
          : "")
      );
    default:
      return stage + (eta ? " " + arrival : "");
  }
}

// Draw the same local road network under failed tiles. Uses a single shared
// download only when a tile is unavailable, without retrying tile requests.
let streetData;
export async function drawFallback(map, L) {
  const ways = await (streetData ??= fetch("/streets.json")
    .then((r) => r.json())
    .then((raw) =>
      raw.map(([, coords]) => {
        const line = [];
        for (let j = 0; j < coords.length; j += 2)
          line.push([coords[j] / 1e5, coords[j + 1] / 1e5]);
        return line;
      }),
    ));
  const pane = map.createPane("roads");
  pane.style.zIndex = 150;
  pane.style.pointerEvents = "none";
  const renderer = L.canvas({ pane: "roads", padding: 0.3 });
  for (const [weight, color] of [
    [5, "#cbd4dc"],
    [3, "#ffffff"],
  ]) {
    const layer = L.polyline(ways, {
      renderer,
      color,
      weight,
      opacity: 1,
      interactive: false,
      pane: "roads",
    });
    layer.baseRoad = true;
    layer.addTo(map);
  }
  renderer.baseRoad = true;
}
