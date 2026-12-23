import { createSigner } from "fast-jwt";
import { pool, redis, position } from "./db.ts";
import { parseLeg } from "./google.ts";
import { streets, snap } from "./streets.ts";

// A stopped city outlives its Redis lease. Only rebuild the roster for
// a complete, unambiguous, dedicated local demo. Never insert new actors.
async function recoverCity() {
  const { rows: actors } = await pool.query(
    "select id,role,lat,lng from actors order by id",
  );
  const riders = actors.filter((a) => a.role === "rider");
  const shops = actors.filter((a) => a.role === "restaurant").map((a) => a.id);
  const { rows } = await pool.query(`with ranked as (
   select id,restaurant_id,customer_id,status,
   count(*) filter(where status not in ('CANCELLED','DELIVERED')) over(partition by customer_id) active,
   row_number() over(order by changed,id) seq
   from orders)
 select distinct on (customer_id) * from ranked
 order by customer_id,(status not in ('CANCELLED','DELIVERED')) desc,seq desc`);
  if (
    actors.length !== 420 ||
    riders.length !== 100 ||
    shops.length !== 20 ||
    rows.length !== 300 ||
    rows.some(
      (o) =>
        Number(o.active) > 1 ||
        !shops.includes(o.restaurant_id) ||
        !["ACCEPTED", "READY", "PICKED_UP", "DELIVERED"].includes(o.status),
    ) ||
    new Set(rows.map((o) => o.restaurant_id)).size !== 20
  )
    throw Error("Cannot safely recover this demo roster");
  return {
    riders: riders.map((r) => r.id),
    orders: rows.map((o) => ({
      id: o.id,
      no: 8200 + Number(o.seq),
      shop: shops.indexOf(o.restaurant_id),
    })),
  };
}
// Rejoin only actors in the current isolated demo. No keys or tokens in Redis.
export async function resume(recover = false) {
  if (process.env.LOCAL_DEMO !== "true") throw Error("Local demo only");
  const raw = await redis.get("demo:city");
  if (!raw && !recover) throw Error("No live demo to resume");
  const city = raw ? JSON.parse(raw) : await recoverCity();
  const { rows } = await pool.query("select * from summary where id=any($1)", [
    city.orders.map((o: any) => o.id),
  ]);
  const byId = new Map(rows.map((o) => [o.id, o]));
  if (rows.length !== 300) throw Error("Wrong demo database");
  const sign = createSigner({ key: process.env.JWT_SECRET!, expiresIn: "12h" });
  const actor = (id: string, role: string) => ({
    id,
    token: sign({ sub: id, role }),
  });
  const stops: any[] = [],
    customers: any[] = [],
    loads = new Map();
  const orders: any[] = city.orders.map((entry: any) => {
    const o = byId.get(entry.id);
    const s = (stops[entry.shop] ??= {
      ...actor(o.restaurant_id, "restaurant"),
      lat: o.lat,
      lng: o.lng,
    });
    customers.push(actor(o.customer_id, "customer"));
    const item = {
      id: o.id,
      no: entry.no,
      s,
      dropoff: o.request.dropoff,
      ready: o.changed.getTime() + 120000,
      sent: o.status !== "ACCEPTED",
      picked: o.status === "PICKED_UP",
      replace:
        o.status === "DELIVERED" ? o.changed.getTime() + 60000 : Infinity,
    };
    if (o.state === "assigned") loads.set(o.rider_id, item);
    return item;
  });
  const fleet = await Promise.all(
    city.riders.map(async (id: string) => {
      const load = loads.get(id);
      const p =
        (await position(id)) ?? (recover ? snap(load?.s ?? stops[0]) : null);
      if (!p) throw Error("Missing live rider");

      const r: any = { ...actor(id, "rider"), lat: p.lat, lng: p.lng, load };
      if (!load) return r;
      const saved = JSON.parse(
        (await redis.get("demo:road:" + load.id)) || "null",
      );
      r.departed = Date.now();
      if (!saved || saved.rider !== id || saved.path.length < 2) {
        r.legs = load.picked
          ? [null, streets(p, load.dropoff, p)[0]]
          : streets(p, load.s, load.dropoff);
        r.source = "osm";
        return r;
      }
      r.source = saved.source || "google";
      r.checkedAt = saved.checkedAt ?? byId.get(load.id).changed.getTime();
      r.refreshedAt = saved.refreshedAt;
      r.refreshAttempts = saved.refreshAttempts ?? 0;
      const points = saved.path;
      const make = (path: number[][], seconds: number) =>
        parseLeg({
          duration: seconds + "s",
          polyline: {
            geoJsonLinestring: { coordinates: path.map(([y, x]) => [x, y]) },
          },
        });
      if (load.picked) r.legs = [null, make(points, saved.seconds)];
      else {
        // Earlier demo versions store only the combined remaining geometry.
        let split = saved.split;
        if (!split) {
          let best = Infinity;
          for (let i = 1; i < points.length - 1; i++) {
            const d = Math.hypot(
              points[i][0] - load.s.lat,
              points[i][1] - load.s.lng,
            );
            if (d < best) {
              best = d;
              split = i;
            }
          }
        }
        const first = make(points.slice(0, split + 1), 0);
        const second = make(points.slice(saved.split ? split + 1 : split), 0);
        const ratio =
          first.lengths.at(-1)! /
          (first.lengths.at(-1)! + second.lengths.at(-1)! || 1);
        first.seconds = saved.pickupSeconds ?? saved.seconds * ratio;
        second.seconds = Math.max(0, saved.seconds - first.seconds);
        r.legs = [first, second];
      }
      return r;
    }),
  );
  return { stops, customers, orders, fleet };
}
